import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { SubscriptionPlan } from 'src/enums';

export type UserDocument = HydratedDocument<User>;

@Schema({ _id: false })
class Service {
  @Prop()
  id: number;

  @Prop()
  service: string;
}

@Schema({ _id: false })
export class Profile {
  @Prop()
  firstName: string;

  @Prop()
  lastName: string;

  @Prop()
  phoneNumber: string;

  @Prop()
  avatarUrl?: string;
}

/** Where the artist came from when they signed up (ad, referral link, search). */
@Schema({ _id: false })
export class Acquisition {
  @Prop() source?: string;
  @Prop() medium?: string;
  @Prop() campaign?: string;
  @Prop() content?: string;
  @Prop() term?: string;
  /** referral code from the link they signed up with */
  @Prop() ref?: string;
  @Prop() gclid?: string;
  @Prop() fbclid?: string;
  @Prop() ttclid?: string;
  @Prop() landingPage?: string;
  @Prop() referrer?: string;
  @Prop({ type: Date }) firstSeenAt?: Date;
  /** web, ios, android, or unknown (older app versions) */
  @Prop() platform?: string;
  /** their own answer to "How did you hear about PMU Forms?" (HEARD_FROM) */
  @Prop() heardFrom?: string;
  /** what they typed when the answer was "Other" */
  @Prop() heardFromOther?: string;
}

@Schema({ timestamps: true })
class User {
  @Prop()
  userId: string;

  @Prop({ default: false })
  appStorePurchaseActive: boolean;

  /** the live App Store product from RevenueCat; tells Starter from Pro */
  @Prop()
  appStoreProductId?: string;

  @Prop({ type: Date })
  subscriptionLastVerifiedDate: Date;

  @Prop()
  canSendPromotionEmails: boolean;

  @Prop()
  communicationEmail: string;

  @Prop({ type: Date })
  communicationEmailVerifiedDate: Date;

  @Prop({ required: true })
  email: string;

  @Prop()
  emailVerified: boolean;

  @Prop({ type: Date, default: null })
  lastLoggedIn: Date;

  // @Prop() // talked about removing this field and only using app store purchase active
  // isActive: boolean;

  @Prop()
  businessName: string;

  @Prop()
  businessUri: string;

  @Prop()
  businessPhoneNumber?: string;

  @Prop()
  businessAddress?: string;

  @Prop({ type: [Service], default: [] })
  services: Service[];

  /** @deprecated one phone only; kept so older records still get pushes. Use fcmTokens. */
  @Prop()
  fcmToken?: string;

  /** Starter limit emails already sent, e.g. "clients-warn", "appointments-full-2026-12" */
  @Prop({ type: [String], default: [] })
  planLimitNotices: string[];

  /** push tokens for every phone the owner is logged in on */
  @Prop({ type: [String], default: [] })
  fcmTokens: string[];

  @Prop()
  signature_url?: string;

  @Prop()
  website?: string;

  @Prop({
    enum: Object.values(SubscriptionPlan),
  })
  currentSubscriptionPlan: SubscriptionPlan;

  @Prop()
  defaultStripePaymentMethod?: string;

  @Prop({ unique: true })
  stripeCustomerId: string;

  @Prop({ default: false })
  stripeSubscriptionActive: boolean;

  @Prop()
  activeStripePriceId?: string;

  @Prop({ unique: true })
  stripeSubscriptionId?: string;

  @Prop()
  stripeNextBillingDate?: Date;

  @Prop({ type: Date })
  stripeLastSyncAt?: Date;

  @Prop({ type: Profile })
  profile: Profile;

  // ---- growth: signup source, referrals, onboarding emails

  @Prop({ type: Acquisition })
  acquisition?: Acquisition;

  /** this artist's own referral code, made the first time they open Refer */
  @Prop({ type: String, unique: true, sparse: true })
  referralCode?: string;

  /** userId of the artist whose link they signed up with */
  @Prop({ type: String, index: true })
  referredBy?: string;

  /** first real payment by this (referred) artist: the referrer earns a reward */
  @Prop({ type: Date })
  referralQualifiedAt?: Date;

  /** when the referrer was credited for this artist */
  @Prop({ type: Date })
  referralRewardedAt?: Date;

  @Prop()
  referralRewardCents?: number;

  /** why no reward was given, e.g. the yearly cap */
  @Prop()
  referralRewardSkipped?: string;

  /** when this artist's referral discount was applied to their subscription */
  @Prop({ type: Date })
  referralDiscountUsedAt?: Date;

  /** set at signup; only artists who have it get onboarding emails */
  @Prop({ type: Date })
  onboardingEmailsStartedAt?: Date;

  @Prop({ type: [String], default: undefined })
  onboardingEmailsSent?: string[];

  /** unsubscribed from PMU Forms tips and onboarding emails */
  /** paper-form scans used today (YYYY-MM-DD, UTC), to cap AI cost */
  @Prop()
  formScanDay?: string;

  @Prop()
  formScanCount?: number;

  @Prop()
  marketingEmailsOptOut?: boolean;
}

export const UserSchema = SchemaFactory.createForClass(User);

// the onboarding email job looks for recent signups
UserSchema.index({ onboardingEmailsStartedAt: 1 }, { sparse: true });
