import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Model } from 'mongoose';
import { AppConfigService } from 'src/config/config.service';
import { IntegrationDocument, UserDocument } from 'src/database/schema';
import { IntegrationStatus } from 'src/enums';
import { promotionCodeProblem } from 'src/stripe/promo-codes';
import { StripeService } from 'src/stripe/stripe.service';
import { UtilsService } from 'src/utils/utils.service';
import { normalizeReferralCode } from './attribution';
import {
  LATE_LIMIT_HOURS,
  ONBOARDING_STEPS,
  OnboardingStep,
  renderOnboardingEmail,
} from './onboarding-emails';
import { renderWelcomeEmail, WelcomeOffer } from './welcome-email';

const HOUR = 60 * 60 * 1000;
const DEFAULT_ARTIST_APP = 'https://artist.pmuforms.com';
const LOGO_URL = 'https://pmuforms.com/icon-192.png';
const IOS_APP_URL = 'https://apps.apple.com/us/app/pmu-forms/id1497270923';
const ANDROID_APP_URL =
  'https://play.google.com/store/apps/details?id=com.pmuforms.mobile';

/**
 * Day 1, 3 and 7 emails to artists who signed up but haven't subscribed.
 * Only artists who signed up after this shipped get them (they have
 * onboardingEmailsStartedAt), they stop once the artist subscribes, and every
 * email has an unsubscribe link.
 */
@Injectable()
export class OnboardingService {
  private readonly logger = new Logger(OnboardingService.name);

  constructor(
    @InjectModel('users') private readonly users: Model<UserDocument>,
    @InjectModel('integrations')
    private readonly integrations: Model<IntegrationDocument>,
    private readonly utils: UtilsService,
    private readonly config: AppConfigService,
    private readonly stripe: StripeService,
  ) {}

  // ------------------------------------------------------------ unsubscribe

  private sign(userId: string) {
    return createHmac('sha256', this.config.get('JWT_SECRET'))
      .update(`marketing-unsubscribe:${userId}`)
      .digest('base64url')
      .slice(0, 32);
  }

  unsubscribeUrl(userId: string) {
    const api = this.config.get('API_URL').replace(/\/+$/, '');
    const params = new URLSearchParams({ u: userId, t: this.sign(userId) });
    return `${api}/api/growth/unsubscribe?${params.toString()}`;
  }

