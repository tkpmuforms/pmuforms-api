import { getModelToken, MongooseModule } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model } from 'mongoose';
import { AppConfigService } from 'src/config/config.service';
import {
  IntegrationSchema,
  UserDocument,
  UserSchema,
} from 'src/database/schema';
import { buildGrowthReport } from 'src/scripts/growth-report';
import { StripeService } from 'src/stripe/stripe.service';
import { StripeWebhookService } from 'src/subscription/stripe-webhook/stripe-webhook.service';
import { UtilsService } from 'src/utils/utils.service';
import {
  acquisitionChannel,
  makeReferralCode,
  normalizeReferralCode,
  sanitizeAcquisition,
} from './attribution';
import { renderOnboardingEmail } from './onboarding-emails';
import { OnboardingService } from './onboarding.service';
import { ARTIST_PAID_EVENT, ReferralsService } from './referrals.service';
import { renderWelcomeEmail, WelcomeOffer } from './welcome-email';

jest.setTimeout(120_000);

const HOUR = 60 * 60 * 1000;

describe('signup attribution', () => {
  it('keeps known fields, trims them and always sets a platform', () => {
    const result = sanitizeAcquisition(
      {
        source: '  instagram ',
        medium: 'paid_social',
        campaign: 'x'.repeat(500),
        ref: 'glow-7k2q',
        evil: '<script>',
        firstSeenAt: '2026-11-01T10:00:00.000Z',
      },
      'web',
    );
    expect(result).toEqual({
      source: 'instagram',
      medium: 'paid_social',
      campaign: 'x'.repeat(100),
      ref: 'GLOW-7K2Q',
      firstSeenAt: new Date('2026-11-01T10:00:00.000Z'),
      platform: 'web',
    });
  });

  it('drops bad referral codes, future dates and unknown platforms', () => {
    expect(
      sanitizeAcquisition(
        { ref: 'no spaces!', firstSeenAt: '2999-01-01T00:00:00Z' },
        'windows',
      ),
    ).toEqual({ platform: 'unknown' });
    expect(sanitizeAcquisition(undefined, undefined)).toEqual({
      platform: 'unknown',
    });
    expect(normalizeReferralCode('ab')).toBeUndefined();
  });

  it('labels each signup with one channel', () => {
    expect(acquisitionChannel({ ref: 'GLOW-1234', source: 'ig' })).toBe(
      'referral',
    );
    expect(acquisitionChannel({ source: 'facebook', medium: 'paid' })).toBe(
      'facebook / paid',
    );
    expect(acquisitionChannel({ gclid: 'abc' })).toBe('google ads');
    expect(acquisitionChannel({ referrer: 'https://www.google.com/' })).toBe(
      'google.com',
    );
    expect(acquisitionChannel({ platform: 'web' })).toBe('direct');
    expect(acquisitionChannel(undefined)).toBe('unknown (before tracking)');
  });

  it('makes readable referral codes', () => {
    expect(makeReferralCode('Glow Studio & Brows')).toMatch(
      /^GLOWSTUD-[A-HJ-NP-Z2-9]{4}$/,
    );
    expect(makeReferralCode('New Business')).toMatch(/^PMU-[A-Z2-9]{4}$/);
    expect(makeReferralCode(null)).toMatch(/^PMU-/);
  });
});

describe('onboarding email content', () => {
  const links = {
    app: 'https://artist.pmuforms.com',
    subscribe: 'https://artist.pmuforms.com/profile/payment',
    unsubscribe: 'https://api.example.com/api/growth/unsubscribe?u=a&t=b',
    postalAddress: 'PMU Forms, 1 Main St, Austin, TX',
  };

  it('escapes the business name and shows the checklist and unsubscribe link', () => {
    const { subject, html } = renderOnboardingEmail(
      'day-1',
      {
        businessName: '<b>Glow</b>',
        hasBusinessName: true,
        done: { bookingApp: false, services: true, signature: false },
        offer: {
          kind: 'code',
          code: 'PMUSTUDIO26',
          amountOffCents: 1999,
          percentOff: null,
          duration: 'once',
        },
      },
      links,
    );
    expect(subject).toContain('setup');
    expect(html).toContain('&lt;b&gt;Glow&lt;/b&gt;');
    expect(html).not.toContain('<b>Glow</b>');
    expect(html).toContain('Use code <strong>PMUSTUDIO26</strong>');
    expect(html).toContain('$19.99 off your first payment');
    expect(html).toContain('makes your first month free');
    expect(html).toContain('u=a&amp;t=b');
    expect(html).toContain('1 Main St');
  });
});

