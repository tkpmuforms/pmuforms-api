import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { IntegrationProvider, IntegrationStatus } from 'src/enums';

export type IntegrationDocument = HydratedDocument<Integration>;

/**
 * Links one of the artist's PMU services to a service on the provider's side.
 * For Square, externalVariationId is what bookings reference, so it is unique
 * within an integration; one PMU service may be linked to several variations.
 */
@Schema({ _id: false })
export class ServiceMapping {
  @Prop({ required: true })
  pmuServiceId: number;

  @Prop({ required: true })
  externalServiceId: string;

  @Prop({ required: true })
  externalVariationId: string;

  @Prop({ default: true })
  enabled: boolean;
}

@Schema({
  timestamps: true,
  toJSON: { virtuals: true },
  toObject: { virtuals: true },
})
export class Integration {
  @Prop({ unique: true })
  id: string;

  @Prop({ required: true })
  artistId: string;

  @Prop({ enum: Object.values(IntegrationProvider), required: true })
  provider: IntegrationProvider;

  @Prop({
    enum: Object.values(IntegrationStatus),
    default: IntegrationStatus.DISCONNECTED,
  })
  status: IntegrationStatus;

  // account id on the provider's side, e.g. the Square merchant id
  @Prop()
  externalAccountId?: string;

  @Prop()
  externalAccountName?: string;

  // encrypted at rest, never selected by default
  @Prop({ select: false })
  accessToken?: string;

  // encrypted at rest, never selected by default
  @Prop({ select: false })
  refreshToken?: string;

  @Prop({ type: Date })
  accessTokenExpiresAt?: Date;

  @Prop({ type: [String], default: [] })
  scopes: string[];

  @Prop({ type: Date })
  connectedAt?: Date;

  @Prop({ type: Date })
  disconnectedAt?: Date;

  @Prop()
  lastError?: string;

  @Prop({ type: [ServiceMapping], default: [] })
  serviceMappings: ServiceMapping[];
}

export const IntegrationSchema = SchemaFactory.createForClass(Integration);

IntegrationSchema.index({ artistId: 1, provider: 1 }, { unique: true });
IntegrationSchema.index({ provider: 1, externalAccountId: 1 });
