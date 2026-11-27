import { TeamService } from 'src/team/team.service';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { JwtService } from '@nestjs/jwt';
import { getModelToken, MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model } from 'mongoose';
import request from 'supertest';
import { AuthController } from 'src/auth/auth.controller';
import { AuthService } from 'src/auth/auth.service';
import { OnboardingService } from './onboarding.service';
import { AppConfigService } from 'src/config/config.service';
import {
  CustomerSchema,
  IntegrationSchema,
  TeamMemberSchema,
  RelationshipSchema,
  UserDocument,
  UserSchema,
} from 'src/database/schema';
import { FirebaseService } from 'src/firebase/firebase.service';
import { StripeService } from 'src/stripe/stripe.service';
import { StripeWebhookService } from 'src/subscription/stripe-webhook/stripe-webhook.service';
import { SubscriptionService } from 'src/subscription/subscription.service';
import { UtilsService } from 'src/utils/utils.service';
import { ReferralsService } from './referrals.service';

jest.setTimeout(120_000);

/**
 * The whole referral journey, through the real signup endpoint and services
 * on a real (in-memory) MongoDB; only Firebase, Stripe and email are fakes.
 *
 *   friend's link → signup (201) → friend linked to referrer
 *   → friend subscribes with $19.99 off → friend's first real payment
 *   → referrer gets $19.99 Stripe credit, once
 */
