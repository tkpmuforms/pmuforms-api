import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { UserDocument } from 'src/database/schema';
import {
  RevCatWebhookPayload,
  GetSubscriberResponse,
} from './subscription.types';
import axios from 'axios';
import { AppConfigService } from 'src/config/config.service';
import { DateTime } from 'luxon';
import { UtilsService } from 'src/utils/utils.service';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { RevenueCatSubcriptionEvent } from './subscription.event';
import { StripeService } from 'src/stripe/stripe.service';
import {
  CreateStripeSubscriptionDto,
  AddStripePaymentMethodDto,
  ChangeSubscriptionPlanDto,
  DetachStripePaymentMethodDto,
} from './dto';
import { StripeWebhookService } from './stripe-webhook/stripe-webhook.service';
import { SubscriptionPlan } from 'src/enums';
import Stripe from 'stripe';
import { normalizeReferralCode } from 'src/growth/attribution';
import { promotionCodeProblem } from 'src/stripe/promo-codes';
import {
  ARTIST_PAID_EVENT,
  ArtistPaidEvent,
} from 'src/growth/referrals.service';

@Injectable()
export class SubscriptionService {
  private readonly logger = new Logger(SubscriptionService.name);
  private REVENUECAT_API_URL = 'https://api.revenuecat.com/v1';
  private REVENUECAT_API_KEY: string;

  constructor(
    @InjectModel('users') private userModel: Model<UserDocument>,
    private configService: AppConfigService,
    private utilsService: UtilsService,
    private eventEmitter: EventEmitter2,
    private stripeService: StripeService,
    private stripeWebhookService: StripeWebhookService,
  ) {
    this.REVENUECAT_API_KEY = this.configService.get('REVENUECAT_API_KEY');
  }

  private revenueCatAxiosInstance() {
    return axios.create({
      baseURL: this.REVENUECAT_API_URL,
      headers: {
        Authorization: `Bearer ${this.REVENUECAT_API_KEY}`,
      },
    });
  }

  private async updateSubscriptionStatus(userId: string) {
    const { subscriber } = await this.getUserSubcriptionInfo(userId);
    let isActive = false;

    const sandboxAllowed = this.configService.get('NODE_ENV') !== 'production';

    let subscription: string | undefined;
    if (subscriber.entitlements?.pro) {
      subscription = subscriber.entitlements.pro.product_identifier;
      const isSandbox = subscriber.subscriptions[subscription]?.is_sandbox;

      if (isSandbox && !sandboxAllowed) {
        isActive = false;
      } else {
        isActive ||=
          DateTime.fromISO(subscriber.entitlements.pro.expires_date) >
          DateTime.now();
      }
    }

    let currentSubscriptionPlan = SubscriptionPlan.NONE;
    if (subscription === 'monthly_full_access') {
      currentSubscriptionPlan = SubscriptionPlan.MONTHLY_FULL_ACCESS;
    } else if (subscription === 'pmu.forms.yearly') {
      currentSubscriptionPlan = SubscriptionPlan.MONTHLY_FULL_ACCESS;
    }

    await this.userModel.updateOne(
      { userId },
      {
        appStorePurchaseActive: isActive,
        subscriptionLastVerifiedDate: new Date(),
        currentSubscriptionPlan,
      },
    );
  }

  private async getUserSubcriptionInfo(userId: string) {
    try {
      const axios = this.revenueCatAxiosInstance();
      const res = await axios.get<GetSubscriberResponse>(
        `/subscribers/${userId}`,
      );
      return res.data;
    } catch (error) {
      this.logger.log(error.message ?? '', { trace: error });
      throw new InternalServerErrorException('Unable to get subscription');
    }
  }

  async handleRevenueCatSubscription(payload: RevCatWebhookPayload) {
    this.eventEmitter.emit(
      'revenuecat.subscription.webhook',
      new RevenueCatSubcriptionEvent({ webhookPayload: payload }),
    );

    return { message: 'success' };
  }

  async refreshSubscriptionStatus(userId: string) {
    await this.updateSubscriptionStatus(userId);
  }

