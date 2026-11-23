import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  AppointmentDocument,
  InventoryBatchDocument,
  ManufacturerDocument,
  ProductUsage,
  ProductUsageDocument,
  ServiceDocument,
} from 'src/database/schema';
import {
  InventoryTxnType,
  InventoryType,
  ProductStatus,
  ProductUsageStatus,
} from 'src/enums';
import { batchStatus, unusableReason } from './batch-status';
import { CatalogService } from './catalog.service';
import { ComplianceService } from './compliance/compliance.service';
import { RecordUsageDto, ReverseUsageDto } from './dto';
import { InventoryClockService } from './inventory-clock.service';
import { InventoryLedgerService } from './inventory-ledger.service';
import { fromMilli, toPositiveMilli } from './quantities';
import { StockService } from './stock.service';

// a save that's been pending this long was interrupted; settle it
const STALE_PENDING_MS = 2 * 60_000;

export const presentUsage = (usage: ProductUsage) => ({
  id: usage.id,
  appointmentId: usage.appointmentId,
  customerId: usage.customerId,
  productId: usage.productId,
  batchId: usage.batchId,
  serviceId: usage.serviceId ?? null,
  quantity: fromMilli(usage.qtyMilli),
  unit: usage.unit,
  usedAt: usage.usedAt,
  providerId: usage.providerId,
  performedBy: usage.performedBy,
  status: usage.status,
  reversal: usage.reversal
    ? {
        at: usage.reversal.at,
        by: usage.reversal.by,
        reason: usage.reversal.reason ?? null,
      }
    : null,
  snapshot: usage.snapshot,
  notes: usage.notes ?? null,
});

/**
 * Products used on a client at an appointment. Each usage takes stock from
 * one exact batch. It's saved as pending, the batch deduction is applied
 * (one atomic update), then it's marked active, so a usage is only ever
 * shown once its stock has really been taken.
 */
@Injectable()
export class UsageService {
  private readonly logger = new Logger(UsageService.name);

  constructor(
    @InjectModel('product-usages')
    private usageModel: Model<ProductUsageDocument>,
    @InjectModel('appointments')
    private appointmentModel: Model<AppointmentDocument>,
    @InjectModel('inventory-batches')
    private batchModel: Model<InventoryBatchDocument>,
    @InjectModel('manufacturers')
    private manufacturerModel: Model<ManufacturerDocument>,
    @InjectModel('services')
    private serviceModel: Model<ServiceDocument>,
    private readonly ledger: InventoryLedgerService,
    private readonly catalog: CatalogService,
    private readonly stock: StockService,
    private readonly clock: InventoryClockService,
    private readonly compliance: ComplianceService,
  ) {}

  async listForAppointment(artistId: string, appointmentId: string) {
    await this.findAppointment(artistId, appointmentId);
    const usages = await this.usageModel
      .find({
        artistId,
        appointmentId,
        status: {
          $in: [ProductUsageStatus.ACTIVE, ProductUsageStatus.REVERSED],
        },
      })
      .sort({ usedAt: 1 })
      .lean<ProductUsage[]>();
    return usages.map(presentUsage);
  }

  /** Every product used on a client, across their appointments. */
  async listForCustomer(artistId: string, customerId: string) {
    const usages = await this.usageModel
      .find({ artistId, customerId, status: ProductUsageStatus.ACTIVE })
      .sort({ usedAt: -1 })
      .lean<ProductUsage[]>();
    return usages.map(presentUsage);
  }

  /**
   * The batches of a product, each with whether it can be used now and why
   * not, for picking one during a treatment.
   */
  async batchesForUse(artistId: string, productId: string) {
    const batches = await this.stock.listBatches(artistId, { productId });
    return batches
      .filter((b) => Number(b.currentQty) > 0 || b.unusableReason)
      .map((b) => ({ ...b, usable: !b.unusableReason }));
  }

