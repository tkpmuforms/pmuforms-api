import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { NoteKind } from 'src/enums';
import type { ActorRef } from './team-member.schema';

export type CustomerDocument = HydratedDocument<Customer>;

@Schema({ _id: false })
export class Info {
  @Prop()
  age: number;

  @Prop()
  cell_phone: string;

  @Prop()
  city: string;

  @Prop()
  client_name: string;

  @Prop()
  date_of_birth: string;

  @Prop()
  date_updated: string;

  @Prop()
  emergency_contact_name: string;

  @Prop()
  emergency_contact_phone: string;

  @Prop()
  home_address: string;

  @Prop()
  home_phone: string;

  @Prop()
  occupation: string;

  @Prop()
  referred: string;

  @Prop()
  state: string;

  @Prop()
  zip_code: string;

  @Prop()
  avatar_url: string;
}

const InfoSchema = SchemaFactory.createForClass(Info);

@Schema({ timestamps: true })
export class Note {
  @Prop()
  id: string;

  @Prop()
  date: Date;

  @Prop()
  imageUrl?: string;

  @Prop()
  note?: string;

  @Prop()
  artistId: string;

  // unset on notes written before kinds existed, which are artist notes
  @Prop({ enum: Object.values(NoteKind) })
  kind?: NoteKind;

  // the appointment an email or client photo was about
  @Prop()
  appointmentId?: string;

  // emails: subject line and which message it was, e.g. 'aftercare'
  @Prop()
  subject?: string;

  @Prop()
  messageType?: string;

  // scheduled emails: the client-messages row (to cancel it) and when it
  // goes out
  @Prop()
  messageId?: string;

  @Prop()
  sendAt?: Date;

  // who wrote it (artist notes since teams; older ones are the owner's)
  @Prop({ type: Object })
  addedBy?: ActorRef;
}

export const NoteSchema = SchemaFactory.createForClass(Note);

@Schema({ timestamps: true })
export class Customer {
  @Prop()
  id: string;

  @Prop()
  name: string;

  @Prop()
  email: string;

  @Prop()
  emailVerified: boolean;

  @Prop()
  isActive: boolean;

  @Prop()
  artistUri: string;

  @Prop({ type: Date, default: null })
  lastLoggedIn: Date;

  @Prop({ type: InfoSchema }) // Embedding the subschema
  info: Info;

  @Prop({ type: [NoteSchema], default: [] })
  notes: Note[];

  @Prop()
  signature_url: string;
}

export const CustomerSchema = SchemaFactory.createForClass(Customer);