  private async firstTimeSubscriberEmail(email: string, businessName?: string) {
    const businessNameToUse =
      !businessName || businessName === 'New Business' ? '' : businessName;
    const subject =
      'Thank You for Subscribing – Your PMU Forms Access Is Live!';

    const message = `
      <p>Hi  <strong>${businessNameToUse}</strong>,</p>
      <p>Welcome to PMU Forms – we’re so glad you’re here! Your beauty business just got a whole lot easier.💜</p>

      <p> Here’s your quick-start checklist to get you all set up! </p>
      <ul>
        <li>Update your business name: This shows up on all your forms. Go to <strong>Settings → Change Business Name</strong></li>
        <li>✅ Select the services you offer: This organizes your ready-to-use forms to match your offerings.</li>
        <li>📖 <a href="https://pmuforms.crunch.help/en/pmuforms-functionality/managing-your-services"> Watch the quick tutorial </a> </li>
        <li>✍️ Update your signature on file: Your signature will be automatically added to future client forms. <strong>Go to Settings → Update Signature</strong></li>
        <li>🔗 Visit and share your personalized form link: Add this link to your website, booking page, or social media so clients can complete forms ahead of time. We’ll notify you whenever a form is submitted — no need to check manually.</li>
        <li>🛠️ Customize your forms: You can remove any questions or entire forms that don’t apply to your services.</li>
        <li>🧹 <a href="https://pmuforms.crunch.help/en/pmuforms-functionality/how-do-i-delete-a-question-from-pmu-forms"> How to delete a question </a></li>
        <li>✏️  <a href="https://pmuforms.crunch.help/en/pmuforms-functionality/editing-forms"> How to edit a form </a></li>
      </ul>

      <p> Feel free to reply to this email or contact us anytime for questions at 512-521-1052.</p>
      <p>Regards,<br/>PMU Forms Team.</p>
    `;

    await this.utilsService.sendEmail({
      to: email,
      subject,
      message,
    });
  }

  @OnEvent('revenuecat.subscription.webhook', { async: true })
  async handleRevCatSubscription(eventPayload: RevenueCatSubcriptionEvent) {
    const {
      payload: { webhookPayload },
    } = eventPayload;

    const { app_user_id: userId, app_id } = webhookPayload.event;

    if (app_id !== this.configService.get('REVENUECAT_APP_ID')) {
      return { message: 'done' };
    }

    await this.updateSubscriptionStatus(userId);

    // a real App Store / Google Play payment: referral rewards
    const { type, period_type, price, environment } = webhookPayload.event;
    const sandbox =
      environment === 'SANDBOX' &&
      this.configService.get('NODE_ENV') === 'production';
    if (
      (type === 'INITIAL_PURCHASE' || type === 'RENEWAL') &&
      period_type !== 'TRIAL' &&
      Number(price) > 0 &&
      !sandbox
    ) {
      this.eventEmitter.emit(ARTIST_PAID_EVENT, {
        userId,
        channel: 'app-store',
      } satisfies ArtistPaidEvent);
    }

    if (webhookPayload.event.type === 'INITIAL_PURCHASE') {
      const user = await this.userModel.findOne({ userId });
      if (!user) {
        throw new NotFoundException(`User with id ${userId} not found`);
      }
      await this.firstTimeSubscriberEmail(user.email, user.businessName);
    }
  }

  private async getOrCreateStripeCustomerId(userId: string) {
    const artist = await this.userModel
      .findOne({ userId })
      .select('+stripeCustomerId');

    if (!artist) {
      throw new NotFoundException(`User with id ${userId} not found`);
    }

    if (artist.stripeCustomerId) {
      return artist.stripeCustomerId;
    }

    const stripeCustomer = await this.stripeService.findOrCreateCustomer(
      artist,
      async (customerId) =>
        Boolean(
          await this.userModel.exists({
            stripeCustomerId: customerId,
            userId: { $ne: artist.userId },
          }),
        ),
    );

    const updateResult = await this.userModel.updateOne(
      { _id: artist._id, stripeCustomerId: { $in: [null, undefined, ''] } },
      { $set: { stripeCustomerId: stripeCustomer.id } },
    );

    if (updateResult.modifiedCount === 1) {
      return stripeCustomer.id;
    }

    const refreshedArtist = await this.userModel
      .findById(artist._id)
      .select('+stripeCustomerId');

    if (refreshedArtist?.stripeCustomerId) {
      return refreshedArtist.stripeCustomerId;
    }

    return stripeCustomer.id;
  }

