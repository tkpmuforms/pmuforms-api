import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AppConfigService } from 'src/config/config.service';
import { UserDocument } from 'src/database/schema';
import { StripeService } from 'src/stripe/stripe.service';
import { makeReferralCode, normalizeReferralCode } from './attribution';

/** Emitted when an artist makes a real (non-zero) subscription payment. */
export const ARTIST_PAID_EVENT = 'artist.subscription.paid';
export interface ArtistPaidEvent {
  userId: string;
  channel: 'stripe' | 'app-store';
}

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * "Give $19.99, get $19.99": an artist shares their link; the friend gets the
 * amount off their first web payment; once the friend pays for real, the
 * referrer gets the same amount as Stripe credit (taken off their next web
 * invoices).
 */
@Injectable()
export class ReferralsService {
  private readonly logger = new Logger(ReferralsService.name);

  constructor(
    @InjectModel('users') private readonly users: Model<UserDocument>,
    private readonly stripe: StripeService,
    private readonly config: AppConfigService,
  ) {}

  get rewardCents() {
    return this.config.get('REFERRAL_REWARD_CENTS');
  }

  /**
   * Straight to the artist app with the code saved: the friend signs up or
   * logs in and the payment step has the discount on. Also what a printed QR
   * code points to.
   */
  linkFor(code: string) {
    const base = (
      this.config.get('ARTIST_APP_URL') ?? 'https://artist.pmuforms.com'
    ).replace(/\/+$/, '');
    return `${base}/?code=${encodeURIComponent(code)}`;
  }

