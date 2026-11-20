import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type FormLinkDocument = HydratedDocument<FormLink>;

/**
 * A no-login link an artist shares so a client can fill out the forms for one
 * appointment, e.g. on the studio tablet or their own phone. Only the sha256
 * of the token is stored; the token itself only ever lives in the URL.
 */
@Schema({ timestamps: true })
export class FormLink {
  @Prop({ required: true, unique: true })
  id: string;

  @Prop({ required: true, unique: true })
  tokenHash: string;

  @Prop({ required: true })
  appointmentId: string;

  // the artist who created the link
  @Prop({ required: true })
  artistId: string;

  @Prop({ required: true })
  customerId: string;

  @Prop({ type: Date, required: true })
  expiresAt: Date;

  @Prop({ type: Date })
  lastUsedAt?: Date;
}

export const FormLinkSchema = SchemaFactory.createForClass(FormLink);

FormLinkSchema.index({ appointmentId: 1, createdAt: -1 });