  async addStripePaymentMethod(
    artistId: string,
    { paymentMethodId }: AddStripePaymentMethodDto,
  ) {
    const artist = await this.userModel.findOne({ userId: artistId });

    if (!artist) {
      throw new NotFoundException(`artist with id ${artistId} not found`);
    }
    const stripeCustomerId = await this.getOrCreateStripeCustomerId(artistId);

    await this.stripeService.attachPaymentMethodToCustomer(
      paymentMethodId,
      stripeCustomerId,
    );

    // Update customer to set this PM as default
    await this.stripeService.updateDefaultPaymentMethod(
      stripeCustomerId,
      paymentMethodId,
    );

    await this.userModel.findByIdAndUpdate(artist._id, {
      defaultStripePaymentMethod: paymentMethodId,
    });
    return { success: true, message: 'Payment method added successfully' };
  }

  async detachPaymentMethod(
    artistId: string,
    { paymentMethodId }: DetachStripePaymentMethodDto,
  ) {
    return this.stripeService.detachPaymentMethod(paymentMethodId);
  }

  async listStripePaymentMethods(artistId: string) {
    const stripeCustomerId = await this.getOrCreateStripeCustomerId(artistId);

    return this.stripeService.listCustomerPaymentMethods({
      stripeCustomerId,
      type: 'card',
    });
  }

  async listStripeCustomerTransactions(artistId: string) {
    const artist = await this.userModel
      .findOne({ userId: artistId })
      .select('+stripeCustomerId');

    const stripeCustomerId = artist.stripeCustomerId;

    if (!stripeCustomerId) {
      return {
        invoices: [],
        hasMore: false,
        lastInvoiceId: null,
      };
    }

    const invoices = await this.stripeService.listCustomerTransactions(
      { stripeCustomerId },
      { limit: 10 },
    );

    const invoicesResponse = invoices.data.map((inv) => ({
      id: inv.id,
      amount: inv.amount_paid / 100, // convert cents → dollars
      currency: inv.currency,
      status: inv.status, // e.g. paid, open, uncollectible
      created: new Date(inv.created * 1000),
      hosted_invoice_url: inv.hosted_invoice_url,
    }));

    return {
      invoices: invoicesResponse,
      hasMore: invoices.has_more,
      lastInvoiceId: invoices.data.length
        ? invoices.data[invoices.data.length - 1].id
        : null,
    };
  }

