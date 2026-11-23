import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Model } from 'mongoose';
import { AppConfigService } from 'src/config/config.service';
import { UserDocument } from 'src/database/schema';
import { UtilsService } from 'src/utils/utils.service';
import {
  LATE_LIMIT_HOURS,
  ONBOARDING_STEPS,
  OnboardingStep,
  renderOnboardingEmail,
} from './onboarding-emails';

const HOUR = 60 * 60 * 1000;
const DEFAULT_ARTIST_APP = 'https://artist.pmuforms.com';

const formatCents = (cents: number) => `$${(cents / 100).toFixed(2)}`;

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
    private readonly utils: UtilsService,
    private readonly config: AppConfigService,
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
    const referralDiscount =
      artist.referredBy && !artist.referralDiscountUsedAt
        ? formatCents(this.config.get('REFERRAL_REWARD_CENTS'))
        : null;
    const name = artist.businessName?.trim();
    const { subject, html } = renderOnboardingEmail(
      step,
      {
        businessName: name,
        hasBusinessName: Boolean(name && !/^new business/i.test(name)),
        hasServices: (artist.services ?? []).length > 0,
        hasSignature: Boolean(artist.signature_url),
        referralDiscount:
          referralDiscount && this.config.get('REFERRAL_REWARD_CENTS') > 0
            ? referralDiscount
            : null,
      },
      {
        app,
        subscribe: `${app}/profile/payment`,
        unsubscribe: this.unsubscribeUrl(artist.userId),
        postalAddress: this.config.get('COMPANY_POSTAL_ADDRESS'),
      },
    );

    const unsubscribe = this.unsubscribeUrl(artist.userId);
    try {
      await this.utils.sendEmailOrThrow({
        to: artist.email,
        subject,
        message: html,
        replyTo: this.config.get('CONTACT_US_EMAIL'),
        headers: {
          'List-Unsubscribe': `<${unsubscribe}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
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