  async getOrCreateCode(artistId: string): Promise<string> {
    const artist = await this.users.findOne({ userId: artistId });
    if (!artist) throw new NotFoundException('Artist not found');
    if (artist.referralCode) return artist.referralCode;

    // a clash with another artist's code is very unlikely; just try again
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = makeReferralCode(attempt < 3 ? artist.businessName : null);
      try {
        const updated = await this.users.findOneAndUpdate(
          { _id: artist._id, referralCode: { $exists: false } },
          { $set: { referralCode: code } },
          { new: true },
        );
        if (updated?.referralCode) return updated.referralCode;
        // someone else set it at the same moment
        const current = await this.users.findById(artist._id);
        if (current?.referralCode) return current.referralCode;
      } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error;
      }
    }
    throw new Error('Could not create a referral code');
  }

  async summary(artistId: string) {
    const code = await this.getOrCreateCode(artistId);
    const artist = await this.users.findOne({ userId: artistId }).lean();
    const [invited, paid, rewarded] = await Promise.all([
      this.users.countDocuments({ referredBy: artistId }),
      this.users.countDocuments({
        referredBy: artistId,
        referralQualifiedAt: { $exists: true },
      }),
      this.users
        .find({ referredBy: artistId, referralRewardedAt: { $exists: true } })
        .select('referralRewardCents')
        .lean(),
    ]);

    return {
      code,
      link: this.linkFor(code),
      rewardCents: this.rewardCents,
      invited,
      paid,
      rewardsEarned: rewarded.length,
      creditEarnedCents: rewarded.reduce(
        (sum, r) => sum + (r.referralRewardCents ?? 0),
        0,
      ),
      maxRewardsPerYear: this.config.get('REFERRAL_MAX_REWARDS_PER_YEAR'),
      // this artist was referred and hasn't used their own discount yet
      referralDiscountAvailable: Boolean(
        artist?.referredBy &&
          !artist.referralDiscountUsedAt &&
          !artist.stripeSubscriptionId,
      ),
    };
  }

  /** At signup: remember who referred the new artist (never themselves). */
  async attachReferrer(newArtist: UserDocument, rawCode: unknown) {
    const code = normalizeReferralCode(rawCode);
    if (!code || newArtist.referredBy) return;
    const referrer = await this.users
      .findOne({ referralCode: code })
      .select('userId email')
      .lean();
    if (!referrer || referrer.userId === newArtist.userId) return;
    if (referrer.email && referrer.email === newArtist.email) return;

    const result = await this.users.updateOne(
      { _id: newArtist._id, referredBy: { $exists: false } },
      { $set: { referredBy: referrer.userId } },
    );
    // the signup reply shows it straight away, not just after a reload
    if (result.modifiedCount === 1) newArtist.referredBy = referrer.userId;
  }

  /**
   * The referred artist paid for real: reward the referrer once. Safe to call
   * on every payment; only the first one for a referred artist does anything.
   */
  @OnEvent(ARTIST_PAID_EVENT, { async: true })
  async onArtistPaid(event: ArtistPaidEvent) {
    try {
      await this.rewardReferrer(event.userId);
    } catch (error) {
      this.logger.error(
        `Referral reward for ${event.userId} failed: ${(error as Error).message}`,
      );
    }
  }

  async rewardReferrer(refereeUserId: string) {
    // claim it first so two webhooks at once can't both reward
    const referee = await this.users.findOneAndUpdate(
      {
        userId: refereeUserId,
        referredBy: { $exists: true },
        referralQualifiedAt: { $exists: false },
      },
      { $set: { referralQualifiedAt: new Date() } },
      { new: true },
    );
    if (!referee?.referredBy) return null;

    const referrer = await this.users.findOne({ userId: referee.referredBy });
    if (!referrer) {
      await this.skip(referee, 'referrer account no longer exists');
      return null;
    }

    const cap = this.config.get('REFERRAL_MAX_REWARDS_PER_YEAR');
    const rewardedThisYear = await this.users.countDocuments({
      referredBy: referrer.userId,
      referralRewardedAt: { $gte: new Date(Date.now() - YEAR_MS) },
    });
    if (rewardedThisYear >= cap) {
      await this.skip(referee, `yearly limit of ${cap} rewards reached`);
      return null;
    }

    const amountCents = this.rewardCents;
    if (amountCents <= 0) {
      await this.skip(referee, 'rewards are turned off');
      return null;
    }

    try {
      const customerId = await this.stripeCustomerFor(referrer);
      await this.stripe.creditCustomerBalance({
        stripeCustomerId: customerId,
        amountCents,
        description: `PMU Forms referral reward (${referee.businessName || 'a referred artist'})`,
        idempotencyKey: `referral-reward-${referee.userId}`,
      });
    } catch (error) {
      // let a later payment try again
      await this.users.updateOne(
        { _id: referee._id },
        { $unset: { referralQualifiedAt: 1 } },
      );
      throw error;
    }

    await this.users.updateOne(
      { _id: referee._id },
      {
        $set: {
          referralRewardedAt: new Date(),
          referralRewardCents: amountCents,
        },
      },
    );
    this.logger.log(
      `Credited ${referrer.userId} ${amountCents}c for referring ${referee.userId}`,
    );
    return { referrerId: referrer.userId, amountCents };
  }

  private async skip(referee: UserDocument, reason: string) {
    await this.users.updateOne(
      { _id: referee._id },
      { $set: { referralRewardSkipped: reason } },
    );
    this.logger.log(`No referral reward for ${referee.userId}: ${reason}`);
  }

  /** Credit needs a Stripe customer, even for artists who pay through the App Store. */
  private async stripeCustomerFor(artist: UserDocument): Promise<string> {
    if (artist.stripeCustomerId) return artist.stripeCustomerId;
    const customer = await this.stripe.findOrCreateCustomer(
      artist,
      async (customerId) =>
        Boolean(
          await this.users.exists({
            stripeCustomerId: customerId,
            userId: { $ne: artist.userId },
          }),
        ),
    );
    await this.users.updateOne(
      { _id: artist._id, stripeCustomerId: { $in: [null, undefined, ''] } },
      { $set: { stripeCustomerId: customer.id } },
    );
    const refreshed = await this.users.findById(artist._id);
    return refreshed?.stripeCustomerId || customer.id;
  }
}
