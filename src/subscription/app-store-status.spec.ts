import { SubscriptionPlan } from 'src/enums';
import { appStoreStatusFrom, isOurRevenueCatApp } from './app-store-status';
import { Subscriber } from './subscription.types';

const NOW = new Date('2026-12-18T12:00:00Z');
const FUTURE = '2027-01-18T12:00:00Z';
const PAST = '2026-12-01T12:00:00Z';

const subscriber = (
  entitlements: Record<string, { product: string; expires: string | null }>,
  sandboxProducts: string[] = [],
) =>
  ({
    entitlements: Object.fromEntries(
      Object.entries(entitlements).map(([name, e]) => [
        name,
        { product_identifier: e.product, expires_date: e.expires },
      ]),
    ),
    subscriptions: Object.fromEntries(
      Object.values(entitlements).map((e) => [
        e.product,
        { is_sandbox: sandboxProducts.includes(e.product) },
      ]),
    ),
  }) as unknown as Subscriber;

const status = (s: Subscriber, sandboxAllowed = false) =>
  appStoreStatusFrom(s, { sandboxAllowed, now: NOW });

describe('App Store status from RevenueCat', () => {
  it('is inactive with no entitlements', () => {
    expect(
      status({ entitlements: {}, subscriptions: {} } as Subscriber),
    ).toEqual({
      active: false,
      productId: null,
      currentSubscriptionPlan: SubscriptionPlan.NONE,
    });
    expect(status({} as Subscriber).active).toBe(false);
  });

  it('reads the new app’s products', () => {
    expect(
      status(
        subscriber({
          pro: { product: 'com.pmuforms.mobile.yearly', expires: FUTURE },
        }),
      ),
    ).toEqual({
      active: true,
      productId: 'com.pmuforms.mobile.yearly',
      currentSubscriptionPlan: SubscriptionPlan.YEARLY_FULL_ACCESS,
    });
    expect(
      status(
        subscriber({
          pro: {
            product: 'com.pmuforms.mobile.starter_monthly',
            expires: FUTURE,
          },
        }),
      ),
    ).toEqual({
      active: true,
      productId: 'com.pmuforms.mobile.starter_monthly',
      currentSubscriptionPlan: SubscriptionPlan.MONTHLY_FULL_ACCESS,
    });
  });

  it('still reads the old app’s products', () => {
    expect(
      status(
        subscriber({
          pro: { product: 'monthly_full_access', expires: FUTURE },
        }),
      ),
    ).toMatchObject({ active: true, productId: 'monthly_full_access' });
  });

  it('counts an entitlement whatever it is called', () => {
    expect(
      status(
        subscriber({
          starter: {
            product: 'com.pmuforms.mobile.starter_monthly',
            expires: FUTURE,
          },
        }),
      ).active,
    ).toBe(true);
  });

  it('counts a paid product that has no entitlement attached', () => {
    const s = {
      entitlements: {},
      subscriptions: {
        'com.pmuforms.mobile.starter_monthly': {
          expires_date: FUTURE,
          is_sandbox: false,
          refunded_at: null,
        },
      },
    } as unknown as Subscriber;
    expect(status(s)).toMatchObject({
      active: true,
      productId: 'com.pmuforms.mobile.starter_monthly',
    });
  });

  it('does not count a refunded or expired subscription', () => {
    const s = (over: object) =>
      ({
        entitlements: {},
        subscriptions: {
          'com.pmuforms.mobile.monthly': {
            expires_date: FUTURE,
            is_sandbox: false,
            refunded_at: null,
            ...over,
          },
        },
      }) as unknown as Subscriber;
    expect(status(s({})).active).toBe(true);
    expect(status(s({ refunded_at: PAST })).active).toBe(false);
    expect(status(s({ expires_date: PAST })).active).toBe(false);
    expect(status(s({ is_sandbox: true })).active).toBe(false);
  });

  it('is inactive once expired', () => {
    expect(
      status(
        subscriber({
          pro: { product: 'com.pmuforms.mobile.monthly', expires: PAST },
        }),
      ),
    ).toMatchObject({ active: false, productId: null });
  });

  it('prefers Pro when Starter and Pro are both live', () => {
    expect(
      status(
        subscriber({
          starter: {
            product: 'com.pmuforms.mobile.starter_monthly',
            expires: FUTURE,
          },
          pro: { product: 'com.pmuforms.mobile.monthly', expires: FUTURE },
        }),
      ).productId,
    ).toBe('com.pmuforms.mobile.monthly');
  });

  it('ignores sandbox purchases unless they are allowed', () => {
    const s = subscriber(
      { pro: { product: 'com.pmuforms.mobile.monthly', expires: FUTURE } },
      ['com.pmuforms.mobile.monthly'],
    );
    expect(status(s, false).active).toBe(false);
    expect(status(s, true).active).toBe(true);
  });

  it('accepts webhooks from every configured app', () => {
    expect(isOurRevenueCatApp('appOld', 'appOld')).toBe(true);
    expect(isOurRevenueCatApp('appNew', 'appOld, appNew')).toBe(true);
    expect(isOurRevenueCatApp('appOther', 'appOld,appNew')).toBe(false);
    expect(isOurRevenueCatApp('appOld', undefined)).toBe(false);
  });
});
