import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { BatchHold, BatchSource, InventoryTxnType } from 'src/enums';

/**
 * One change to a batch's stock (or its hold). Entries are only ever
 * appended, in the same single-document update that changes the quantity,
 * so the quantity and its history can never disagree.
 */
@Schema({ _id: false })
export class LedgerEntry {
  @Prop({ required: true })
  id: string;

  @Prop({ required: true, enum: Object.values(InventoryTxnType) })
  type: InventoryTxnType;

  // signed, in thousandths of the unit
  @Prop({ required: true })
  qtyDeltaMilli: number;

  @Prop({ required: true })
  previousQtyMilli: number;

  @Prop({ required: true })
  newQtyMilli: number;

  @Prop({ required: true })
  unit: string;

  @Prop()
  customerId?: string;

  @Prop()
  appointmentId?: string;

  @Prop()
  usageId?: string;

  // the entry this one undoes
  @Prop()
  reversesId?: string;

  @Prop()
  importJobId?: string;

  // who did it
  @Prop({ required: true })
  performedBy: string;

  // who treated the client, for usage
  @Prop()
  providerId?: string;

  @Prop()
  reason?: string;

  @Prop()
  notes?: string;

  // e.g. an invoice number
  @Prop()
  referenceId?: string;

  @Prop({ type: Date, required: true })
  at: Date;
}

const LedgerEntrySchema = SchemaFactory.createForClass(LedgerEntry);

@Schema({ _id: false })
export class BatchHoldInfo {
  @Prop({ required: true, enum: Object.values(BatchHold) })
  status: BatchHold;

  @Prop({ type: Date, required: true })
  at: Date;

  @Prop({ required: true })
  by: string;

  @Prop()
  reason?: string;
}

/**
 * A lot of a product: one lot number, one expiration date. Its stock and
 * its full transaction history live here together.
 */
@Schema({ timestamps: true })
export class InventoryBatch {
  @Prop({ required: true })
  id: string;

  @Prop({ required: true })
  artistId: string;

  @Prop({ required: true })
  productId: string;

  // exactly as entered, letters, leading zeros and all
  @Prop({ required: true })
  lotNumber: string;

  // trimmed and upper-cased, only for spotting the same lot twice
  @Prop({ required: true })
  lotKey: string;

  // calendar dates, 'YYYY-MM-DD', so they never shift with time zones
  @Prop({ required: true })
  expirationDate: string;

  @Prop()
  receivedDate?: string;

  @Prop()
  purchaseDate?: string;

  @Prop()
  supplierId?: string;

  @Prop()
  unitCostCents?: number;

  @Prop()
  totalCostCents?: number;

  @Prop({ required: true })
  unit: string;

  // everything ever received into the lot
  @Prop({ required: true })
  originalQtyMilli: number;

  @Prop({ required: true })
  currentQtyMilli: number;

  @Prop({ type: BatchHoldInfo, default: null })
  hold: BatchHoldInfo | null;

  @Prop({ required: true, enum: Object.values(BatchSource) })
  source: BatchSource;

  @Prop()
  importJobId?: string;

  @Prop()
  notes?: string;

  // bumped by every change; updates only apply to the version they read
  @Prop({ required: true, default: 1 })
  version: number;

  @Prop({ type: [LedgerEntrySchema], default: [] })
  ledger: LedgerEntry[];

  @Prop({ required: true })
  createdBy: string;

  createdAt: Date;
  updatedAt: Date;
}

export type InventoryBatchDocument = HydratedDocument<InventoryBatch>;
export const InventoryBatchSchema =
  SchemaFactory.createForClass(InventoryBatch);
InventoryBatchSchema.index(
  { artistId: 1, productId: 1, lotKey: 1 },
  { unique: true },
);
InventoryBatchSchema.index({ artistId: 1, lotKey: 1 });
InventoryBatchSchema.index({ artistId: 1, expirationDate: 1 });
