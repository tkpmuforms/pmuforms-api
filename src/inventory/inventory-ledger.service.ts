import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model, UpdateQuery } from 'mongoose';
import { randomUUID } from 'node:crypto';
import {
  InventoryBatch,
  InventoryBatchDocument,
  LedgerEntry,
} from 'src/database/schema';
import { InventoryTxnType } from 'src/enums';
import { fromMilli } from './quantities';

export type BatchWithoutLedger = Omit<InventoryBatch, 'ledger'>;

export interface ChangeRequest {
  artistId: string;
  batchId: string;
  type: InventoryTxnType;
  // signed thousandths; 0 for hold changes
  deltaMilli: number;
  performedBy: string;
  // makes a retried request a no-op; generated when not given
  entryId?: string;
  // also counts towards the lot's total received (receiving more)
  addsToOriginal?: boolean;
  // checked against the batch as read, before the update is attempted
  check?: (batch: BatchWithoutLedger) => void;
  // extra fields to set in the same update (e.g. the hold)
  set?: Partial<InventoryBatch>;
  details?: Partial<
    Omit<
      LedgerEntry,
      | 'id'
      | 'type'
      | 'qtyDeltaMilli'
      | 'previousQtyMilli'
      | 'newQtyMilli'
      | 'unit'
      | 'performedBy'
      | 'at'
    >
  >;
}

export interface ChangeResult {
  batch: BatchWithoutLedger;
  entry: LedgerEntry;
  // the same entry id had already been applied
  duplicate: boolean;
}

export class InsufficientStockException extends BadRequestException {
  constructor(available: string, unit: string) {
    super({
      statusCode: 400,
      code: 'insufficient_stock',
      message: `Not enough stock in this batch. ${available} ${unit} available.`,
    });
  }
}

const MAX_ATTEMPTS = 8;

/**
 * The only way stock changes. Each change is one update to one batch
 * document that moves the quantity and appends its ledger entry together,
 * so they can't disagree, even without multi-document transactions.
 *
 * Updates are conditional on the batch's version, so two changes at once
 * can't both act on the same quantity (no overselling); a change that loses
 * the race re-reads and tries again.
 */
@Injectable()
export class InventoryLedgerService {
  constructor(
    @InjectModel('inventory-batches')
    private batchModel: Model<InventoryBatchDocument>,
  ) {}

  async apply(request: ChangeRequest): Promise<ChangeResult> {
    const entryId = request.entryId ?? randomUUID();

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const batch = await this.batchModel
        .findOne({ id: request.batchId, artistId: request.artistId })
        .select('-ledger')
        .lean<BatchWithoutLedger>();
      if (!batch) throw new NotFoundException('Batch not found');

      const applied = await this.findEntry(request, entryId);
      if (applied) return { batch, entry: applied, duplicate: true };

      request.check?.(batch);

      const previous = batch.currentQtyMilli;
      const next = previous + request.deltaMilli;
      if (next < 0) {
        throw new InsufficientStockException(fromMilli(previous), batch.unit);
      }

      const entry: LedgerEntry = {
        ...request.details,
        id: entryId,
        type: request.type,
        qtyDeltaMilli: request.deltaMilli,
        previousQtyMilli: previous,
        newQtyMilli: next,
        unit: batch.unit,
        performedBy: request.performedBy,
        at: new Date(),
      };

      const filter: FilterQuery<InventoryBatchDocument> = {
        id: batch.id,
        artistId: request.artistId,
        version: batch.version,
        'ledger.id': { $ne: entryId },
      };
      const update: UpdateQuery<InventoryBatchDocument> = {
        $inc: {
          version: 1,
          currentQtyMilli: request.deltaMilli,
          ...(request.addsToOriginal && {
            originalQtyMilli: request.deltaMilli,
          }),
        },
        $push: { ledger: entry },
        ...(request.set && { $set: request.set }),
      };

      const updated = await this.batchModel
        .findOneAndUpdate(filter, update, { new: true })
        .select('-ledger')
        .lean<BatchWithoutLedger>();
      if (updated) return { batch: updated, entry, duplicate: false };
      // someone else changed the batch first; read it again
    }

    throw new ConflictException(
      'This batch is being changed by another request. Please try again.',
    );
  }

  private async findEntry(request: ChangeRequest, entryId: string) {
    const found = await this.batchModel
      .findOne(
        { id: request.batchId, artistId: request.artistId },
        { ledger: { $elemMatch: { id: entryId } } },
      )
      .lean<{ ledger?: LedgerEntry[] }>();
    return found?.ledger?.[0] ?? null;
  }
}
