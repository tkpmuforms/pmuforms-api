import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, PipelineStage } from 'mongoose';
import { randomUUID } from 'node:crypto';
import {
  CustomerDocument,
  InventoryBatch,
  InventoryBatchDocument,
  InventorySettingsDocument,
  LedgerEntry,
  ProductDocument,
  ProductUsage,
  ProductUsageDocument,
  SupplierDocument,
  AppointmentDocument,
} from 'src/database/schema';
import {
  BatchHold,
  BatchSource,
  BatchStatus,
  InventoryTxnType,
  InventoryType,
  ProductStatus,
  ProductUsageStatus,
} from 'src/enums';
import { batchStatus, unusableReason } from './batch-status';
import { CatalogService } from './catalog.service';
import { ComplianceService } from './compliance/compliance.service';
import {
  AdjustStockDto,
  HoldBatchDto,
  InventorySettingsDto,
  ReceiveStockDto,
} from './dto';
import { InventoryClockService } from './inventory-clock.service';
import {
  BatchWithoutLedger,
  InventoryLedgerService,
} from './inventory-ledger.service';
import {
  fromCents,
  fromMilli,
  keyOf,
  toCents,
  toDateOnly,
  toPositiveMilli,
} from './quantities';

const escapeRegex = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Ledger entry for the API: quantities as decimal strings. */
export const presentEntry = (entry: LedgerEntry) => ({
  id: entry.id,
  type: entry.type,
  quantity: fromMilli(entry.qtyDeltaMilli),
  previousQty: fromMilli(entry.previousQtyMilli),
  newQty: fromMilli(entry.newQtyMilli),
  unit: entry.unit,
  customerId: entry.customerId ?? null,
  appointmentId: entry.appointmentId ?? null,
  usageId: entry.usageId ?? null,
  reversesId: entry.reversesId ?? null,
  importJobId: entry.importJobId ?? null,
  performedBy: entry.performedBy,
  providerId: entry.providerId ?? null,
  reason: entry.reason ?? null,
  notes: entry.notes ?? null,
  referenceId: entry.referenceId ?? null,
  at: entry.at,
});

/**
 * Receiving stock and everything else that happens to a batch outside of a
 * client treatment. All quantity changes go through the ledger service.
 */
@Injectable()
export class StockService {
  constructor(
    @InjectModel('inventory-batches')
    private batchModel: Model<InventoryBatchDocument>,
    @InjectModel('products')
    private productModel: Model<ProductDocument>,
    @InjectModel('suppliers')
    private supplierModel: Model<SupplierDocument>,
    @InjectModel('product-usages')
    private usageModel: Model<ProductUsageDocument>,
    @InjectModel('customers')
    private customerModel: Model<CustomerDocument>,
    @InjectModel('appointments')
    private appointmentModel: Model<AppointmentDocument>,
    @InjectModel('inventory-settings')
    private settingsModel: Model<InventorySettingsDocument>,
    private readonly ledger: InventoryLedgerService,
    private readonly catalog: CatalogService,
    private readonly clock: InventoryClockService,
    private readonly compliance: ComplianceService,
  ) {}

  // ------------------------------------------------------------- receiving