  verifyUnsubscribe(userId: unknown, token: unknown) {
    if (typeof userId !== 'string' || typeof token !== 'string' || !userId) {
      return false;
    }
    const expected = Buffer.from(this.sign(userId));
    const given = Buffer.from(token);
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  async unsubscribe(userId: unknown, token: unknown) {
    if (!this.verifyUnsubscribe(userId, token)) return false;
    await this.users.updateOne(
      { userId: userId as string },
      { $set: { marketingEmailsOptOut: true } },
    );
    return true;
  }

  // ------------------------------------------------------------ sending

  private appUrl() {
    return (this.config.get('ARTIST_APP_URL') ?? DEFAULT_ARTIST_APP).replace(
      /\/+$/,
      '',
    );
  }

  private unsubscribeHeaders(userId: string) {
    const unsubscribe = this.unsubscribeUrl(userId);
    return {
      'List-Unsubscribe': `<${unsubscribe}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    };
  }

  // ------------------------------------------------------------ welcome

  /**
   * The discount a new artist can use, best first: a fellow artist's
   * referral, the Stripe promotion code they signed up with (an academy's
   * code link), or the first working code every new artist gets
   * (SIGNUP_PROMO_CODE, comma-separated).
   * Codes that are expired, used up or switched off are skipped. Never
   * throws: no offer is better than no email.
   */
  async offerFor(artist: UserDocument): Promise<WelcomeOffer | null> {
    const reward = this.config.get('REFERRAL_REWARD_CENTS');
    if (artist.referredBy && !artist.referralDiscountUsedAt && reward > 0) {
      return {
        kind: 'referral',
        amountOffCents: reward,
        percentOff: null,
        duration: 'once',
      };
    }

    const codes = [
      artist.acquisition?.ref,
      ...(this.config.get('SIGNUP_PROMO_CODE') ?? '').split(','),
    ]
      .map((c) => normalizeReferralCode(c))
      .filter((c): c is string => Boolean(c));
    for (const code of new Set(codes)) {
      const offer = await this.promotionOffer(code, artist.userId);
      if (offer) return offer;
    }
    return null;
  }

  private async promotionOffer(
    code: string,
    userId: string,
  ): Promise<WelcomeOffer | null> {
    try {
      const found = await this.stripe.findPromotionCode(code);
      if (!found || promotionCodeProblem(found.promo, found.coupon)) {
        return null;
      }
      const { coupon } = found;
      return {
        kind: 'code',
        code: found.promo.code,
        amountOffCents: coupon.amount_off ?? null,
        percentOff: coupon.percent_off ?? null,
        duration: coupon.duration,
        durationInMonths: coupon.duration_in_months ?? null,
      };
    } catch (error) {
      this.logger.warn(
        `Offer lookup (${code}) for ${userId} failed: ${(error as Error).message}`,
      );
      return null;
    }
  }

  /** The offer for the web payment step; none once they've subscribed. */
  async offerForArtist(userId: string) {
    const artist = await this.users.findOne({ userId });
    if (
      !artist ||
      artist.stripeSubscriptionActive ||
      artist.appStorePurchaseActive
    ) {
      return { offer: null };
    }
    return { offer: await this.offerFor(artist) };
  }

  /** Sent once, right after the artist's account is created. */
  async sendWelcome(userId: string) {
    const artist = await this.users.findOne({ userId });
    if (!artist?.email) return false;

    const app = this.appUrl();
    const { subject, html } = renderWelcomeEmail(
      {
        businessName: artist.businessName,
        offer: await this.offerFor(artist),
      },
      {
        app,
        subscribe: `${app}/profile/payment`,
        unsubscribe: this.unsubscribeUrl(artist.userId),
        postalAddress: this.config.get('COMPANY_POSTAL_ADDRESS'),
        logo: LOGO_URL,
        ios: IOS_APP_URL,
        android: ANDROID_APP_URL,
      },
    );

    await this.utils.sendEmailOrThrow({
      to: artist.email,
      subject,
      message: html,
      replyTo: this.config.get('CONTACT_US_EMAIL'),
      headers: this.unsubscribeHeaders(artist.userId),
      // from contact@, a person's inbox, not admin@
      account: 'contact',
    });
    return true;
  }

  // ------------------------------------------------------------ onboarding

  /** Which step (if any) is due for this artist right now. */
  dueStep(artist: UserDocument, now = new Date()): OnboardingStep | null {
    const started = artist.onboardingEmailsStartedAt?.getTime();
    if (!started) return null;
    const sent = new Set(artist.onboardingEmailsSent ?? []);
    const hours = (now.getTime() - started) / HOUR;
    // the latest step that's due and not too late; earlier missed ones are skipped
    const due = ONBOARDING_STEPS.filter(
      (s) =>
        hours >= s.afterHours &&
        hours < s.afterHours + LATE_LIMIT_HOURS &&
        !sent.has(s.step),
    );
    return due.length ? due[due.length - 1].step : null;
  }

  async runDue(now = new Date()) {
    const lastStep = ONBOARDING_STEPS[ONBOARDING_STEPS.length - 1];
    const oldest = new Date(
      now.getTime() - (lastStep.afterHours + LATE_LIMIT_HOURS) * HOUR,
    );
    const candidates = await this.users.find({
      onboardingEmailsStartedAt: {
        $gte: oldest,
        $lte: new Date(now.getTime() - 24 * HOUR),
      },
      marketingEmailsOptOut: { $ne: true },
      appStorePurchaseActive: { $ne: true },
      stripeSubscriptionActive: { $ne: true },
    });

    const sent: Array<{ userId: string; step: OnboardingStep }> = [];
    for (const artist of candidates) {
      const step = this.dueStep(artist, now);
      if (!step || !artist.email) continue;
      try {
        if (await this.send(artist, step))
          sent.push({ userId: artist.userId, step });
      } catch (error) {
        this.logger.error(
          `Onboarding ${step} for ${artist.userId} failed: ${(error as Error).message}`,
        );
      }
    }
    return sent;
  }

  private async send(artist: UserDocument, step: OnboardingStep) {
    // claim the step first so a second run (or server) can't send it again
    const claimed = await this.users.updateOne(
      { _id: artist._id, onboardingEmailsSent: { $ne: step } },
      { $push: { onboardingEmailsSent: step } },
    );
    if (claimed.modifiedCount !== 1) return false;

    const app = this.appUrl();
    const offer = await this.offerFor(artist);
    const name = artist.businessName?.trim();
    const { subject, html } = renderOnboardingEmail(
      step,
      {
        businessName: name,
        hasBusinessName: Boolean(name && !/^new business/i.test(name)),
        done: {
          bookingApp: Boolean(
            await this.integrations.exists({
              artistId: artist.userId,
              status: IntegrationStatus.CONNECTED,
            }),
          ),
          services: (artist.services ?? []).length > 0,
          signature: Boolean(artist.signature_url),
        },
        offer,
      },
      {
        app,
        subscribe: `${app}/profile/payment`,
        unsubscribe: this.unsubscribeUrl(artist.userId),
        postalAddress: this.config.get('COMPANY_POSTAL_ADDRESS'),
      },
    );

    try {
      await this.utils.sendEmailOrThrow({
        to: artist.email,
        subject,
        message: html,
        replyTo: this.config.get('CONTACT_US_EMAIL'),
        headers: this.unsubscribeHeaders(artist.userId),
        // from contact@, a person's inbox, not admin@
        account: 'contact',
      });
    } catch (error) {
      // not sent: let the next run try again while it's still on time
      await this.users.updateOne(
        { _id: artist._id },
        { $pull: { onboardingEmailsSent: step } },
      );
      throw error;
    }
    return true;
  }
}
