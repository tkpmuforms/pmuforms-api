import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { CustomerDocument } from './customer.schema';
import { UserDocument } from './user.schema';
import type { ActorRef } from './team-member.schema';

// the kinds of ID an artist can say they looked at
export const ID_CHECK_TYPES = [
  'drivers_license',
  'state_id',
  'passport',
  'military_id',
  'other',
] as const;
export type IdCheckType = (typeof ID_CHECK_TYPES)[number];

/**
 * That the artist looked at the client's ID in person. Deliberately no ID
 * number, date of birth or photo: our Terms forbid storing those, and this
 * record is what artists use instead.
 */
export interface IdCheck {
  idType: IdCheckType;
  over18: boolean;
  checkedAt: Date;
  checkedBy?: ActorRef;
}

export type AppointmentDocument = HydratedDocument<Appointment>;

@Schema({
  timestamps: true,
  toJSON: { virtuals: true },
  toObject: { virtuals: true },
})
export class Appointment {
  @Prop()
  id: string;

  @Prop({ default: false })
  allFormsCompleted: boolean;

  @Prop()
  customerId: string;

  @Prop()
  artistId: string;

  @Prop({ type: Date })
  date: Date;

  @Prop()
  services: number[];

  @Prop()
  signature_url: string;

  @Prop({ default: false })
  signed: boolean;

  // who booked it, and who signed it off as the artist doing the work (the
  // signature on file stays the owner's)
  @Prop({ type: Object })
  createdBy?: ActorRef;

  @Prop({ type: Object })
  performedBy?: ActorRef;

  @Prop({ type: Object })
  idCheck?: IdCheck;

  @Prop({ default: false })
  deleted: boolean;

  @Prop()
  formsToFillCount: number;

  // set when the artist marks the procedure done (sends aftercare)
  @Prop({ type: Date })
  completedAt?: Date;

  // IANA zone of whoever booked it, e.g. 'America/New_York', so automatic
  // client emails go out at a sensible local hour
  @Prop()
  timeZone?: string;

  // set when the appointment was imported from a connected provider, e.g. 'square'
  @Prop()
  externalProvider?: string;

  // the provider's booking id, so a booking is never imported twice
  @Prop()
  externalBookingId?: string;

  createdAt: Date;

  updatedAt: Date;

  serviceDetails: { id: number; service: string }[];

  artist: UserDocument;

  customer: CustomerDocument;
}

export const AppointmentSchema = SchemaFactory.createForClass(Appointment);

AppointmentSchema.index(
  { artistId: 1, externalProvider: 1, externalBookingId: 1 },
  {
    unique: true,
    partialFilterExpression: { externalBookingId: { $type: 'string' } },
  },
);

AppointmentSchema.virtual('filledForms', {
  ref: 'filled-forms',
  localField: 'id',
  foreignField: 'appointmentId',
  justOne: false,
});

AppointmentSchema.virtual('serviceDetails', {
  ref: 'services',
  localField: 'services',
  foreignField: 'id',
  justOne: false,
});

AppointmentSchema.virtual('customer', {
  ref: 'customers',
  localField: 'customerId',
  foreignField: 'id',
  justOne: true,
});

AppointmentSchema.virtual('artist', {
  ref: 'users',
  localField: 'artistId',
  foreignField: 'userId',
  justOne: true,
});