describe('welcome email content', () => {
  const links = {
    app: 'https://artist.pmuforms.com',
    subscribe: 'https://artist.pmuforms.com/profile/payment',
    unsubscribe: 'https://api.example.com/api/growth/unsubscribe?u=a&t=b',
    postalAddress: 'PMU Forms, 1 Main St, Austin, TX',
    logo: 'https://pmuforms.com/icon-192.png',
    ios: 'https://apps.apple.com/us/app/pmu-forms/id1497270923',
    android:
      'https://play.google.com/store/apps/details?id=com.pmuforms.mobile',
  };
  const code = (overrides: Partial<WelcomeOffer> = {}): WelcomeOffer => ({
    kind: 'code',
    code: 'PMUSTUDIO26',
    amountOffCents: 1999,
    percentOff: null,
    duration: 'once',
    ...overrides,
  });

  it('sells the app with current prices and no outdated claims', () => {
    const { subject, html } = renderWelcomeEmail(
      { businessName: 'New Business', offer: null },
      links,
    );
    expect(subject).toBe(
      'Welcome to PMU Forms: less paperwork, more time for your art',
    );
    expect(html).toContain('Welcome to PMU Forms!');
    expect(html).not.toContain('New Business');
    for (const text of [
      'Square payment link',
      'Your whole team, one account',
      'Invite up to 5 artists or front-desk staff at no extra cost',
      'aftercare',
      'Healing check-ins',
      'pigment',
      '$19.99',
      '$149.99',
      '$12.50/month, save 37%',
      'Unlock my form link',
      'Connect your booking app, like Square',
      '/integrations',
      'Choose your services, or add your own',
      'Add your signature',
      'u=a&amp;t=b',
      '1 Main St',
    ]) {
      expect(html).toContain(text);
    }
    expect(html).not.toMatch(/money-back|guarantee|HIPAA|complian|\/week/i);
    expect(html).not.toContain('Your offer');
  });

  it('greets the business by name, escaped', () => {
    const { html } = renderWelcomeEmail(
      { businessName: '<b>Glow</b>', offer: null },
      links,
    );
    expect(html).toContain('Welcome to PMU Forms, &lt;b&gt;Glow&lt;/b&gt;!');
    expect(html).not.toContain('<b>Glow</b>');
  });

  it('shows a saved code as a free first month', () => {
    const { subject, html } = renderWelcomeEmail(
      { businessName: null, offer: code() },
      links,
    );
    expect(subject).toBe('Welcome to PMU Forms: your first month is free');
    expect(html).toContain('Your first month is free');
    expect(html).toContain('<strong>PMUSTUDIO26</strong>');
    expect(html).toContain('$19.99 off your first payment');
    expect(html).toContain('Claim my free month');
  });

  it('describes smaller and longer discounts without promising a free month', () => {
    const percent = renderWelcomeEmail(
      { offer: code({ amountOffCents: null, percentOff: 20 }) },
      links,
    );
    expect(percent.subject).not.toContain('free');
    expect(percent.html).toContain('You get 20% off your first payment');
    expect(percent.html).toContain('Unlock my form link');

    const repeating = renderWelcomeEmail(
      {
        offer: code({
          amountOffCents: 500,
          duration: 'repeating',
          durationInMonths: 3,
        }),
      },
      links,
    );
    expect(repeating.html).toContain('$5 off each of your first 3 months');
  });

  it('tells referred artists the discount is automatic', () => {
    const { html } = renderWelcomeEmail(
      { offer: { ...code(), kind: 'referral', code: undefined } },
      links,
    );
    expect(html).toContain('A fellow artist invited you');
    expect(html).toContain('applied automatically');
  });
});