  async record(
    artistId: string,
    performedBy: string,
    appointmentId: string,
    dto: RecordUsageDto,
  ) {
    const appointment = await this.findAppointment(artistId, appointmentId);

    // a retried save
    const existing = await this.usageModel
      .findOne({ artistId, id: dto.requestId })
      .lean<ProductUsage>();
    if (existing) {
      if (existing.appointmentId !== appointmentId) {
        throw new ConflictException('This request id was already used');
      }
      if (existing.status === ProductUsageStatus.PENDING) {
        await this.settlePending(existing);
        return this.getUsage(artistId, existing.id);
      }
      if (existing.status === ProductUsageStatus.FAILED) {
        throw new BadRequestException(
          existing.failureReason ?? 'This product could not be recorded.',
        );
      }
      return presentUsage(existing);
    }

    const quantity = toPositiveMilli(dto.quantity, 'Quantity used');
    const batch = await this.batchModel
      .findOne({ id: dto.batchId, artistId })
      .select('-ledger')
      .lean();
    if (!batch) throw new NotFoundException('Batch not found');
    const product = await this.catalog.findProduct(artistId, batch.productId);
    if (product.inventoryType !== InventoryType.TRACKABLE) {
      throw new BadRequestException("This product isn't tracked.");
    }
    if (product.status !== ProductStatus.ACTIVE) {
      throw new BadRequestException(
        'This product is archived, so it can no longer be used.',
      );
    }

    const services = appointment.services ?? [];
    const serviceId =
      dto.serviceId ?? (services.length === 1 ? services[0] : undefined);
    if (serviceId !== undefined && !services.includes(serviceId)) {
      throw new BadRequestException(
        "That service isn't part of this appointment",
      );
    }

    const { today, warningDays } = await this.clock.context(artistId);
    const assertUsable = (current: typeof batch) => {
      const reason = unusableReason(batchStatus(current, today, warningDays));
      // stock is checked by the ledger with the exact amount available
      if (reason && current.currentQtyMilli > 0) {
        throw new BadRequestException({
          statusCode: 400,
          code: 'batch_unusable',
          message: reason,
        });
      }
    };
    assertUsable(batch);

    const [manufacturer, service, categoryName, documents] = await Promise.all([
      product.manufacturerId
        ? this.manufacturerModel
            .findOne({ id: product.manufacturerId, artistId })
            .select('name')
            .lean()
        : null,
      serviceId !== undefined
        ? this.serviceModel.findOne({ id: serviceId }).select('service').lean()
        : null,
      this.catalog.categoryName(artistId, product.categoryId).catch(() => null),
      this.compliance.snapshotFor(artistId, product.id, batch.id),
    ]);

    const ledgerEntryId = `use-${dto.requestId}`;
    const usedAt = new Date();
    await this.usageModel.create({
      id: dto.requestId,
      artistId,
      appointmentId,
      customerId: appointment.customerId,
      productId: product.id,
      batchId: batch.id,
      serviceId,
      qtyMilli: quantity,
      unit: batch.unit,
      usedAt,
      providerId: performedBy,
      performedBy,
      status: ProductUsageStatus.PENDING,
      ledgerEntryId,
      notes: dto.notes,
      snapshot: {
        productName: product.name,
        brand: product.brand,
        sku: product.sku,
        manufacturerName: manufacturer?.name,
        categoryName: categoryName ?? undefined,
        lotNumber: batch.lotNumber,
        expirationDate: batch.expirationDate,
        serviceName: service?.service,
        // what was on file for the product and this batch at the time
        documents,
      },
    });

    try {
      await this.ledger.apply({
        artistId,
        batchId: batch.id,
        type: InventoryTxnType.USED_ON_CLIENT,
        deltaMilli: -quantity,
        performedBy,
        entryId: ledgerEntryId,
        // re-checked on the batch as it is at the moment of the update
        check: (current) => assertUsable(current as typeof batch),
        details: {
          customerId: appointment.customerId,
          appointmentId,
          usageId: dto.requestId,
          providerId: performedBy,
          notes: dto.notes,
        },
      });
    } catch (error) {
      await this.usageModel.updateOne(
        { artistId, id: dto.requestId },
        {
          $set: {
            status: ProductUsageStatus.FAILED,
            failureReason: (error as Error).message,
          },
        },
      );
      throw error;
    }

    await this.usageModel.updateOne(
      { artistId, id: dto.requestId, status: ProductUsageStatus.PENDING },
      { $set: { status: ProductUsageStatus.ACTIVE } },
    );
    return this.getUsage(artistId, dto.requestId);
  }