  async createStripeSubscription(
    artistId: string,
    dto: CreateStripeSubscriptionDto,
  ) {
    const artist = await this.userModel.findOne({ userId: artistId });

    if (!artist) {
      throw new NotFoundException(`artist with id ${artistId} not found`);
    }

    if (artist.stripeSubscriptionId) {
      throw new BadRequestException(
        `artist with id ${artistId} already has a subscription- change subscription plan`,
      );
    }

    const { priceId, paymentMethodId, couponCode } = dto;
    // only our own plans: Starter, Pro monthly or Pro yearly
    await this.assertKnownPlan(priceId);

    const stripeCustomerId = await this.getOrCreateStripeCustomerId(artistId);

    let promotion: { promotionCodeId: string; coupon: Stripe.Coupon } | null =
      null;
    // a typed code is another artist's referral code or a Stripe promotion
    // code; checked before the card is saved, so a bad code changes nothing
    const typedReferral = couponCode
      ? await this.referralCodeFor(artist, couponCode)
      : null;
    if (typedReferral?.ok === false) {
      throw new BadRequestException(typedReferral.problem);
    }
    const referrerFromCode =
      typedReferral?.ok === true ? typedReferral.referrer : null;
    if (couponCode && !referrerFromCode) {
      promotion = await this.stripeService.usablePromotionCode(couponCode);
    }

    // invited by another artist (their link, or their code typed now): their
    // discount applies unless a promotion code was typed instead
    const referralReward = this.configService.get('REFERRAL_REWARD_CENTS');
    const useReferralDiscount =
      referralReward > 0 &&
      !artist.referralDiscountUsedAt &&
      (Boolean(referrerFromCode) ||
        (!couponCode && Boolean(artist.referredBy)));
    let referralCouponId: string | null = null;
    if (useReferralDiscount) {
      try {
        referralCouponId =
          await this.stripeService.ensureReferralCoupon(referralReward);
      } catch (error) {
        this.logger.error(
          `Referral discount unavailable for ${artistId}: ${(error as Error).message}`,
        );
        // they typed the code for this discount: don't charge full price
        if (referrerFromCode) {
          throw new BadRequestException(
            "We couldn't apply the referral code right now. Please try again.",
          );
        }
        // otherwise never block a subscription over the discount
      }
    }
    if (referrerFromCode && !artist.referredBy) {
      // the referrer gets their credit when this artist first really pays
      await this.userModel.updateOne(
        { _id: artist._id, referredBy: { $exists: false } },
        { $set: { referredBy: referrerFromCode.userId } },
      );
    }

    if (paymentMethodId) {
      await this.stripeService.attachPaymentMethodToCustomer(
        paymentMethodId,
        stripeCustomerId,
      );

      // Update customer to set this PM as default
      await this.stripeService.updateDefaultPaymentMethod(
        stripeCustomerId,
        paymentMethodId,
      );
      this.logger.log(
        `Set default payment method for customer ${stripeCustomerId} to ${paymentMethodId}`,
      );
      await this.userModel.findByIdAndUpdate(artist._id, {
        defaultStripePaymentMethod: paymentMethodId,
      });
    }

    const subscriptionResponse =
      await this.stripeService.createStripeSubscription({
        stripeCustomerId,
        defaultPaymentMethod: paymentMethodId,
        items: [{ price: priceId }],
        promotionCodeId: promotion?.promotionCodeId,
        couponId: promotion ? undefined : (referralCouponId ?? undefined),
        expand: ['latest_invoice.payment_intent'],
      });

    await this.userModel.findByIdAndUpdate(artist._id, {
      stripeSubscriptionId: subscriptionResponse.id,
      ...(referralCouponId && !promotion
        ? { referralDiscountUsedAt: new Date() }
        : {}),
    });

    return subscriptionResponse;
  }

  async getSubscription(artistId: string) {
    const artist = await this.userModel.findOne({ userId: artistId });
    if (!artist) {
      throw new NotFoundException(`artist with id ${artistId} not found`);
    }
    if (!artist.stripeSubscriptionId || !artist.stripeCustomerId) {
      throw new BadRequestException(
        `Artist ${artistId} does not have an active subscription, create a subscription.`,
      );
    }
    // the first invoice and the code used, so the payment page can say
    // "first month free with PMUSTUDIO26"
    return await this.stripeService.getSubscription(
      artist.stripeSubscriptionId,
      { expand: ['latest_invoice', 'discounts.promotion_code'] },
    );
  }

  async changeSubscriptionPlan(
    artistId: string,
    dto: ChangeSubscriptionPlanDto,
  ) {
    const artist = await this.userModel.findOne({ userId: artistId });

    if (!artist) {
      throw new NotFoundException(`artist with id ${artistId} not found`);
    }

    if (!artist.stripeCustomerId || !artist.stripeSubscriptionId) {
      throw new BadRequestException(
        `Artist ${artistId} does not have a Stripe customer ID, create a subscription.`,
      );
    }

    if (artist.activeStripePriceId === dto.newPriceId) {
      this.logger.warn(
        `Artist ${artistId} is already subscribed to price ${dto.newPriceId}. No change needed.`,
      );
      // Retrieve and return the current subscription as no change is made
      return this.stripeService.getSubscription(artist.stripeSubscriptionId);
    }

    if (!artist.stripeSubscriptionId) {
      throw new BadRequestException(
        `Artist ${artistId} does not have an active subscription to change, create a subscription.`,
      );
    }

    await this.assertKnownPlan(dto.newPriceId);
    // Starter is for new subscriptions; Pro subscribers aren't offered it
    const starterPriceId = this.configService.get('STRIPE_STARTER_PRICE_ID');
    if (starterPriceId && dto.newPriceId === starterPriceId) {
      throw new BadRequestException(
        "Switching to Starter isn't available on an existing subscription. Contact support if you need help with your plan.",
      );
    }

    if (dto.paymentMethodId) {
      await this.stripeService.attachPaymentMethodToCustomer(
        dto.paymentMethodId,
        artist.stripeCustomerId,
      );

      // Update customer to set this PM as default
      await this.stripeService.updateDefaultPaymentMethod(
        artist.stripeCustomerId,
        dto.paymentMethodId,
      );

      await this.userModel.findByIdAndUpdate(artist._id, {
        defaultStripePaymentMethod: dto.paymentMethodId,
      });
    }

    const promotion = dto.couponCode
      ? await this.stripeService.usablePromotionCode(dto.couponCode)
      : null;

    const stripeSubscription = await this.stripeService.getSubscription(
      artist.stripeSubscriptionId,
    );
    const updatedSubscription = await this.stripeService.updateSubscription({
      subscriptionId: artist.stripeSubscriptionId,
      cancelAtPeriodEnd: false,
      prorationBehavior: 'create_prorations', // handle billing adjustments
      items: [
        {
          price: dto.newPriceId,
          id: stripeSubscription.items.data?.[0]?.id,
        },
      ],
      promotionCodeId: promotion?.promotionCodeId,
    });

    return updatedSubscription;
  }