describe('referrals and onboarding (against MongoDB)', () => {
  let mongo: MongoMemoryServer;
  let moduleRef: TestingModule;
  let users: Model<UserDocument>;
  let referrals: ReferralsService;
  let onboarding: OnboardingService;
  let stripe: Record<string, jest.Mock>;
  let utils: { sendEmailOrThrow: jest.Mock };
  const config: Record<string, unknown> = {
    REFERRAL_REWARD_CENTS: 1999,
    REFERRAL_MAX_REWARDS_PER_YEAR: 2,
    MARKETING_SITE_URL: 'https://pmuforms.com',
    ARTIST_APP_URL: 'https://artist.pmuforms.com',
    API_URL: 'https://admin.pmuforms.com',
    JWT_SECRET: 'test-secret',
    CONTACT_US_EMAIL: 'contact@example.com',
    COMPANY_POSTAL_ADDRESS: undefined,
  };
  let n = 0;

  const artist = (overrides: Record<string, unknown> = {}) => {
    n += 1;
    return users.create({
      userId: `artist-${n}`,
      email: `artist${n}@example.com`,
      businessName: `Studio ${n}`,
      businessUri: `studio-${n}`,
      stripeCustomerId: `cus_${n}`,
      // the users schema has non-sparse unique indexes on these
      stripeSubscriptionId: `sub_${n}`,
      ...overrides,
    });
  };

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create({ binary: { version: '7.0.14' } });
    stripe = {
      creditCustomerBalance: jest.fn(),
      findOrCreateCustomer: jest.fn(),
      findPromotionCode: jest.fn(),
    };
    utils = { sendEmailOrThrow: jest.fn() };
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongo.getUri(), { dbName: 'growth-test' }),
        MongooseModule.forFeature([
          { name: 'users', schema: UserSchema },
          { name: 'integrations', schema: IntegrationSchema },
        ]),
      ],
      providers: [
        ReferralsService,
        OnboardingService,
        { provide: StripeService, useValue: stripe },
        { provide: UtilsService, useValue: utils },
        {
          provide: AppConfigService,
          useValue: { get: (key: string) => config[key] },
        },
      ],
    }).compile();
    users = moduleRef.get(getModelToken('users'));
    await users.syncIndexes();
    referrals = moduleRef.get(ReferralsService);
    onboarding = moduleRef.get(OnboardingService);
  });

  afterAll(async () => {
    await moduleRef?.close();
    await mongo?.stop();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    stripe.creditCustomerBalance.mockResolvedValue({ id: 'cbtxn_1' });
  });

  describe('referrals', () => {
    it('gives each artist one stable code and link', async () => {
      const a = await artist({ businessName: 'Glow Studio' });
      const code = await referrals.getOrCreateCode(a.userId);
      expect(code).toMatch(/^GLOWSTUD-/);
      expect(await referrals.getOrCreateCode(a.userId)).toBe(code);
      const summary = await referrals.summary(a.userId);
      expect(summary).toMatchObject({
        code,
        link: `https://artist.pmuforms.com/?code=${code}`,
        invited: 0,
        paid: 0,
        rewardCents: 1999,
      });
    });

    it('links a new artist to the referrer, but never to themselves', async () => {
      const referrer = await artist();
      const code = await referrals.getOrCreateCode(referrer.userId);
      const friend = await artist();
      await referrals.attachReferrer(friend, code.toLowerCase());
      expect((await users.findById(friend._id))?.referredBy).toBe(
        referrer.userId,
      );

      await referrals.attachReferrer(referrer, code);
      expect((await users.findById(referrer._id))?.referredBy).toBeUndefined();

      const stranger = await artist();
      await referrals.attachReferrer(stranger, 'NOPE-0000');
      expect((await users.findById(stranger._id))?.referredBy).toBeUndefined();
    });

    it('credits the referrer once, even when two payments arrive together', async () => {
      const referrer = await artist();
      const friend = await artist({
        referredBy: referrer.userId,
        businessName: 'Brow Bar',
      });

      await Promise.all([
        referrals.rewardReferrer(friend.userId),
        referrals.rewardReferrer(friend.userId),
      ]);
      await referrals.rewardReferrer(friend.userId);

      expect(stripe.creditCustomerBalance).toHaveBeenCalledTimes(1);
      expect(stripe.creditCustomerBalance).toHaveBeenCalledWith({
        stripeCustomerId: referrer.stripeCustomerId,
        amountCents: 1999,
        description: 'PMU Forms referral reward (Brow Bar)',
        idempotencyKey: `referral-reward-${friend.userId}`,
      });
      const after = await users.findById(friend._id);
      expect(after?.referralRewardedAt).toBeInstanceOf(Date);
      expect(after?.referralRewardCents).toBe(1999);
      expect(await referrals.summary(referrer.userId)).toMatchObject({
        invited: 1,
        paid: 1,
        rewardsEarned: 1,
        creditEarnedCents: 1999,
      });
    });

    it('does nothing for artists nobody referred', async () => {
      const solo = await artist();
      expect(await referrals.rewardReferrer(solo.userId)).toBeNull();
      expect(stripe.creditCustomerBalance).not.toHaveBeenCalled();
    });

    it('stops at the yearly limit', async () => {
      const referrer = await artist();
      for (let i = 0; i < 3; i++) {
        const friend = await artist({ referredBy: referrer.userId });
        await referrals.rewardReferrer(friend.userId);
      }
      expect(stripe.creditCustomerBalance).toHaveBeenCalledTimes(2);
      const skipped = await users.findOne({
        referredBy: referrer.userId,
        referralRewardSkipped: { $exists: true },
      });
      expect(skipped?.referralRewardSkipped).toContain('yearly limit');
    });

    it('lets a later payment retry when Stripe fails', async () => {
      const referrer = await artist();
      const friend = await artist({ referredBy: referrer.userId });
      stripe.creditCustomerBalance.mockRejectedValueOnce(
        new Error('stripe down'),
      );

      await referrals.onArtistPaid({
        userId: friend.userId,
        channel: 'stripe',
      });
      expect(
        (await users.findById(friend._id))?.referralQualifiedAt,
      ).toBeUndefined();

      await referrals.onArtistPaid({
        userId: friend.userId,
        channel: 'stripe',
      });
      expect(stripe.creditCustomerBalance).toHaveBeenCalledTimes(2);
      expect(
        (await users.findById(friend._id))?.referralRewardedAt,
      ).toBeInstanceOf(Date);
    });

    it('creates a Stripe customer for referrers who pay through the App Store', async () => {
      const referrer = await artist({
        stripeCustomerId: undefined,
        appStorePurchaseActive: true,
      });
      const friend = await artist({ referredBy: referrer.userId });
      stripe.findOrCreateCustomer.mockResolvedValue({ id: 'cus_new' });

      await referrals.rewardReferrer(friend.userId);

      expect(stripe.creditCustomerBalance).toHaveBeenCalledWith(
        expect.objectContaining({ stripeCustomerId: 'cus_new' }),
      );
      expect((await users.findById(referrer._id))?.stripeCustomerId).toBe(
        'cus_new',
      );
    });
  });

  describe('onboarding emails', () => {
    const now = new Date('2026-11-22T12:00:00.000Z');
    const signedUp = (hoursAgo: number) =>
      new Date(now.getTime() - hoursAgo * HOUR);

    it('sends day 1 once, a day after signup', async () => {
      const a = await artist({
        onboardingEmailsStartedAt: signedUp(25),
        businessName: 'New Business',
      });
      const b = await artist({ onboardingEmailsStartedAt: signedUp(5) });

      const sent = await onboarding.runDue(now);
      expect(sent).toContainEqual({ userId: a.userId, step: 'day-1' });
      expect(sent.find((s) => s.userId === b.userId)).toBeUndefined();

      const call = utils.sendEmailOrThrow.mock.calls.find(
        ([o]) => o.to === a.email,
      )?.[0];
      expect(call.subject).toBe('Your PMU Forms setup: 3 quick steps');
      expect(call.replyTo).toBe('contact@example.com');
      // sent from contact@, not admin@
      expect(call.account).toBe('contact');
      expect(call.headers['List-Unsubscribe']).toContain(
        '/api/growth/unsubscribe?u=',
      );
      expect(call.message).toContain('Hi there,');

      utils.sendEmailOrThrow.mockClear();
      await onboarding.runDue(now);
      expect(
        utils.sendEmailOrThrow.mock.calls.find(([o]) => o.to === a.email),
      ).toBeUndefined();
    });

    it('ticks off the booking app once Square is connected', async () => {
      const a = await artist({
        onboardingEmailsStartedAt: signedUp(26),
        services: [{ id: 1, service: 'Microblading' }],
      });
      await moduleRef.get(getModelToken('integrations')).create({
        id: `int-${a.userId}`,
        artistId: a.userId,
        provider: 'square',
        status: 'connected',
      });
      await onboarding.runDue(now);
      const html: string = utils.sendEmailOrThrow.mock.calls.find(
        ([o]) => o.to === a.email,
      )?.[0].message;
      const done = (title: string) =>
        new RegExp(`line-through;">${title}</span>`).test(html);
      expect(done('Connect your booking app, like Square')).toBe(true);
      expect(done('Choose your services, or add your own')).toBe(true);
      expect(done('Add your signature')).toBe(false);
      expect(html).toContain('https://artist.pmuforms.com/profile/edit');
    });

    it('skips subscribers, unsubscribed artists and accounts from before', async () => {
      const paying = await artist({
        onboardingEmailsStartedAt: signedUp(73),
        stripeSubscriptionActive: true,
      });
      const optedOut = await artist({
        onboardingEmailsStartedAt: signedUp(73),
        marketingEmailsOptOut: true,
      });
      const old = await artist();

      await onboarding.runDue(now);
      const to = utils.sendEmailOrThrow.mock.calls.map(([o]) => o.to);
      expect(to).not.toContain(paying.email);
      expect(to).not.toContain(optedOut.email);
      expect(to).not.toContain(old.email);
    });

    it('sends the latest due step and skips ones that are too late', async () => {
      const a = await artist({ onboardingEmailsStartedAt: signedUp(170) });
      expect(onboarding.dueStep(a, now)).toBe('day-7');
      const late = await artist({ onboardingEmailsStartedAt: signedUp(150) });
      expect(onboarding.dueStep(late, now)).toBeNull();
    });

    it('mentions the referral discount to referred artists', async () => {
      const referrer = await artist();
      const friend = await artist({
        onboardingEmailsStartedAt: signedUp(80),
        referredBy: referrer.userId,
      });
      await onboarding.runDue(now);
      const call = utils.sendEmailOrThrow.mock.calls.find(
        ([o]) => o.to === friend.email,
      )?.[0];
      expect(call.subject).toBe('What happens after your client signs');
      expect(call.message).toContain(
        'Invite up to 5 people to your account at no extra cost.',
      );
      expect(call.message).toContain('$19.99 off your first payment');
    });

    it('tries again later when the email fails', async () => {
      const a = await artist({ onboardingEmailsStartedAt: signedUp(30) });
      utils.sendEmailOrThrow.mockImplementation(async (o) => {
        if (o.to === a.email) throw new Error('smtp down');
      });
      await onboarding.runDue(now);
      expect(
        (await users.findById(a._id))?.onboardingEmailsSent ?? [],
      ).not.toContain('day-1');

      utils.sendEmailOrThrow.mockResolvedValue(undefined);
      const sent = await onboarding.runDue(now);
      expect(sent).toContainEqual({ userId: a.userId, step: 'day-1' });
    });

    it('sends the welcome email with the offer the artist signed up with', async () => {
      const referrer = await artist();
      const friend = await artist({ referredBy: referrer.userId });
      const coded = await artist({
        acquisition: { platform: 'web', ref: 'PMUSTUDIO26' },
      });
      const plain = await artist({
        acquisition: { platform: 'web', ref: 'UNKNOWN1' },
      });
      stripe.findPromotionCode.mockImplementation(async (c: string) =>
        c === 'PMUSTUDIO26'
          ? {
              promo: {
                code: 'PMUSTUDIO26',
                active: true,
                expires_at: null,
                max_redemptions: 100,
                times_redeemed: 0,
              },
              coupon: { valid: true, amount_off: 1999, duration: 'once' },
            }
          : null,
      );

      for (const a of [friend, coded, plain]) {
        expect(await onboarding.sendWelcome(a.userId)).toBe(true);
      }
      const mail = (to: string) =>
        utils.sendEmailOrThrow.mock.calls.find(([o]) => o.to === to)?.[0];

      expect(mail(friend.email).message).toContain(
        'A fellow artist invited you',
      );
      expect(mail(coded.email).subject).toContain('first month is free');
      expect(mail(coded.email).message).toContain('PMUSTUDIO26');
      expect(mail(plain.email).message).not.toContain('Your offer');
      expect(mail(plain.email).headers['List-Unsubscribe']).toContain(
        '/api/growth/unsubscribe?u=',
      );
      expect(mail(plain.email).replyTo).toBe('contact@example.com');
    });

    it('offers the signup code to everyone else, after their own code', async () => {
      config.SIGNUP_PROMO_CODE = 'PMUSTUDIO26';
      try {
        const promo = (code: string, amountOff: number) => ({
          promo: {
            code,
            active: true,
            expires_at: null,
            max_redemptions: null,
            times_redeemed: 0,
          },
          coupon: { valid: true, amount_off: amountOff, duration: 'once' },
        });
        stripe.findPromotionCode.mockImplementation(async (c: string) =>
          c === 'PMUSTUDIO26'
            ? promo('PMUSTUDIO26', 1999)
            : c === 'AZPMUACADEMY'
              ? promo('AZPMUACADEMY', 1999)
              : null,
        );
        const plain = await artist();
        const academy = await artist({
          acquisition: { platform: 'web', ref: 'AZPMUACADEMY' },
        });
        const badCode = await artist({
          acquisition: { platform: 'web', ref: 'NOPE123' },
        });
        expect((await onboarding.offerFor(plain))?.code).toBe('PMUSTUDIO26');
        expect((await onboarding.offerFor(academy))?.code).toBe('AZPMUACADEMY');
        expect((await onboarding.offerFor(badCode))?.code).toBe('PMUSTUDIO26');

        // used up: no offer rather than a code that won't work
        stripe.findPromotionCode.mockResolvedValue({
          ...promo('PMUSTUDIO26', 1999),
          promo: {
            ...promo('PMUSTUDIO26', 1999).promo,
            max_redemptions: 1,
            times_redeemed: 1,
          },
        });
        expect(await onboarding.offerFor(plain)).toBeNull();
      } finally {
        delete config.SIGNUP_PROMO_CODE;
      }
    });

    it('uses the holiday code first, then the everyday one once it stops working', async () => {
      config.SIGNUP_PROMO_CODE = 'PMUSTUDIO2027, PMUSTUDIO26';
      try {
        const working = new Set(['PMUSTUDIO2027', 'PMUSTUDIO26']);
        stripe.findPromotionCode.mockImplementation(async (c: string) =>
          working.has(c)
            ? {
                promo: {
                  code: c,
                  active: true,
                  expires_at: null,
                  max_redemptions: null,
                  times_redeemed: 0,
                },
                coupon: { valid: true, amount_off: 1999, duration: 'once' },
              }
            : null,
        );
        const a = await artist();
        expect((await onboarding.offerFor(a))?.code).toBe('PMUSTUDIO2027');
        working.delete('PMUSTUDIO2027');
        expect((await onboarding.offerFor(a))?.code).toBe('PMUSTUDIO26');
        working.delete('PMUSTUDIO26');
        expect(await onboarding.offerFor(a)).toBeNull();
      } finally {
        delete config.SIGNUP_PROMO_CODE;
      }
    });

    it('offers nothing on the payment step once the artist has subscribed', async () => {
      config.SIGNUP_PROMO_CODE = 'PMUSTUDIO2027';
      try {
        stripe.findPromotionCode.mockResolvedValue({
          promo: {
            code: 'PMUSTUDIO2027',
            active: true,
            expires_at: null,
            max_redemptions: null,
            times_redeemed: 0,
          },
          coupon: { valid: true, amount_off: 1999, duration: 'once' },
        });
        const free = await artist();
        const paying = await artist({ stripeSubscriptionActive: true });
        expect((await onboarding.offerForArtist(free.userId)).offer).toEqual(
          expect.objectContaining({ kind: 'code', code: 'PMUSTUDIO2027' }),
        );
        expect(
          (await onboarding.offerForArtist(paying.userId)).offer,
        ).toBeNull();
        expect((await onboarding.offerForArtist('nobody')).offer).toBeNull();
      } finally {
        delete config.SIGNUP_PROMO_CODE;
      }
    });

    it('puts the signup code in the day 1 email too', async () => {
      config.SIGNUP_PROMO_CODE = 'PMUSTUDIO26';
      try {
        stripe.findPromotionCode.mockResolvedValue({
          promo: {
            code: 'PMUSTUDIO26',
            active: true,
            expires_at: null,
            max_redemptions: null,
            times_redeemed: 0,
          },
          coupon: { valid: true, amount_off: 1999, duration: 'once' },
        });
        const a = await artist({
          onboardingEmailsStartedAt: new Date(Date.now() - 25 * HOUR),
        });
        await onboarding.runDue(new Date());
        const call = utils.sendEmailOrThrow.mock.calls.find(
          ([o]) => o.to === a.email,
        )?.[0];
        expect(call.subject).toBe('Your PMU Forms setup: 3 quick steps');
        expect(call.message).toContain('Use code <strong>PMUSTUDIO26</strong>');
      } finally {
        delete config.SIGNUP_PROMO_CODE;
      }
    });

    it('still welcomes the artist when the code lookup fails', async () => {
      const a = await artist({
        acquisition: { platform: 'web', ref: 'PMUSTUDIO26' },
      });
      stripe.findPromotionCode.mockRejectedValue(new Error('stripe down'));
      expect(await onboarding.sendWelcome(a.userId)).toBe(true);
      const call = utils.sendEmailOrThrow.mock.calls.find(
        ([o]) => o.to === a.email,
      )?.[0];
      expect(call.message).not.toContain('Your offer');
    });

    it('unsubscribes only with a valid link', async () => {
      const a = await artist();
      const url = new URL(onboarding.unsubscribeUrl(a.userId));
      expect(await onboarding.unsubscribe(a.userId, 'wrong-token')).toBe(false);
      expect(
        await onboarding.unsubscribe('artist-other', url.searchParams.get('t')),
      ).toBe(false);
      expect(
        await onboarding.unsubscribe(
          url.searchParams.get('u'),
          url.searchParams.get('t'),
        ),
      ).toBe(true);
      expect((await users.findById(a._id))?.marketingEmailsOptOut).toBe(true);
    });
  });
});