  /**
   * Receives stock as a new batch. A lot number this product already has is
   * refused with `duplicate_lot` unless the artist confirms it's more of
   * that same lot (addToBatchId); different lots are never merged.
   */
  async receive(artistId: string, performedBy: string, dto: ReceiveStockDto) {
    const product = await this.catalog.findProduct(artistId, dto.productId);
    if (product.inventoryType !== InventoryType.TRACKABLE) {
      throw new BadRequestException(
        "This product isn't tracked, so it has no stock to receive.",
      );
    }
    if (product.status !== ProductStatus.ACTIVE) {
      throw new BadRequestException('This product is archived.');
    }

    const lotNumber = dto.lotNumber.trim();
    if (!lotNumber) throw new BadRequestException('Enter the lot number');
    const expirationDate = toDateOnly(dto.expirationDate, 'Expiration date');
    const quantity = toPositiveMilli(dto.quantity, 'Quantity received');
    const receivedDate = dto.receivedDate
      ? toDateOnly(dto.receivedDate, 'Received date')
      : await this.clock.today(artistId);
    const purchaseDate = dto.purchaseDate
      ? toDateOnly(dto.purchaseDate, 'Purchase date')
      : undefined;
    const unitCostCents =
      dto.unitCost !== undefined && dto.unitCost !== ''
        ? toCents(dto.unitCost, 'Unit cost')
        : undefined;
    const totalCostCents =
      dto.totalCost !== undefined && dto.totalCost !== ''
        ? toCents(dto.totalCost, 'Total cost')
        : undefined;
    if (
      dto.supplierId &&
      !(await this.supplierModel.exists({ id: dto.supplierId, artistId }))
    ) {
      throw new BadRequestException('Supplier not found');
    }

    const entryId = dto.requestId ?? randomUUID();
    const details = {
      referenceId: dto.referenceId,
      notes: dto.notes,
    };

    if (dto.addToBatchId) {
      const { batch } = await this.ledger.apply({
        artistId,
        batchId: dto.addToBatchId,
        type: InventoryTxnType.RECEIVED,
        deltaMilli: quantity,
        addsToOriginal: true,
        performedBy,
        entryId,
        details,
        check: (existing) => {
          if (existing.productId !== product.id) {
            throw new BadRequestException(
              'That batch belongs to a different product',
            );
          }
          if (keyOf(existing.lotNumber) !== keyOf(lotNumber)) {
            throw new BadRequestException(
              'That batch has a different lot number',
            );
          }
          if (existing.expirationDate !== expirationDate) {
            throw new BadRequestException(
              `Lot ${existing.lotNumber} expires ${existing.expirationDate}, not ${expirationDate}. Check the label: a different expiration usually means a different lot.`,
            );
          }
          if (existing.hold?.status === BatchHold.RECALLED) {
            throw new BadRequestException(
              "This lot has been recalled, so stock can't be added to it.",
            );
          }
        },
      });
      return this.getBatch(artistId, batch.id);
    }

    // a retried submit: the batch was already created by this request
    const replay = await this.batchModel
      .findOne({ artistId, 'ledger.id': entryId })
      .select('id')
      .lean();
    if (replay) return this.getBatch(artistId, replay.id);

    const existing = await this.batchModel
      .findOne({ artistId, productId: product.id, lotKey: keyOf(lotNumber) })
      .select('-ledger')
      .lean<BatchWithoutLedger>();
    if (existing) throw this.duplicateLot(existing);

    const now = new Date();
    try {
      const created = await this.batchModel.create({
        id: randomUUID(),
        artistId,
        productId: product.id,
        lotNumber,
        lotKey: keyOf(lotNumber),
        expirationDate,
        receivedDate,
        purchaseDate,
        supplierId: dto.supplierId || product.defaultSupplierId,
        unitCostCents: unitCostCents ?? product.costPerUnitCents,
        totalCostCents,
        unit: product.unit,
        originalQtyMilli: quantity,
        currentQtyMilli: quantity,
        hold: null,
        source: BatchSource.RECEIVED,
        notes: dto.notes,
        version: 1,
        createdBy: performedBy,
        ledger: [
          {
            ...details,
            id: entryId,
            type: InventoryTxnType.RECEIVED,
            qtyDeltaMilli: quantity,
            previousQtyMilli: 0,
            newQtyMilli: quantity,
            unit: product.unit,
            performedBy,
            at: now,
          },
        ],
      });
      return this.getBatch(artistId, created.id);
    } catch (error: any) {
      // received at the same moment by another request
      if (error?.code === 11000) {
        const raced = await this.batchModel
          .findOne({
            artistId,
            productId: product.id,
            lotKey: keyOf(lotNumber),
          })
          .select('-ledger')
          .lean<BatchWithoutLedger>();
        if (raced) throw this.duplicateLot(raced);
      }
      throw error;
    }
  }

  private duplicateLot(existing: BatchWithoutLedger) {
    return new ConflictException({
      statusCode: 409,
      code: 'duplicate_lot',
      message: `Lot ${existing.lotNumber} is already in stock for this product. Is this more of the same lot?`,
      batch: {
        id: existing.id,
        lotNumber: existing.lotNumber,
        expirationDate: existing.expirationDate,
        currentQty: fromMilli(existing.currentQtyMilli),
        unit: existing.unit,
      },
    });
  }