  async cancelSubscription(artistId: string) {
    const artist = await this.userModel.findOne({ userId: artistId });

    if (!artist) {
      throw new NotFoundException(`artist with id ${artistId} not found`);
    }

    if (!artist.stripeCustomerId) {
      throw new BadRequestException(
        `Artist ${artistId} does not have a Stripe customer ID, create a subscription.`,
      );
    }

    if (!artist.stripeSubscriptionId) {
      throw new BadRequestException(
        `Artist ${artistId} does not have an active subscription to cancel, create a subscription.`,
      );
    }

    const updatedSubscription = await this.stripeService.updateSubscription({
      subscriptionId: artist.stripeSubscriptionId,
      cancelAtPeriodEnd: true,
    });

    return updatedSubscription;
  }

  /**
   * Undoes a cancellation while the paid period is still running: the plan
   * carries on and renews as before.
   */
  async resumeSubscription(artistId: string) {
    const artist = await this.userModel.findOne({ userId: artistId });
    if (!artist) {
      throw new NotFoundException(`artist with id ${artistId} not found`);
    }
    if (!artist.stripeSubscriptionId) {
      throw new BadRequestException("You don't have a subscription to resume.");
    }

    const subscription = await this.stripeService.getSubscription(
      artist.stripeSubscriptionId,
    );
    if (!['active', 'trialing', 'past_due'].includes(subscription.status)) {
      throw new BadRequestException(
        'Your subscription has ended. Choose a plan to subscribe again.',
      );
    }
    if (!subscription.cancel_at_period_end && !subscription.cancel_at) {
      return subscription;
    }

    return await this.stripeService.updateSubscription({
      subscriptionId: artist.stripeSubscriptionId,
      cancelAtPeriodEnd: false,
    });
  }

  async getPlans() {
    return await this.stripeService.getPlans();
  }

  private async assertKnownPlan(priceId: string) {
    const plans = await this.stripeService.getPlans();
    const known = [plans.monthly, plans.yearly, plans.starter]
      .filter(Boolean)
      .map((plan) => plan!.priceId);
    if (!known.includes(priceId)) {
      throw new BadRequestException('Choose one of the available plans.');
    }
  }

  /**
   * Checks a code typed on the payment step: another artist's referral code
   * (for this artist's first subscription) or a Stripe promotion code.
   */
  async validateStripeCoupon(couponCode: string, artistId?: string) {
    const artist = artistId
      ? await this.userModel.findOne({ userId: artistId })
      : null;
    const referral = artist
      ? await this.referralCodeFor(artist, couponCode)
      : null;
    if (referral?.ok === false) {
      return { isValid: false, message: referral.problem, coupon: null };
    }
    if (referral?.ok === true) {
      const amountOff = this.configService.get('REFERRAL_REWARD_CENTS');
      return {
        isValid: true,
        message: 'Referral code applied',
        referral: true,
        // shaped like a Stripe coupon for the payment step
        coupon: {
          id: 'referral',
          name: `Invited by ${referral.referrer.businessName || 'a PMU Forms artist'}`,
          amount_off: amountOff,
          percent_off: null,
          currency: 'usd',
          duration: 'once',
          valid: true,
        } as unknown as Stripe.Coupon,
      };
    }

    return this.stripeService.validateStripeCoupon(couponCode);
  }

