import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type ServiceDocument = HydratedDocument<Service>;

/**
 * Services an artist creates themselves are numbered from here, well clear of
 * the shared list (0-29 today, and system forms already point at 30 and 31),
 * so a custom service never picks up a system form by accident.
 */
export const CUSTOM_SERVICE_ID_BASE = 100_000;

export const isCustomServiceId = (id: number) =>
  Number(id) >= CUSTOM_SERVICE_ID_BASE;

@Schema({ timestamps: true })
export class Service {
  @Prop({ unique: true })
  id: number;

  @Prop()
  service: string;

  /** set on a service an artist created; only that artist sees it */
  @Prop({ index: true })
  artistId?: string;

  /**
   * A removed custom service stays so past appointments still show its
   * name; it is just no longer offered or listed.
   */
  @Prop()
  isDeleted?: boolean;
}

export const ServiceSchema = SchemaFactory.createForClass(Service);