  /**
   * Takes a usage back and returns its stock to the batch. The original
   * record and both ledger entries stay. Once the appointment is marked
   * complete, a reason is required.
   */
  async reverse(
    artistId: string,
    performedBy: string,
    usageId: string,
    dto: ReverseUsageDto,
  ) {
    const usage = await this.usageModel
      .findOne({ artistId, id: usageId })
      .lean<ProductUsage>();
    if (!usage) throw new NotFoundException('Product usage not found');
    if (usage.status === ProductUsageStatus.REVERSED) {
      return presentUsage(usage);
    }
    if (usage.status !== ProductUsageStatus.ACTIVE) {
      throw new BadRequestException('This product usage is still being saved');
    }

    const appointment = await this.appointmentModel
      .findOne({ id: usage.appointmentId, artistId })
      .lean();
    const reason = dto.reason?.trim();
    if (appointment?.completedAt && !reason) {
      throw new BadRequestException(
        'This appointment is complete. Add a reason for the change.',
      );
    }

    const ledgerEntryId = `rev-${usage.id}`;
    // marked first, so an interrupted reversal can be finished later
    await this.usageModel.updateOne(
      { artistId, id: usage.id, status: ProductUsageStatus.ACTIVE },
      {
        $set: {
          reversal: {
            pending: true,
            at: new Date(),
            by: performedBy,
            reason,
            ledgerEntryId,
          },
        },
      },
    );

    await this.ledger.apply({
      artistId,
      batchId: usage.batchId,
      type: InventoryTxnType.USAGE_REVERSED,
      deltaMilli: usage.qtyMilli,
      performedBy,
      entryId: ledgerEntryId,
      details: {
        customerId: usage.customerId,
        appointmentId: usage.appointmentId,
        usageId: usage.id,
        reversesId: usage.ledgerEntryId,
        reason,
      },
    });

    await this.usageModel.updateOne(
      { artistId, id: usage.id },
      {
        $set: {
          status: ProductUsageStatus.REVERSED,
          'reversal.pending': false,
        },
      },
    );
    return this.getUsage(artistId, usage.id);
  }

  /** Whether an appointment has products recorded (blocks deleting it). */
  async hasActiveUsage(artistId: string, appointmentId: string) {
    return !!(await this.usageModel.exists({
      artistId,
      appointmentId,
      status: { $in: [ProductUsageStatus.ACTIVE, ProductUsageStatus.PENDING] },
    }));
  }

  /**
   * Finishes saves and reversals that were interrupted (e.g. a crash
   * between the stock update and the usage update), using the batch ledger
   * as the record of what actually happened.
   */
  async reconcile(now = new Date()) {
    const cutoff = new Date(now.getTime() - STALE_PENDING_MS);

    const pending = await this.usageModel
      .find({ status: ProductUsageStatus.PENDING, updatedAt: { $lt: cutoff } })
      .limit(200)
      .lean<ProductUsage[]>();
    for (const usage of pending) await this.settlePending(usage);

    const reversing = await this.usageModel
      .find({
        status: ProductUsageStatus.ACTIVE,
        'reversal.pending': true,
        updatedAt: { $lt: cutoff },
      })
      .limit(200)
      .lean<ProductUsage[]>();
    for (const usage of reversing) {
      const applied = await this.ledgerHas(usage, usage.reversal.ledgerEntryId);
      await this.usageModel.updateOne(
        { artistId: usage.artistId, id: usage.id },
        applied
          ? {
              $set: {
                status: ProductUsageStatus.REVERSED,
                'reversal.pending': false,
              },
            }
          : { $unset: { reversal: 1 } },
      );
    }

    return { pending: pending.length, reversing: reversing.length };
  }

  private async settlePending(usage: ProductUsage) {
    const applied = await this.ledgerHas(usage, usage.ledgerEntryId);
    await this.usageModel.updateOne(
      {
        artistId: usage.artistId,
        id: usage.id,
        status: ProductUsageStatus.PENDING,
      },
      {
        $set: applied
          ? { status: ProductUsageStatus.ACTIVE }
          : {
              status: ProductUsageStatus.FAILED,
              failureReason: 'The save was interrupted. Please add it again.',
            },
      },
    );
    if (!applied) {
      this.logger.warn(
        `Usage ${usage.id} was interrupted before its stock was taken`,
      );
    }
  }

  private async ledgerHas(usage: ProductUsage, entryId: string) {
    return !!(await this.batchModel.exists({
      artistId: usage.artistId,
      id: usage.batchId,
      'ledger.id': entryId,
    }));
  }

  private async getUsage(artistId: string, usageId: string) {
    const usage = await this.usageModel
      .findOne({ artistId, id: usageId })
      .lean<ProductUsage>();
    if (!usage) throw new NotFoundException('Product usage not found');
    return presentUsage(usage);
  }

  private async findAppointment(artistId: string, appointmentId: string) {
    const appointment = await this.appointmentModel
      .findOne({ id: appointmentId, artistId, deleted: false })
      .lean();
    if (!appointment) throw new NotFoundException('Appointment not found');
    return appointment;
  }
}
