import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { ProductUsageStatus } from 'src/enums';

/**
 * What the product and batch were at the time of use, so a client's
 * history reads the same after a product is renamed or archived.
 */
@Schema({ _id: false })
export class UsageSnapshot {
  @Prop({ required: true })
  productName: string;

  @Prop()
  brand?: string;

  @Prop()
  sku?: string;

  @Prop()
  manufacturerName?: string;

  @Prop()
  categoryName?: string;

  @Prop({ required: true })
  lotNumber: string;

  @Prop({ required: true })
  expirationDate: string;

  @Prop()
  serviceName?: string;

  // compliance documents on file for the product and batch when used
  @Prop({ type: [Object], default: [] })
  documents: {
    id: string;
    title: string;
    docType: string;
    level: string;
    status: string;
    expirationDate: string | null;
  }[];
}

@Schema({ _id: false })
export class UsageReversal {
  // set before the stock is returned, cleared once it has been
  @Prop({ default: false })
  pending: boolean;

  @Prop({ type: Date, required: true })
  at: Date;

  @Prop({ required: true })
  by: string;

  @Prop()
  reason?: string;

  @Prop({ required: true })
  ledgerEntryId: string;
}

/** A product from a specific batch, used on a client at an appointment. */
@Schema({ timestamps: true })
export class ProductUsage {
  // the client's request id, so a repeated save records it once
  @Prop({ required: true })
  id: string;

  @Prop({ required: true })
  artistId: string;

  @Prop({ required: true })
  appointmentId: string;

  @Prop({ required: true })
  customerId: string;

  @Prop({ required: true })
  productId: string;

  @Prop({ required: true })
  batchId: string;

  // which of the appointment's services it was for, if more than one
  @Prop()
  serviceId?: number;

  @Prop({ required: true })
  qtyMilli: number;

  @Prop({ required: true })
  unit: string;

  @Prop({ type: Date, required: true })
  usedAt: Date;

  // who treated the client; the artist until there are staff accounts
  @Prop({ required: true })
  providerId: string;

  @Prop({ required: true })
  performedBy: string;

  @Prop({
    required: true,
    enum: Object.values(ProductUsageStatus),
    default: ProductUsageStatus.PENDING,
  })
  status: ProductUsageStatus;

  // the batch ledger entry that took the stock
  @Prop({ required: true })
  ledgerEntryId: string;

  @Prop({ type: UsageReversal })
  reversal?: UsageReversal;

  @Prop({ type: UsageSnapshot, required: true })
  snapshot: UsageSnapshot;

  @Prop()
  notes?: string;

  @Prop()
  failureReason?: string;

  // reserved for injection mapping / treatment areas
  @Prop()
  treatmentAreaId?: string;

  createdAt: Date;
  updatedAt: Date;
}

export type ProductUsageDocument = HydratedDocument<ProductUsage>;
export const ProductUsageSchema = SchemaFactory.createForClass(ProductUsage);
ProductUsageSchema.index({ artistId: 1, id: 1 }, { unique: true });
ProductUsageSchema.index({ artistId: 1, appointmentId: 1 });
ProductUsageSchema.index({ artistId: 1, batchId: 1 });
ProductUsageSchema.index({ artistId: 1, customerId: 1 });
ProductUsageSchema.index({ status: 1, updatedAt: 1 });