  /**
   * A code from a link or QR code, checked before anyone signs in, so the
   * login page can say what it's worth. Says nothing about whose code it is;
   * whether this artist can use it is checked again once they're signed in.
   */
  async previewCode(rawCode: string) {
    const code = normalizeReferralCode(rawCode);
    const none = {
      valid: false,
      code: code ?? null,
      message: 'Code not found',
    };
    if (!code) return none;

    const reward = this.configService.get('REFERRAL_REWARD_CENTS');
    if (reward > 0) {
      const referrer = await this.userModel.exists({ referralCode: code });
      if (referrer) {
        return {
          valid: true,
          code,
          kind: 'referral' as const,
          amountOffCents: reward,
          percentOff: null,
          duration: 'once',
        };
      }
    }

    const found = await this.stripeService.findPromotionCode(code);
    if (!found) return none;
    const problem = promotionCodeProblem(found.promo, found.coupon);
    if (problem) return { valid: false, code, message: problem };
    return {
      valid: true,
      code,
      kind: 'promotion' as const,
      amountOffCents: found.coupon.amount_off ?? null,
      percentOff: found.coupon.percent_off ?? null,
      duration: found.coupon.duration,
    };
  }

  /**
   * Whether a typed code is another artist's referral code, and if so,
   * whether this artist can use it: null when it isn't a referral code (so it
   * may be a Stripe promotion code).
   */
  private async referralCodeFor(
    artist: UserDocument,
    rawCode: string,
  ): Promise<
    | { ok: true; referrer: { userId: string; businessName?: string } }
    | { ok: false; problem: string }
    | null
  > {
    const code = normalizeReferralCode(rawCode);
    if (!code || !(this.configService.get('REFERRAL_REWARD_CENTS') > 0)) {
      return null;
    }
    const referrer = await this.userModel
      .findOne({ referralCode: code })
      .select('userId businessName email')
      .lean<{ userId: string; businessName?: string; email?: string }>();
    if (!referrer) return null;

    if (
      referrer.userId === artist.userId ||
      (referrer.email && referrer.email === artist.email)
    ) {
      return { ok: false, problem: "You can't use your own referral code." };
    }
    if (artist.referredBy && artist.referredBy !== referrer.userId) {
      return {
        ok: false,
        problem: 'You were already invited by another artist.',
      };
    }
    const subscribedBefore = Boolean(
      artist.referralDiscountUsedAt ||
        artist.referralQualifiedAt ||
        artist.activeStripePriceId ||
        artist.stripeSubscriptionActive ||
        artist.appStorePurchaseActive,
    );
    if (subscribedBefore) {
      return {
        ok: false,
        problem: "Referral codes are for an artist's first subscription.",
      };
    }
    return { ok: true, referrer };
  }

  async handleStripeWebhookEvent(
    signature: string | undefined,
    rawBody: Buffer | undefined,
  ) {
    if (!signature) {
      this.logger.warn('Webhook request missing Stripe signature header.');
      throw new BadRequestException('Missing Stripe signature header.');
    }

    if (!rawBody) {
      this.logger.error(
        'Webhook request missing raw body. Check server configuration.',
      );
      throw new BadRequestException('Missing raw request body.');
    }

    const event = await this.stripeService.constructStripeWebhookEvent(
      signature,
      rawBody,
    );

    try {
      // invoice.payment_succeeded;
      // invoice.payment_failed;
      // customer.subscription.updated;
      // customer.subscription.deleted;
      switch (event.type) {
        case 'invoice.paid':
        case 'invoice.payment_succeeded':
        case 'invoice.payment_failed':
          await this.stripeWebhookService.handleInvoiceUpdates(
            event.type,
            event,
          );
          break;
        case 'customer.subscription.updated':
        case 'customer.subscription.deleted':
          await this.stripeWebhookService.handleSubscriptionUpdates(
            event.type,
            event,
          );
          break;
        default:
          this.logger.log(`Unhandled event type: ${event.type}`);

          break;
      }
    } catch (error) {
      this.logger.error(
        `Error processing event ${event.id} (type: ${event.type}): ${error.message}`,
        error.stack,
      );

      throw new BadRequestException(
        `Error processing webhook event ${event.type}: ${error.message}`,
      );
    }
  }
}
