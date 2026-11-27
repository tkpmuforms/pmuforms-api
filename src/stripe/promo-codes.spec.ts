import type Stripe from 'stripe';
import { pickPlans, promotionCodeProblem } from './promo-codes';
import { StripeService } from './stripe.service';

const now = new Date('2026-11-23T12:00:00.000Z');
const promo = (over: Partial<Stripe.PromotionCode> = {}) =>
  ({
    id: 'promo_1',
    active: true,
    expires_at: null,
    max_redemptions: null,
    times_redeemed: 0,
    promotion: { coupon: 'coupon_1' },
    ...over,
  }) as unknown as Stripe.PromotionCode;

describe('promotion code checks', () => {
  it('accepts a live code', () => {
    expect(promotionCodeProblem(promo(), { valid: true }, now)).toBeNull();
  });

  it('explains why a code can’t be used', () => {
    expect(promotionCodeProblem(promo(), { valid: false }, now)).toBe(
      'This code is no longer valid',
    );
    expect(
      promotionCodeProblem(
        promo({ expires_at: now.getTime() / 1000 - 60 }),
        { valid: true },
        now,
      ),
    ).toBe('This code has expired');
    expect(
      promotionCodeProblem(
        promo({ max_redemptions: 20, times_redeemed: 20 }),
        { valid: true },
        now,
      ),
    ).toBe('This code has already been used the maximum number of times');
  });
});

const price = (over: Record<string, unknown>) =>
  ({
    id: 'price',
    active: true,
    type: 'recurring',
    currency: 'usd',
    unit_amount: 1999,
    created: 1,
    recurring: { interval: 'month', interval_count: 1 },
    ...over,
  }) as unknown as Stripe.Price;

describe('picking the plans', () => {
  const prices = [
    price({ id: 'old_month', unit_amount: 1499, created: 1 }),
    price({ id: 'month', created: 5 }),
    price({
      id: 'year',
      unit_amount: 14999,
      recurring: { interval: 'year', interval_count: 1 },
    }),
    price({
      id: 'quarter',
      recurring: { interval: 'month', interval_count: 3 },
      created: 9,
    }),
    price({ id: 'eur_month', currency: 'eur', created: 9 }),
  ];

  it('uses the newest USD monthly and yearly prices', () => {
    expect(pickPlans(prices)).toEqual({
      monthly: { priceId: 'month', amount: 19.99, currency: 'usd' },
      yearly: { priceId: 'year', amount: 149.99, currency: 'usd' },
      starter: null,
    });
  });

  it('offers Starter only when configured, and never as Pro monthly', () => {
    const withStarter = [
      ...prices,
      price({ id: 'starter', unit_amount: 999, created: 99 }),
    ];
    // newest monthly price, but it's Starter: Pro monthly stays the same
    expect(pickPlans(withStarter, { starter: 'starter' })).toMatchObject({
      monthly: { priceId: 'month' },
      starter: { priceId: 'starter', amount: 9.99 },
    });
    expect(pickPlans(withStarter, {}).starter).toBeNull();
  });

  it('uses the configured prices when set', () => {
    expect(pickPlans(prices, { monthly: 'old_month' }).monthly).toEqual({
      priceId: 'old_month',
      amount: 14.99,
      currency: 'usd',
    });
    expect(pickPlans(prices, { yearly: 'missing' }).yearly).toBeNull();
  });
});

describe('subscribing with a code', () => {
  const setup = (found: Partial<Stripe.PromotionCode> | null) => {
    const stripe = {
      promotionCodes: {
        list: jest
          .fn()
          .mockResolvedValue({ data: found ? [promo(found)] : [] }),
      },
      coupons: {
        retrieve: jest.fn().mockResolvedValue({
          id: 'coupon_1',
          valid: true,
          amount_off: 1999,
          duration: 'once',
        }),
      },
      subscriptions: { create: jest.fn().mockResolvedValue({ id: 'sub_1' }) },
    };
    const service = new StripeService(stripe as never, {} as never);
    return { service, stripe };
  };

  it('gives Stripe the promotion code, so its limits are enforced', async () => {
    const { service, stripe } = setup({});
    const { promotionCodeId, coupon } =
      await service.usablePromotionCode(' academy20 ');
    expect(stripe.promotionCodes.list).toHaveBeenCalledWith({
      code: 'academy20',
      active: true,
      limit: 1,
    });
    expect(coupon.amount_off).toBe(1999);

    await service.createStripeSubscription({
      stripeCustomerId: 'cus_1',
      items: [{ price: 'month' }],
      promotionCodeId,
      couponId: 'ignored-when-a-code-is-used',
      expand: [],
    });
    expect(stripe.subscriptions.create).toHaveBeenCalledWith(
      expect.objectContaining({ discounts: [{ promotion_code: 'promo_1' }] }),
    );
  });

  it('refuses a used-up or unknown code before subscribing', async () => {
    await expect(
      setup({
        max_redemptions: 1,
        times_redeemed: 1,
      }).service.usablePromotionCode('FULL'),
    ).rejects.toThrow('used the maximum number of times');
    await expect(
      setup(null).service.usablePromotionCode('NOPE'),
    ).rejects.toThrow('Coupon code NOPE not found');
  });

  it('turns a Stripe refusal into a clear error', async () => {
    const { service, stripe } = setup({});
    stripe.subscriptions.create.mockRejectedValue(
      new Error('This promotion code is only for first-time customers'),
    );
    await expect(
      service.createStripeSubscription({
        stripeCustomerId: 'cus_1',
        items: [{ price: 'month' }],
        promotionCodeId: 'promo_1',
        expand: [],
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: 'This promotion code is only for first-time customers',
    });
  });
});