  // --------------------------------------------------------------- batches

  async listBatches(
    artistId: string,
    filters: { productId?: string; q?: string; status?: BatchStatus } = {},
  ) {
    const query: Record<string, unknown> = { artistId };
    if (filters.productId) query.productId = filters.productId;
    if (filters.q?.trim()) {
      query.lotNumber = new RegExp(escapeRegex(filters.q.trim()), 'i');
    }
    const batches = await this.batchModel
      .find(query)
      .select('-ledger')
      .sort({ expirationDate: 1 })
      .lean<BatchWithoutLedger[]>();
    const presented = await this.presentBatches(artistId, batches);
    return filters.status
      ? presented.filter((b) => b.status === filters.status)
      : presented;
  }

  /** A batch with its full transaction history and the clients it was used on. */
  async getBatch(artistId: string, batchId: string) {
    const batch = await this.batchModel
      .findOne({ id: batchId, artistId })
      .lean<InventoryBatch>();
    if (!batch) throw new NotFoundException('Batch not found');

    const [presented] = await this.presentBatches(artistId, [batch]);
    const [usages, documents] = await Promise.all([
      this.usageReport(artistId, { batchId }),
      this.compliance.documentsForBatch(artistId, batchId),
    ]);
    const consumed = batch.ledger
      .filter((e) =>
        [
          InventoryTxnType.USED_ON_CLIENT,
          InventoryTxnType.USAGE_REVERSED,
        ].includes(e.type),
      )
      .reduce((sum, e) => sum - e.qtyDeltaMilli, 0);
    const discarded = batch.ledger
      .filter((e) => e.type === InventoryTxnType.WASTED)
      .reduce((sum, e) => sum - e.qtyDeltaMilli, 0);

    return {
      ...presented,
      usedQty: fromMilli(consumed),
      discardedQty: fromMilli(discarded),
      transactions: [...batch.ledger].reverse().map(presentEntry),
      usages,
      // this batch's own documents, and the product's (which cover all batches)
      documents,
    };
  }

  async presentBatches(artistId: string, batches: BatchWithoutLedger[]) {
    if (!batches.length) return [];
    const [products, suppliers, context] = await Promise.all([
      this.productModel
        .find({
          artistId,
          id: { $in: [...new Set(batches.map((b) => b.productId))] },
        })
        .select('id name sku brand manufacturerId status')
        .lean(),
      this.supplierModel
        .find({
          artistId,
          id: { $in: batches.map((b) => b.supplierId).filter(Boolean) },
        })
        .select('id name')
        .lean(),
      this.clock.context(artistId),
    ]);

    return batches.map((batch) => {
      const status = batchStatus(batch, context.today, context.warningDays);
      const product = products.find((p) => p.id === batch.productId);
      return {
        id: batch.id,
        productId: batch.productId,
        productName: product?.name ?? null,
        productSku: product?.sku ?? null,
        productStatus: product?.status ?? null,
        lotNumber: batch.lotNumber,
        expirationDate: batch.expirationDate,
        receivedDate: batch.receivedDate ?? null,
        purchaseDate: batch.purchaseDate ?? null,
        supplierId: batch.supplierId ?? null,
        supplierName:
          suppliers.find((s) => s.id === batch.supplierId)?.name ?? null,
        unit: batch.unit,
        originalQty: fromMilli(batch.originalQtyMilli),
        currentQty: fromMilli(batch.currentQtyMilli),
        unitCost:
          batch.unitCostCents != null ? fromCents(batch.unitCostCents) : null,
        totalCost:
          batch.totalCostCents != null ? fromCents(batch.totalCostCents) : null,
        hold: batch.hold ?? null,
        source: batch.source,
        status,
        // why it can't be used on a client, if it can't
        unusableReason: unusableReason(status),
        createdAt: batch.createdAt,
      };
    });
  }

  // ------------------------------------------------- adjustments and holds

