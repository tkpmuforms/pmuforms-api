import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { PaymentRequestKind, PaymentRequestStatus } from 'src/enums';

/**
 * A request for a client to pay an artist, collected through a Square
 * payment link. The money goes straight to the artist's Square account.
 */
@Schema({ timestamps: true, collection: 'payment-requests' })
export class PaymentRequest {
  @Prop({ required: true, unique: true })
  id: string;

  @Prop({ required: true, index: true })
  artistId: string;

  @Prop({ required: true, index: true })
  appointmentId: string;

  @Prop({ required: true })
  customerId: string;

  /** client-generated, so a retried "create" never makes a second link */
  @Prop({ required: true })
  requestId: string;

  @Prop({ enum: Object.values(PaymentRequestKind), required: true })
  kind: PaymentRequestKind;

  @Prop({
    enum: Object.values(PaymentRequestStatus),
    required: true,
    default: PaymentRequestStatus.CREATING,
  })
  status: PaymentRequestStatus;

  /** minor units (cents), in `currency` */
  @Prop({ required: true })
  amount: number;

  @Prop({ required: true })
  currency: string;

  /** what the client sees on Square's checkout page */
  @Prop({ required: true })
  title: string;

  @Prop()
  note?: string;

  @Prop({ default: 'square' })
  provider: string;

  @Prop()
  merchantId?: string;

  @Prop()
  locationId?: string;

  @Prop()
  paymentLinkId?: string;

  @Prop({ index: true, sparse: true })
  orderId?: string;

  @Prop()
  url?: string;

  @Prop()
  paymentId?: string;

  /** minor units actually captured */
  @Prop()
  amountPaid?: number;

  @Prop()
  receiptUrl?: string;

  @Prop({ type: Date })
  paidAt?: Date;

  /** minor units refunded from Square so far */
  @Prop({ default: 0 })
  amountRefunded: number;

  @Prop()
  sentTo?: string;

  @Prop({ type: Date })
  lastSentAt?: Date;

  @Prop({ type: Date })
  canceledAt?: Date;

  @Prop({ type: Date })
  lastSyncedAt?: Date;

  // who asked for it: the owner's userId or a team member's id
  @Prop()
  createdBy: string;

  createdAt: Date;
  updatedAt: Date;
}

export type PaymentRequestDocument = HydratedDocument<PaymentRequest>;
export const PaymentRequestSchema =
  SchemaFactory.createForClass(PaymentRequest);
PaymentRequestSchema.index({ artistId: 1, requestId: 1 }, { unique: true });
