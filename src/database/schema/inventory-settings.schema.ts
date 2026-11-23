import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export const DEFAULT_EXPIRY_WARNING_DAYS = [90, 60, 30];

@Schema({ timestamps: true })
export class InventorySettings {
  @Prop({ required: true, unique: true })
  artistId: string;

  // a batch is "expiring soon" within the largest of these; alerts go out
  // as it passes each one
  @Prop({ type: [Number], default: DEFAULT_EXPIRY_WARNING_DAYS })
  expiryWarningDays: number[];

  @Prop({ default: true })
  expiryAlerts: boolean;

  @Prop({ default: true })
  lowStockAlerts: boolean;

  // besides the artist's own email
  @Prop({ type: [String], default: [] })
  alertEmails: string[];

  // recommended documents per category id, replacing the default list for
  // that category; categories not here use the defaults
  @Prop({ type: Object, default: {} })
  checklists: Record<string, { docType: string; level: 'product' | 'batch' }[]>;
}

export type InventorySettingsDocument = HydratedDocument<InventorySettings>;
export const InventorySettingsSchema =
  SchemaFactory.createForClass(InventorySettings);