  async adjust(
    artistId: string,
    performedBy: string,
    batchId: string,
    dto: AdjustStockDto,
  ) {
    const quantity = toPositiveMilli(dto.quantity);
    const removes =
      dto.type === InventoryTxnType.WASTED ||
      dto.type === InventoryTxnType.RETURNED_TO_SUPPLIER ||
      dto.direction === 'remove';

    await this.ledger.apply({
      artistId,
      batchId,
      type: dto.type as InventoryTxnType,
      deltaMilli: removes ? -quantity : quantity,
      performedBy,
      entryId: dto.requestId,
      details: { reason: dto.reason.trim(), notes: dto.notes },
    });
    return this.getBatch(artistId, batchId);
  }

  /** Quarantine or recall: the batch can't be used on clients any more. */
  async hold(
    artistId: string,
    performedBy: string,
    batchId: string,
    dto: HoldBatchDto,
  ) {
    const status =
      dto.status === 'recalled' ? BatchHold.RECALLED : BatchHold.QUARANTINED;
    await this.ledger.apply({
      artistId,
      batchId,
      type:
        status === BatchHold.RECALLED
          ? InventoryTxnType.RECALLED
          : InventoryTxnType.QUARANTINED,
      deltaMilli: 0,
      performedBy,
      details: { reason: dto.reason.trim() },
      set: {
        hold: {
          status,
          at: new Date(),
          by: performedBy,
          reason: dto.reason.trim(),
        },
      },
      check: (batch) => {
        if (batch.hold?.status === BatchHold.RECALLED) {
          throw new BadRequestException(
            'This batch has already been recalled.',
          );
        }
        if (batch.hold?.status === status) {
          throw new BadRequestException('This batch is already quarantined.');
        }
      },
    });
    return this.getBatch(artistId, batchId);
  }

  /** Lifts a quarantine. A recall is permanent. */
  async release(
    artistId: string,
    performedBy: string,
    batchId: string,
    reason: string,
  ) {
    await this.ledger.apply({
      artistId,
      batchId,
      type: InventoryTxnType.RELEASED,
      deltaMilli: 0,
      performedBy,
      details: { reason: reason.trim() },
      set: { hold: null },
      check: (batch) => {
        if (batch.hold?.status === BatchHold.RECALLED) {
          throw new BadRequestException(
            "A recalled batch can't be released back into use.",
          );
        }
        if (!batch.hold) {
          throw new BadRequestException('This batch is not quarantined.');
        }
      },
    });
    return this.getBatch(artistId, batchId);
  }

  // ---------------------------------------------------------- transactions

  /** Every ledger entry across the artist's batches, newest first. */
  async listTransactions(
    artistId: string,
    filters: {
      productId?: string;
      batchId?: string;
      type?: InventoryTxnType;
      from?: string;
      to?: string;
      page?: number;
      perPage?: number;
    } = {},
  ) {
    const perPage = Math.min(Math.max(filters.perPage ?? 50, 1), 200);
    const page = Math.max(filters.page ?? 1, 1);
    const entryMatch: Record<string, unknown> = {};
    if (filters.type) entryMatch['ledger.type'] = filters.type;
    if (filters.from || filters.to) {
      entryMatch['ledger.at'] = {
        ...(filters.from && {
          $gte: new Date(toDateOnly(filters.from, 'From')),
        }),
        ...(filters.to && {
          $lt: new Date(
            new Date(toDateOnly(filters.to, 'To')).getTime() + 86_400_000,
          ),
        }),
      };
    }

    const pipeline: PipelineStage[] = [
      {
        $match: {
          artistId,
          ...(filters.productId && { productId: filters.productId }),
          ...(filters.batchId && { id: filters.batchId }),
        },
      },
      { $project: { id: 1, productId: 1, lotNumber: 1, ledger: 1 } },
      { $unwind: '$ledger' },
      ...(Object.keys(entryMatch).length ? [{ $match: entryMatch }] : []),
      { $sort: { 'ledger.at': -1 } },
      {
        $facet: {
          rows: [{ $skip: (page - 1) * perPage }, { $limit: perPage }],
          total: [{ $count: 'count' }],
        },
      },
    ];

    const [result] = await this.batchModel.aggregate(pipeline);
    const rows: {
      id: string;
      productId: string;
      lotNumber: string;
      ledger: LedgerEntry;
    }[] = result?.rows ?? [];
    const products = await this.productModel
      .find({
        artistId,
        id: { $in: [...new Set(rows.map((r) => r.productId))] },
      })
      .select('id name')
      .lean();

    return {
      transactions: rows.map((row) => ({
        ...presentEntry(row.ledger),
        batchId: row.id,
        lotNumber: row.lotNumber,
        productId: row.productId,
        productName: products.find((p) => p.id === row.productId)?.name ?? null,
      })),
      total: result?.total?.[0]?.count ?? 0,
      page,
      perPage,
    };
  }

