import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type TeamMemberDocument = HydratedDocument<TeamMember>;

export enum TeamMemberStatus {
  // invited, hasn't signed in yet
  INVITED = 'invited',
  ACTIVE = 'active',
  // removed by the owner, or the invite was cancelled
  REMOVED = 'removed',
}

/**
 * Someone the owner invited to work in their account. They sign in with
 * their own email and password, then act on the owner's account, except for
 * Settings. Kept after removal so their name still shows on what they did.
 */
@Schema({ timestamps: true })
export class TeamMember {
  @Prop({ required: true, unique: true })
  id: string;

  // the account they work in (the owner's userId)
  @Prop({ required: true, index: true })
  ownerId: string;

  // lower case
  @Prop({ required: true, index: true })
  email: string;

  @Prop({
    required: true,
    enum: Object.values(TeamMemberStatus),
    default: TeamMemberStatus.INVITED,
  })
  status: TeamMemberStatus;

  @Prop()
  firstName?: string;

  @Prop()
  lastName?: string;

  // their Firebase uid, once they've signed in
  @Prop({ index: true, sparse: true })
  memberUid?: string;

  // only the hash of the invite link's token is stored
  @Prop({ index: true, sparse: true })
  inviteTokenHash?: string;

  @Prop()
  inviteExpiresAt?: Date;

  @Prop()
  invitedAt?: Date;

  @Prop()
  joinedAt?: Date;

  @Prop()
  removedAt?: Date;

  @Prop()
  lastActiveAt?: Date;

  createdAt: Date;
  updatedAt: Date;
}

export const TeamMemberSchema = SchemaFactory.createForClass(TeamMember);

/**
 * Who did something, saved with what they did: the owner's userId or a team
 * member's id, and their name at the time.
 */
export interface ActorRef {
  id: string;
  name: string;
}
