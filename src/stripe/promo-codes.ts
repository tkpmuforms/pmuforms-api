import type Stripe from 'stripe';

/**
 * Why a promotion code can't be used right now, in words for the artist, or
 * null when it can. Stripe checks these again (and "first-time customers
 * only") when the subscription is created with the code.
 */
export function promotionCodeProblem(
  promo: Pick<
    Stripe.PromotionCode,
    'active' | 'expires_at' | 'max_redemptions' | 'times_redeemed'
  >,
  coupon: Pick<Stripe.Coupon, 'valid'>,
  now = new Date(),
): string | null {
  if (!promo.active || !coupon.valid) {
    return 'This code is no longer valid';
  }
  if (promo.expires_at && promo.expires_at * 1000 <= now.getTime()) {
    return 'This code has expired';
  }
  if (
    promo.max_redemptions != null &&
    promo.times_redeemed >= promo.max_redemptions
  ) {
    return 'This code has already been used the maximum number of times';
  }
  return null;
}

export interface SubscriptionPlan {
  priceId: string;
  /** in dollars, e.g. 19.99 */
  amount: number;
  currency: string;
}

export interface SubscriptionPlans {
  /** Pro, monthly */
  monthly: SubscriptionPlan | null;
  /** Pro, yearly */
  yearly: SubscriptionPlan | null;
  /** Starter, monthly: 10 clients and 5 appointments a month */
  starter: SubscriptionPlan | null;
}

const toPlan = (price: Stripe.Price): SubscriptionPlan => ({
  priceId: price.id,
  amount: (price.unit_amount ?? 0) / 100,
  currency: price.currency,
});

/**
 * The Pro monthly and yearly plans: the configured price ids when set,
 * otherwise the newest active USD price billed every month / every year.
 * Starter only when its price id is configured, and never mistaken for Pro.
 */
export function pickPlans(
  prices: Stripe.Price[],
  configured: { monthly?: string; yearly?: string; starter?: string } = {},
): SubscriptionPlans {
  const usable = prices.filter(
    (p) =>
      p.active &&
      p.type === 'recurring' &&
      p.unit_amount != null &&
      p.recurring?.interval_count === 1,
  );
  const proPrices = usable.filter((p) => p.id !== configured.starter);
  const pick = (interval: 'month' | 'year', id?: string) => {
    if (id) {
      const price = usable.find((p) => p.id === id);
      return price ? toPlan(price) : null;
    }
    const newest = proPrices
      .filter((p) => p.recurring?.interval === interval && p.currency === 'usd')
      .sort((a, b) => b.created - a.created)[0];
    return newest ? toPlan(newest) : null;
  };
  const starter = configured.starter
    ? usable.find((p) => p.id === configured.starter)
    : undefined;
  return {
    monthly: pick('month', configured.monthly),
    yearly: pick('year', configured.yearly),
    starter: starter ? toPlan(starter) : null,
  };
}