describe('Stripe payments trigger referral rewards', () => {
  const setup = (amountPaid: number, eventType = 'invoice.paid') => {
    const events = { emit: jest.fn() };
    const userModel = {
      findOne: jest.fn().mockResolvedValue({ _id: 'x', userId: 'artist-9' }),
      findByIdAndUpdate: jest.fn(),
    };
    const stripeService = {
      getSubscription: jest.fn().mockResolvedValue({
        id: 'sub_1',
        status: 'active',
        items: { data: [{ price: { id: 'price_1' }, current_period_end: 1 }] },
      }),
    };
    const service = new StripeWebhookService(
      userModel as never,
      stripeService as never,
      events as never,
    );
    const event = {
      data: {
        object: {
          id: 'in_1',
          customer: 'cus_1',
          amount_paid: amountPaid,
          lines: {
            data: [
              {
                parent: {
                  subscription_item_details: { subscription: 'sub_1' },
                },
              },
            ],
          },
        },
      },
    };
    return {
      run: () =>
        service.handleInvoiceUpdates(eventType as never, event as never),
      events,
    };
  };

  it('emits on a real payment', async () => {
    const { run, events } = setup(1999);
    await run();
    expect(events.emit).toHaveBeenCalledWith(ARTIST_PAID_EVENT, {
      userId: 'artist-9',
      channel: 'stripe',
    });
  });

  it('ignores $0 invoices and failed payments', async () => {
    const free = setup(0);
    await free.run();
    expect(free.events.emit).not.toHaveBeenCalled();
    const failed = setup(1999, 'invoice.payment_failed');
    await failed.run();
    expect(failed.events.emit).not.toHaveBeenCalled();
  });
});

describe('growth report', () => {
  it('counts signups and paying artists per source', () => {
    const report = buildGrowthReport(
      [
        {
          acquisition: { ref: 'A-1234', platform: 'web' },
          stripeSubscriptionActive: true,
          referredBy: 'x',
          referralRewardedAt: new Date(),
        },
        {
          acquisition: { source: 'instagram', medium: 'paid', platform: 'web' },
        },
        {
          acquisition: { source: 'instagram', medium: 'paid', platform: 'web' },
          appStorePurchaseActive: true,
          onboardingEmailsSent: ['day-1'],
        },
        { acquisition: undefined },
      ] as never,
      30,
    );
    expect(report).toMatch(/instagram \/ paid\s+2\s+1\s+50%/);
    expect(report).toMatch(/referral\s+1\s+1\s+100%/);
    expect(report).toMatch(/TOTAL\s+4\s+2\s+50%/);
    expect(report).toContain("1 signed up with a friend's link, 1 have paid");
    expect(report).toContain('day 1: 1');
  });
});
