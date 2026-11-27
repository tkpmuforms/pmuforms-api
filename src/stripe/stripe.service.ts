import {
  BadRequestException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { AppConfigService } from 'src/config/config.service';
import { UserDocument } from 'src/database/schema';
import Stripe from 'stripe';
import {
  pickPlans,
  promotionCodeProblem,
  SubscriptionPlans,
} from './promo-codes';

const ENDED_SUBSCRIPTION = new Set<string>(['canceled', 'incomplete_expired']);

@Injectable()
export class StripeService {
  private readonly logger = new Logger(StripeService.name);

  constructor(
    @Inject('STRIPE_CLIENT') private stripe: Stripe,
    private config: AppConfigService,
  ) {}

  async detachPaymentMethod(paymentMethodId: string) {
    try {
      return this.stripe.paymentMethods.detach(paymentMethodId);
    } catch (error: unknown) {
      const message =
        (error as any)?.message ?? 'Error detaching payment method ';
      this.logger.error(`Error detaching payment method: ${error}`);
      throw new BadRequestException(message, {
        cause: error,
        description: 'Error detaching payment method ',
      });
    }
  }

  async attachPaymentMethodToCustomer(
    paymentMethodId: string,
    stripeCustomerId: string,
  ) {
    try {
      await this.stripe.paymentMethods.attach(paymentMethodId, {
        customer: stripeCustomerId,
      });
    } catch (error: unknown) {
      const message =
        (error as any)?.message ?? 'Error attaching payment method to customer';
      this.logger.error(`Error attaching payment method: ${error}`);
      throw new BadRequestException(message, {
        cause: error,
        description: 'Error attaching payment method to customer',
      });
    }
  }

  async updateDefaultPaymentMethod(
    stripeCustomerId: string,
    paymentMethodId: string,
  ) {
    try {
      await this.stripe.paymentMethods.attach(paymentMethodId, {
        customer: stripeCustomerId,
      });
    } catch (error: unknown) {
      const message =
        (error as any)?.message ??
        'Error updating default payment method of customer';
      this.logger.error(`Error updating default payment method: ${error}`);
      throw new BadRequestException(message, {
        cause: error,
        description: 'Error updating default payment method of customer',
      });
    }
  }

  /**
   * The artist's Stripe customer: one that already has their email, or else
   * a new one. Without the email check an artist could end up with several,
   * e.g. after a second account with the same email, a database that didn't
   * have the id, or a retry after the 24-hour idempotency window.
   *
   * `isTaken` says whether another artist in our database already uses a
   * customer; those are never reused.
   */
  async findOrCreateCustomer(
    artist: UserDocument,
    isTaken: (customerId: string) => Promise<boolean> = async () => false,
  ): Promise<Stripe.Customer> {
    const existing = await this.customerWithEmail(artist, isTaken);
    if (existing) return existing;
    return this.createStripeCustomer(artist);
  }

  /** An existing customer with the artist's email, best match first. */
  private async customerWithEmail(
    artist: UserDocument,
    isTaken: (customerId: string) => Promise<boolean>,
  ): Promise<Stripe.Customer | null> {
    const email = artist.email?.trim();
    if (!email) return null;
    try {
      // Stripe matches the email exactly, case included
      const found = new Map<string, Stripe.Customer>();
      for (const value of new Set([email, email.toLowerCase()])) {
        const page = await this.stripe.customers.list({
          email: value,
          limit: 20,
        });
        for (const customer of page.data) found.set(customer.id, customer);
      }
      // this artist's own customer first, then the oldest
      const mine = (c: Stripe.Customer) =>
        c.metadata?.userId === artist.userId ? 0 : 1;
      const candidates = [...found.values()].sort(
        (a, b) => mine(a) - mine(b) || a.created - b.created,
      );

      for (const customer of candidates) {
        if (await isTaken(customer.id)) continue;
        if (customer.metadata?.userId !== artist.userId) {
          await this.stripe.customers
            .update(customer.id, { metadata: { userId: artist.userId } })
            .catch((error: unknown) =>
              this.logger.warn(
                `Couldn't tag Stripe customer ${customer.id}: ${(error as Error)?.message}`,
              ),
            );
        }
        this.logger.log(
          `Reusing Stripe customer ${customer.id} for artist ${artist.userId}`,
        );
        return customer;
      }
      return null;
    } catch (error: unknown) {
      // a failed lookup mustn't stop the artist paying
      this.logger.warn(
        `Stripe customer lookup for ${artist.userId} failed: ${(error as Error)?.message}`,
      );
      return null;
    }
  }

  async createStripeCustomer(artist: UserDocument) {
    try {
      const stripeCustomer = await this.stripe.customers.create(
        {
          email: artist.email,
          name: artist.businessName,
          metadata: {
            userId: artist.userId,
          },
        },
        {
          idempotencyKey: `create_stripe_customer_${artist.userId}`,
        },
      );
      return stripeCustomer;
    } catch (error: unknown) {
      this.logger.error(
        `Error creating stripe customer- ${JSON.stringify(error)}`,
      );
      throw new InternalServerErrorException(
        `Unable to create stripe customer`,
        { cause: error },
      );
    }
  }

  async getStripeCustomer(stripeCustomerId: string) {
    try {
      // Fetch customer directly from Stripe
      return await this.stripe.customers.retrieve(stripeCustomerId);
    } catch (error: unknown) {
      const message =
        (error as any)?.message ?? 'Error retrieving customer from Stripe';
      this.logger.error(`Error retrieving customer from Stripe: ${error}`);
      throw new BadRequestException(message, {
        cause: error,
        description: 'Error retrieving customer from Stripe',
      });
    }
  }

  async createStripeSubscription(params: {
    stripeCustomerId: string;
    defaultPaymentMethod?: string;
    items: Stripe.SubscriptionCreateParams['items'];
    expand: Stripe.SubscriptionCreateParams['expand'];
    trialPeriodDays?: number;
    couponId?: string;
    /** a code the artist typed; Stripe applies its limits and counts the use */
    promotionCodeId?: string;
  }) {
    try {
      const { stripeCustomerId, items, trialPeriodDays, expand } = params;
      return await this.stripe.subscriptions.create({
        customer: stripeCustomerId,
        default_payment_method: params.defaultPaymentMethod,
        items: items,
        trial_period_days: trialPeriodDays,
        discounts: params.promotionCodeId
          ? [{ promotion_code: params.promotionCodeId }]
          : params.couponId
            ? [{ coupon: params.couponId }]
            : undefined,
        expand,
      });
    } catch (error: unknown) {
      const message = (error as any)?.message ?? 'Error creating subscription';
      this.logger.error(`Error creating stripe subscription: ${error}`);
      throw new BadRequestException(message, {
        cause: error,
        description: 'Error creating stripe subscription',
      });
    }
  }

  async getSubscription(
    subscriptionId: string,
    options?: { expand: string[] },
  ): Promise<Stripe.Subscription> {
    try {
      const subscription = await this.stripe.subscriptions.retrieve(
        subscriptionId,
        options,
      );
      return subscription;
    } catch (error: unknown) {
      const message = (error as any)?.message ?? 'Error getting subscription';
      this.logger.error(`Error getting stripe subscription: ${error}`);
      throw new BadRequestException(message, {
        cause: error,
        description: 'Error getting stripe subscription',
      });
    }
  }

  /**
   * Ends every live subscription the customer has, right away (used when an
   * artist deletes their account). Missing or already-ended ones are fine.
   */
  async cancelAllSubscriptionsNow(params: {
    customerId?: string;
    subscriptionId?: string;
  }) {
    const ids = new Set<string>();
    if (params.subscriptionId) ids.add(params.subscriptionId);
    if (params.customerId) {
      try {
        const list = await this.stripe.subscriptions.list({
          customer: params.customerId,
          status: 'all',
          limit: 100,
        });
        list.data
          .filter((s) => !ENDED_SUBSCRIPTION.has(s.status))
          .forEach((s) => ids.add(s.id));
      } catch (error) {
        if ((error as { code?: string })?.code !== 'resource_missing') {
          throw error;
        }
      }
    }
    for (const id of ids) {
      try {
        const sub = await this.stripe.subscriptions.retrieve(id);
        if (ENDED_SUBSCRIPTION.has(sub.status)) continue;
        await this.stripe.subscriptions.cancel(id);
      } catch (error) {
        if ((error as { code?: string })?.code !== 'resource_missing') {
          throw error;
        }
      }
    }
    return [...ids];
  }

  async updateSubscription(params: {
    subscriptionId: string;
    cancelAtPeriodEnd: boolean;
    prorationBehavior?: Stripe.SubscriptionUpdateParams['proration_behavior'];
    items?: Stripe.SubscriptionUpdateParams['items'];
    couponId?: string;
    /** a code the artist typed; Stripe applies its limits and counts the use */
    promotionCodeId?: string;
  }) {
    try {
      const { subscriptionId, cancelAtPeriodEnd, prorationBehavior, items } =
        params;
      return await this.stripe.subscriptions.update(subscriptionId, {
        cancel_at_period_end: cancelAtPeriodEnd,
        proration_behavior: prorationBehavior, // handle billing adjustments
        items: items,
        discounts: params.promotionCodeId
          ? [{ promotion_code: params.promotionCodeId }]
          : params.couponId
            ? [{ coupon: params.couponId }]
            : undefined,
      });
    } catch (error: unknown) {
      const message = (error as any)?.message ?? 'Error updating subscription';
      this.logger.error(`Error updating stripe subscription: ${error}`);
      throw new BadRequestException(message, {
        cause: error,
        description: 'Error updating stripe subscription',
      });
    }
  }

  async listCustomerPaymentMethods(params: {
    stripeCustomerId: string;
    type: Stripe.PaymentMethodListParams['type'];
  }) {
    try {
      return this.stripe.paymentMethods.list({
        customer: params.stripeCustomerId,
        type: params.type,
      });
    } catch (error: unknown) {
      const message =
        (error as any)?.message ?? 'Error listing stripe customer transactions';
      this.logger.error(`Error creating stripe subscription: ${error}`);
      throw new InternalServerErrorException(message, {
        cause: error,
        description: 'Error listing stripe customer payment methods',
      });
    }
  }

  async listCustomerTransactions(
    params: {
      stripeCustomerId: string;
    },
    { limit = 10, startingAfter }: { limit?: number; startingAfter?: string },
  ) {
    try {
      const { stripeCustomerId } = params;
      return await this.stripe.invoices.list({
        customer: stripeCustomerId,
        limit,
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      });
    } catch (error: unknown) {
      const message =
        (error as any)?.message ?? 'Error listing customer transactions';
      this.logger.error(`Error listing customer transactions: ${error}`);
      throw new InternalServerErrorException(message, {
        cause: error,
        description: 'Error listing stripe customer transactions',
      });
    }
  }

  async listCustomerSubscriptions(
    params: {
      stripeCustomerId: string;
      status: Stripe.SubscriptionListParams['status'];
    },
    options: { limit?: number; startingAfter?: string },
  ) {
    try {
      const { stripeCustomerId, status } = params;
      const { limit = 10, startingAfter } = options;
      return await this.stripe.subscriptions.list({
        customer: stripeCustomerId,
        status,
        limit,
        starting_after: startingAfter,
      });
    } catch (error: unknown) {
      const message =
        (error as any)?.message ?? 'Error listing customer subcripnsons';
      this.logger.error(`Error listing customer subcripnsons: ${error}`);
      throw new InternalServerErrorException(message, {
        cause: error,
        description: 'Error listing customer subcripnsons',
      });
    }
  }

  async constructStripeWebhookEvent(signature: string, rawBody: Buffer) {
    try {
      const event = this.stripe.webhooks.constructEvent(
        rawBody,
        signature,
        this.config.get('STRIPE_WEBHOOK_SECRET'),
      );
      this.logger.log(
        `Stripe event constructed successfully: ${event.id}, Type: ${event.type}`,
      );

      return event;
    } catch (err) {
      this.logger.error(
        `Webhook signature verification failed: ${err.message}`,
        err.stack,
      );
      throw new BadRequestException(
        `Webhook error (signature verification failed): ${err.message}`,
      );
    }
  }

  /**
   * The coupon a referred artist gets on their first web subscription:
   * a fixed amount off once (so a yearly plan isn't a free year). Created the
   * first time it's needed; the id includes the amount so changing
   * REFERRAL_REWARD_CENTS makes a new coupon instead of editing the old one.
   */
  async ensureReferralCoupon(amountCents: number): Promise<string> {
    const id = `pmuforms-referral-${amountCents}`;
    try {
      const existing = await this.stripe.coupons.retrieve(id);
      if (existing?.valid) return existing.id;
    } catch (error: unknown) {
      if ((error as any)?.code !== 'resource_missing') {
        this.logger.error(`Error reading referral coupon: ${error}`);
        throw error;
      }
    }
    const coupon = await this.stripe.coupons.create(
      {
        id,
        amount_off: amountCents,
        currency: 'usd',
        duration: 'once',
        name: 'Referral: off your first payment',
      },
      { idempotencyKey: `coupon-${id}` },
    );
    return coupon.id;
  }

  /**
   * Adds credit to a customer's Stripe balance; Stripe takes it off their
   * next invoices. The idempotency key makes retries safe.
   */
  async creditCustomerBalance(params: {
    stripeCustomerId: string;
    amountCents: number;
    description: string;
    idempotencyKey: string;
  }) {
    return this.stripe.customers.createBalanceTransaction(
      params.stripeCustomerId,
      {
        // negative = credit in the customer's favour
        amount: -Math.abs(params.amountCents),
        currency: 'usd',
        description: params.description,
      },
      { idempotencyKey: params.idempotencyKey },
    );
  }

  /** the active promotion code an artist typed (any case), with its coupon */
  async findPromotionCode(
    code: string,
  ): Promise<{ promo: Stripe.PromotionCode; coupon: Stripe.Coupon } | null> {
    try {
      const promoList = await this.stripe.promotionCodes.list({
        code: code.trim(),
        active: true,
        limit: 1,
      });
      const promo = promoList.data[0];
      if (!promo) return null;

      const couponRef = promo.promotion.coupon;
      if (!couponRef) return null;
      const coupon =
        typeof couponRef === 'string'
          ? await this.stripe.coupons.retrieve(couponRef)
          : couponRef;
      return { promo, coupon };
    } catch (error: unknown) {
      if ((error as any)?.type === 'StripeInvalidRequestError') {
        return null;
      }
      const message =
        (error as any)?.message ?? 'Error validating Stripe coupon code';
      this.logger.error(`Error validating Stripe coupon code: ${error}`);
      throw new InternalServerErrorException(message, {
        cause: error,
        description: 'Error validating Stripe coupon code',
      });
    }
  }

  /**
   * A typed code that can be used now: its promotion code id (what the
   * subscription is given, so Stripe enforces the code's limits) and coupon.
   * Throws with a message for the artist otherwise.
   */
  async usablePromotionCode(code: string) {
    const found = await this.findPromotionCode(code);
    if (!found) {
      throw new BadRequestException(`Coupon code ${code} not found`);
    }
    const problem = promotionCodeProblem(found.promo, found.coupon);
    if (problem) {
      throw new BadRequestException(problem);
    }
    return { promotionCodeId: found.promo.id, coupon: found.coupon };
  }

  async getStripeCouponByCode(
    couponCode: string,
  ): Promise<Stripe.Coupon | null> {
    return (await this.findPromotionCode(couponCode))?.coupon ?? null;
  }

  async validateStripeCoupon(couponCode: string): Promise<{
    isValid: boolean;
    message: string;
    coupon: Stripe.Coupon | null;
  }> {
    const found = await this.findPromotionCode(couponCode);
    if (!found) {
      this.logger.warn(`Coupon code not found: ${couponCode}`);
      return { isValid: false, message: 'Coupon code not found', coupon: null };
    }
    const problem = promotionCodeProblem(found.promo, found.coupon);
    return {
      isValid: !problem,
      message: problem ?? 'Coupon is valid',
      coupon: found.coupon,
    };
  }

  private plansCache: { at: number; plans: SubscriptionPlans } | null = null;

  /** the web subscription plans, read from Stripe (cached for 10 minutes) */
  async getPlans(): Promise<SubscriptionPlans> {
    if (this.plansCache && Date.now() - this.plansCache.at < 10 * 60 * 1000) {
      return this.plansCache.plans;
    }
    try {
      const prices = await this.stripe.prices.list({
        active: true,
        type: 'recurring',
        limit: 100,
      });
      const plans = pickPlans(prices.data, {
        monthly: this.config.get('STRIPE_MONTHLY_PRICE_ID'),
        yearly: this.config.get('STRIPE_YEARLY_PRICE_ID'),
        starter: this.config.get('STRIPE_STARTER_PRICE_ID'),
      });
      this.plansCache = { at: Date.now(), plans };
      return plans;
    } catch (error: unknown) {
      this.logger.error(`Error reading Stripe plans: ${error}`);
      throw new InternalServerErrorException('Could not load plans');
    }
  }
}