  // ---------------------------------------------------- usage / traceability

  /** Clients who received product, for a batch or product (recall lists). */
  async usageReport(
    artistId: string,
    filter: { batchId?: string; productId?: string },
  ) {
    const usages = await this.usageModel
      .find({
        artistId,
        status: ProductUsageStatus.ACTIVE,
        ...filter,
      })
      .sort({ usedAt: -1 })
      .lean<ProductUsage[]>();
    if (!usages.length) return [];

    const [customers, appointments] = await Promise.all([
      this.customerModel
        .find({ id: { $in: [...new Set(usages.map((u) => u.customerId))] } })
        .select('id name email')
        .lean(),
      this.appointmentModel
        .find({
          artistId,
          id: { $in: [...new Set(usages.map((u) => u.appointmentId))] },
        })
        .select('id date')
        .lean(),
    ]);

    return usages.map((usage) => ({
      usageId: usage.id,
      customerId: usage.customerId,
      customerName:
        customers.find((c) => c.id === usage.customerId)?.name ?? null,
      appointmentId: usage.appointmentId,
      appointmentDate:
        appointments.find((a) => a.id === usage.appointmentId)?.date ?? null,
      treatment: usage.snapshot.serviceName ?? null,
      providerId: usage.providerId,
      productName: usage.snapshot.productName,
      lotNumber: usage.snapshot.lotNumber,
      quantity: fromMilli(usage.qtyMilli),
      unit: usage.unit,
      usedAt: usage.usedAt,
    }));
  }

  // -------------------------------------------------------------- overview

  async overview(artistId: string) {
    const [products, batches, context] = await Promise.all([
      this.catalog.listProducts(artistId),
      this.batchModel
        .find({ artistId })
        .select('-ledger')
        .lean<BatchWithoutLedger[]>(),
      this.clock.context(artistId),
    ]);
    const statuses = batches.map((b) =>
      batchStatus(b, context.today, context.warningDays),
    );
    const tracked = products.filter((p) => p.stockStatus !== 'not-tracked');

    return {
      activeProducts: products.length,
      trackedProducts: tracked.length,
      lowStockProducts: tracked.filter((p) => p.stockStatus === 'low-stock')
        .length,
      outOfStockProducts: tracked.filter(
        (p) => p.stockStatus === 'out-of-stock',
      ).length,
      expiringSoonBatches: statuses.filter(
        (s) => s === BatchStatus.EXPIRING_SOON,
      ).length,
      expiredBatches: statuses.filter(
        (s, i) => s === BatchStatus.EXPIRED && batches[i].currentQtyMilli > 0,
      ).length,
      heldBatches: statuses.filter(
        (s) => s === BatchStatus.QUARANTINED || s === BatchStatus.RECALLED,
      ).length,
      expiryWarningDays: context.warningDays,
    };
  }

  // -------------------------------------------------------------- settings

  async getSettings(artistId: string) {
    return this.clock.settings(artistId);
  }

  async updateSettings(artistId: string, dto: InventorySettingsDto) {
    const days = dto.expiryWarningDays
      ? [...new Set(dto.expiryWarningDays)].sort((a, b) => b - a)
      : undefined;
    await this.settingsModel.updateOne(
      { artistId },
      {
        $set: {
          ...(days && { expiryWarningDays: days }),
          ...(dto.expiryAlerts !== undefined && {
            expiryAlerts: dto.expiryAlerts,
          }),
          ...(dto.lowStockAlerts !== undefined && {
            lowStockAlerts: dto.lowStockAlerts,
          }),
          ...(dto.alertEmails && { alertEmails: dto.alertEmails }),
        },
      },
      { upsert: true },
    );
    return this.getSettings(artistId);
  }
}
