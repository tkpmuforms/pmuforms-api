import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import {
  ClientMessageStatus,
  ClientMessageTrigger,
  ClientMessageType,
} from 'src/enums';

export type ClientMessageDocument = HydratedDocument<ClientMessage>;

/**
 * One email sent (or attempted) to a client about an appointment. Automatic
 * sends carry a dedupeKey, which is unique, so a message is claimed by
 * inserting this row before sending and can never go out twice, even with
 * several API instances running the scheduler.
 */
@Schema({ timestamps: true })
export class ClientMessage {
  @Prop({ required: true, unique: true })
  id: string;

  @Prop({ required: true, index: true })
  appointmentId: string;

  @Prop({ required: true })
  artistId: string;

  @Prop({ required: true })
  customerId: string;

  @Prop({ enum: Object.values(ClientMessageType), required: true })
  type: ClientMessageType;

  @Prop({ enum: Object.values(ClientMessageTrigger), required: true })
  trigger: ClientMessageTrigger;

  @Prop({ enum: Object.values(ClientMessageStatus), required: true })
  status: ClientMessageStatus;

  @Prop()
  dedupeKey?: string;

  @Prop()
  to?: string;

  @Prop()
  subject?: string;

  @Prop()
  html?: string;

  // 'ai' when OpenAI wrote the body, 'template' when it came straight from
  // the form, 'artist' when the artist edited it before sending
  @Prop()
  contentSource?: string;

  @Prop()
  error?: string;

  @Prop({ type: Date })
  sentAt?: Date;

  // scheduled messages (healing check-ins) go out at this time
  @Prop({ type: Date })
  sendAt?: Date;

  // the artist's healing check-in: their message, and whether it asks the
  // client to send a photo of how it's healing
  @Prop({ type: Object })
  checkIn?: { message: string; requestPhoto: boolean };

  // no-login photo upload link; only the token's sha256 is stored
  @Prop()
  photoTokenHash?: string;

  @Prop({ type: Date })
  photoLinkExpiresAt?: Date;

  @Prop({ type: [String], default: undefined })
  photoUrls?: string[];

  createdAt: Date;

  updatedAt: Date;
}

export const ClientMessageSchema = SchemaFactory.createForClass(ClientMessage);

ClientMessageSchema.index({ status: 1, sendAt: 1 });
ClientMessageSchema.index(
  { photoTokenHash: 1 },
  {
    unique: true,
    partialFilterExpression: { photoTokenHash: { $type: 'string' } },
  },
);
ClientMessageSchema.index(
  { dedupeKey: 1 },
  { unique: true, partialFilterExpression: { dedupeKey: { $type: 'string' } } },
);