describe('referral flow, end to end', () => {
  let mongo: MongoMemoryServer;
  let app: INestApplication;
  let users: Model<UserDocument>;
  let referrals: ReferralsService;
  let subscriptions: SubscriptionService;
  let webhooks: StripeWebhookService;

  const config: Record<string, unknown> = {
    JWT_SECRET: 'test-secret',
    REFERRAL_REWARD_CENTS: 1999,
    REFERRAL_MAX_REWARDS_PER_YEAR: 2,
    MARKETING_SITE_URL: 'https://pmuforms.com',
    ARTIST_APP_URL: 'https://artist.pmuforms.com',
  };
  // Firebase id tokens the fake accepts
  const firebaseUsers: Record<string, Record<string, unknown>> = {
    'token-referrer': {
      uid: 'referrer-1',
      email: 'referrer@example.com',
      name: 'Glow Studio',
      email_verified: true,
    },
    'token-friend': {
      uid: 'friend-1',
      email: 'friend@example.com',
      name: 'Brow Bar',
      email_verified: true,
    },
    'token-friend3': {
      uid: 'friend-3',
      email: 'friend3@example.com',
      name: 'Ink Room',
      email_verified: true,
    },
    'token-unverified': {
      uid: 'friend-2',
      email: 'friend2@example.com',
      name: 'Lash Loft',
      email_verified: false,
    },
  };
  const stripe = {
    findOrCreateCustomer: jest.fn(),
    attachPaymentMethodToCustomer: jest.fn(),
    updateDefaultPaymentMethod: jest.fn(),
    ensureReferralCoupon: jest.fn(),
    usablePromotionCode: jest.fn(),
    validateStripeCoupon: jest.fn(),
    createStripeSubscription: jest.fn(),
    getPlans: jest.fn(async () => ({
      monthly: { priceId: 'price_month', amount: 19.99, currency: 'usd' },
      yearly: { priceId: 'price_year', amount: 149.99, currency: 'usd' },
      starter: { priceId: 'price_starter', amount: 9.99, currency: 'usd' },
    })),
    getSubscription: jest.fn(),
    creditCustomerBalance: jest.fn(),
  };

  const signUp = (token: string, attribution?: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post('/api/auth/artist/create')
      .send({ accessToken: token, platform: 'web', attribution });

  /** what Stripe sends when an invoice is paid */
  const invoicePaid = (
    customer: string,
    amountPaid: number,
    id: string,
    subscription = 'sub_friend',
  ) =>
    webhooks.handleInvoiceUpdates(
      'invoice.paid' as never,
      {
        data: {
          object: {
            id,
            customer,
            amount_paid: amountPaid,
            lines: {
              data: [
                {
                  parent: {
                    subscription_item_details: { subscription },
                  },
                },
              ],
            },
          },
        },
      } as never,
    );

  const until = async (check: () => Promise<boolean>) => {
    for (let i = 0; i < 50; i++) {
      if (await check()) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('timed out');
  };

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create({ binary: { version: '7.0.14' } });
    const moduleRef = await Test.createTestingModule({
      imports: [
        EventEmitterModule.forRoot(),
        MongooseModule.forRoot(mongo.getUri(), { dbName: 'referral-flow' }),
        MongooseModule.forFeature([
          { name: 'users', schema: UserSchema },
          { name: 'customers', schema: CustomerSchema },
          { name: 'relationships', schema: RelationshipSchema },
          { name: 'integrations', schema: IntegrationSchema },
          { name: 'team-members', schema: TeamMemberSchema },
        ]),
      ],
      controllers: [AuthController],
      providers: [
        AuthService,
        TeamService,
        ReferralsService,
        OnboardingService,
        SubscriptionService,
        StripeWebhookService,
        JwtService,
        { provide: StripeService, useValue: stripe },
        {
          provide: FirebaseService,
          useValue: {
            verifyIdToken: async (token: string) => {
              if (!firebaseUsers[token]) throw new Error('bad token');
              return firebaseUsers[token];
            },
          },
        },
        {
          provide: UtilsService,
          useValue: {
            generateBusinessUri: async (name: string, id: string) =>
              `${name.toLowerCase().replace(/\W+/g, '-')}-${id}`,
            sendEmail: jest.fn(),
            sendEmailOrThrow: jest.fn(),
          },
        },
        {
          provide: AppConfigService,
          useValue: { get: (key: string) => config[key] },
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    // as in main.ts
    app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
    await app.init();

    users = moduleRef.get(getModelToken('users'));
    await users.syncIndexes();
    // The schema marks these unique but not sparse, so a second artist with
    // no Stripe ids couldn't sign up. Production signups work, so those
    // indexes aren't in effect there; match that here.
    await users.collection.dropIndex('stripeCustomerId_1');
    await users.collection.dropIndex('stripeSubscriptionId_1');
    referrals = moduleRef.get(ReferralsService);
    subscriptions = moduleRef.get(SubscriptionService);
    webhooks = moduleRef.get(StripeWebhookService);
  });

  afterAll(async () => {
    await app?.close();
    await mongo?.stop();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    stripe.findOrCreateCustomer.mockResolvedValue({ id: 'cus_friend' });
    stripe.ensureReferralCoupon.mockResolvedValue('referral-1999-once');
    stripe.createStripeSubscription.mockResolvedValue({
      id: 'sub_friend',
      status: 'active',
    });
    stripe.getSubscription.mockResolvedValue({
      id: 'sub_friend',
      status: 'active',
      items: {
        data: [{ price: { id: 'price_month' }, current_period_end: 1 }],
      },
    });
    stripe.creditCustomerBalance.mockResolvedValue({ id: 'cbtxn_1' });
  });

  it('works from the link to the referrer’s credit', async () => {
    // 1. the referrer signs up and shares their link
    expect((await signUp('token-referrer')).status).toBe(201);
    const referrer = await users.findOne({ userId: 'referrer-1' });
    await users.updateOne(
      { _id: referrer!._id },
      // a paying artist with a Stripe customer, to receive the credit
      {
        $set: {
          stripeCustomerId: 'cus_referrer',
          stripeSubscriptionActive: true,
        },
      },
    );
    const { code, link } = await referrals.summary('referrer-1');
    expect(link).toBe(`https://artist.pmuforms.com/?code=${code}`);

    // 2. the friend signs up from that link: the landing page saved
    // ?ref=CODE in the pmu_attr cookie, and the app sends it as attribution
    const res = await signUp('token-friend', {
      ref: code.toLowerCase(),
      landingPage: '/',
    });
    expect(res.status).toBe(201);
    expect(res.body.userCreated).toBe(true);
    // the reply already says who referred them
    expect(res.body.artist.referredBy).toBe('referrer-1');

    const friend = await users.findOne({ userId: 'friend-1' });
    expect(friend?.referredBy).toBe('referrer-1');
    expect(friend?.acquisition?.ref).toBe(code);
    expect(
      (await referrals.summary('friend-1')).referralDiscountAvailable,
    ).toBe(true);
    expect((await referrals.summary('referrer-1')).invited).toBe(1);

    // 3. the friend subscribes on the web without typing a code:
    // $19.99 off their first payment
    await subscriptions.createStripeSubscription('friend-1', {
      priceId: 'price_month',
      paymentMethodId: 'pm_1',
    } as never);
    expect(stripe.ensureReferralCoupon).toHaveBeenCalledWith(1999);
    expect(stripe.createStripeSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        stripeCustomerId: 'cus_friend',
        couponId: 'referral-1999-once',
      }),
    );
    expect(
      (await users.findOne({ userId: 'friend-1' }))?.referralDiscountUsedAt,
    ).toBeTruthy();
    expect(
      (await referrals.summary('friend-1')).referralDiscountAvailable,
    ).toBe(false);

    // 4. first invoice is $0 (the discount covered it): no reward yet
    await invoicePaid('cus_friend', 0, 'in_1');
    await new Promise((r) => setTimeout(r, 100));
    expect(stripe.creditCustomerBalance).not.toHaveBeenCalled();

    // 5. the friend's first real payment: the referrer is credited, once
    await invoicePaid('cus_friend', 1999, 'in_2');
    await until(async () => stripe.creditCustomerBalance.mock.calls.length > 0);
    await invoicePaid('cus_friend', 1999, 'in_3');
    await new Promise((r) => setTimeout(r, 100));
    expect(stripe.creditCustomerBalance).toHaveBeenCalledTimes(1);
    expect(stripe.creditCustomerBalance).toHaveBeenCalledWith(
      expect.objectContaining({
        stripeCustomerId: 'cus_referrer',
        amountCents: 1999,
      }),
    );
    await until(
      async () =>
        !!(await users.findOne({ userId: 'friend-1' }))?.referralRewardedAt,
    );
    const summary = await referrals.summary('referrer-1');
    expect(summary).toMatchObject({
      invited: 1,
      paid: 1,
      rewardsEarned: 1,
      creditEarnedCents: 1999,
    });
  });

  it('keeps the code until the email is verified, then links the friend', async () => {
    const { code } = await referrals.summary('referrer-1');
    // signup page: Firebase account made, email not verified yet
    const first = await signUp('token-unverified', { ref: code });
    expect(first.status).toBe(401);
    expect(await users.findOne({ userId: 'friend-2' })).toBeNull();

    // they verify and log in on the same browser: the cookie is still there
    firebaseUsers['token-unverified'].email_verified = true;
    const second = await signUp('token-unverified', { ref: code });
    expect(second.status).toBe(201);
    expect((await users.findOne({ userId: 'friend-2' }))?.referredBy).toBe(
      'referrer-1',
    );
  });

  it("ignores a referral code on an existing artist's login", async () => {
    const res = await signUp('token-referrer', { ref: 'SOMEONE-ELSE' });
    expect(res.status).toBe(201);
    expect(res.body.userCreated).toBe(false);
    expect((await users.findOne({ userId: 'referrer-1' }))?.referredBy).toBe(
      undefined,
    );
  });

  describe('a referral code typed on the payment step', () => {
    it('gives $19.99 off and credits the referrer, with no link needed', async () => {
      const { code } = await referrals.summary('referrer-1');
      // signed up in the app or straight on the site: no ?ref= link
      expect((await signUp('token-friend3')).status).toBe(201);
      expect((await users.findOne({ userId: 'friend-3' }))?.referredBy).toBe(
        undefined,
      );

      // Apply on the payment step
      const check = await subscriptions.validateStripeCoupon(
        ` ${code.toLowerCase()} `,
        'friend-3',
      );
      expect(check).toMatchObject({
        isValid: true,
        coupon: {
          name: 'Invited by Glow Studio',
          amount_off: 1999,
          duration: 'once',
        },
      });
      // a referral code is never looked up as a Stripe promotion code
      expect(stripe.validateStripeCoupon).not.toHaveBeenCalled();

      stripe.findOrCreateCustomer.mockResolvedValue({ id: 'cus_friend3' });
      stripe.createStripeSubscription.mockResolvedValue({ id: 'sub_friend3' });
      await subscriptions.createStripeSubscription('friend-3', {
        priceId: 'price_month',
        paymentMethodId: 'pm_3',
        couponCode: code.toLowerCase(),
      } as never);
      expect(stripe.usablePromotionCode).not.toHaveBeenCalled();
      expect(stripe.createStripeSubscription).toHaveBeenCalledWith(
        expect.objectContaining({
          couponId: 'referral-1999-once',
          promotionCodeId: undefined,
        }),
      );
      const friend = await users.findOne({ userId: 'friend-3' });
      expect(friend?.referredBy).toBe('referrer-1');
      expect(friend?.referralDiscountUsedAt).toBeTruthy();

      // their first real payment credits the referrer
      stripe.getSubscription.mockResolvedValue({
        id: 'sub_friend3',
        status: 'active',
        items: { data: [{ price: { id: 'price_month' } }] },
      });
      await invoicePaid('cus_friend3', 1999, 'in_31', 'sub_friend3');
      await until(
        async () => stripe.creditCustomerBalance.mock.calls.length > 0,
      );
      expect(stripe.creditCustomerBalance).toHaveBeenCalledWith(
        expect.objectContaining({
          stripeCustomerId: 'cus_referrer',
          idempotencyKey: 'referral-reward-friend-3',
        }),
      );
    });

    it('refuses your own code and codes after a first subscription', async () => {
      const { code } = await referrals.summary('referrer-1');
      expect(
        await subscriptions.validateStripeCoupon(code, 'referrer-1'),
      ).toMatchObject({
        isValid: false,
        message: "You can't use your own referral code.",
      });
      // friend-1 already subscribed with a referral discount
      await users.updateOne(
        { userId: 'friend-1' },
        { $unset: { referredBy: 1 } },
      );
      expect(
        await subscriptions.validateStripeCoupon(code, 'friend-1'),
      ).toMatchObject({
        isValid: false,
        message: "Referral codes are for an artist's first subscription.",
      });
      await expect(
        subscriptions.createStripeSubscription('referrer-1', {
          priceId: 'price_month',
          couponCode: code,
        } as never),
      ).rejects.toThrow("You can't use your own referral code.");
      expect(stripe.createStripeSubscription).not.toHaveBeenCalled();
    });

    it('still treats other codes as Stripe promotion codes', async () => {
      stripe.validateStripeCoupon.mockResolvedValue({
        isValid: true,
        message: 'Coupon is valid',
        coupon: { id: 'c1', amount_off: 1999, duration: 'once' },
      });
      expect(
        await subscriptions.validateStripeCoupon('PMUFORMS2026', 'friend-2'),
      ).toMatchObject({ isValid: true, coupon: { id: 'c1' } });
      expect(stripe.validateStripeCoupon).toHaveBeenCalledWith('PMUFORMS2026');
    });
  });

  describe('a code from a link or QR code, before signing in', () => {
    it('says what a referral code is worth without saying whose it is', async () => {
      const { code } = await referrals.summary('referrer-1');
      const preview = await subscriptions.previewCode(code.toLowerCase());
      expect(preview).toEqual({
        valid: true,
        code,
        kind: 'referral',
        amountOffCents: 1999,
        percentOff: null,
        duration: 'once',
      });
      expect(JSON.stringify(preview)).not.toContain('Glow');
    });

    it('checks promotion codes with Stripe, limits included', async () => {
      (stripe as Record<string, jest.Mock>).findPromotionCode = jest
        .fn()
        .mockResolvedValueOnce({
          promo: { active: true, max_redemptions: null, times_redeemed: 0 },
          coupon: {
            valid: true,
            amount_off: 1999,
            percent_off: null,
            duration: 'once',
          },
        })
        .mockResolvedValueOnce({
          promo: { active: true, max_redemptions: 1, times_redeemed: 1 },
          coupon: { valid: true, amount_off: 1999, duration: 'once' },
        })
        .mockResolvedValueOnce(null);
      expect(await subscriptions.previewCode('PMUFORMS2026')).toMatchObject({
        valid: true,
        kind: 'promotion',
        amountOffCents: 1999,
        duration: 'once',
      });
      expect(await subscriptions.previewCode('PMUFORMS2026')).toMatchObject({
        valid: false,
        message: 'This code has already been used the maximum number of times',
      });
      expect(await subscriptions.previewCode('NOPE')).toMatchObject({
        valid: false,
        message: 'Code not found',
      });
      expect(await subscriptions.previewCode('no spaces!')).toMatchObject({
        valid: false,
      });
    });
  });
});
