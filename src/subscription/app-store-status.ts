import { SubscriptionPlan } from 'src/enums';
import { isAppStoreStarterProduct } from 'src/plans/plan-limits';
import { Subscriber } from './subscription.types';

const YEARLY_PRODUCT_IDS = ['pmu.forms.yearly', 'com.pmuforms.mobile.yearly'];
const MONTHLY_PRODUCT_IDS = [
  'monthly_full_access',
  'com.pmuforms.mobile.monthly',
  'com.pmuforms.mobile.starter_monthly',
];

const planOf = (productId?: string | null) => {
  if (!productId) return SubscriptionPlan.NONE;
  if (YEARLY_PRODUCT_IDS.includes(productId)) {
    return SubscriptionPlan.YEARLY_FULL_ACCESS;
  }
  if (MONTHLY_PRODUCT_IDS.includes(productId)) {
    return SubscriptionPlan.MONTHLY_FULL_ACCESS;
  }
  return SubscriptionPlan.NONE;
};

/**
 * What RevenueCat says an artist has from the App Store or Google Play. A
 * product counts while it hasn't expired, whichever app sold it and whether
 * RevenueCat lists it under an entitlement or only as a subscription (a
 * product nobody attached to an entitlement is still paid for). When both a
 * Starter and a Pro product are live, Pro wins.
 */
export const appStoreStatusFrom = (
  subscriber: Subscriber,
  { sandboxAllowed, now = new Date() }: { sandboxAllowed: boolean; now?: Date },
) => {
  const subscriptions = subscriber?.subscriptions ?? {};

  // product id -> when it runs out
  const products = new Map<string, string | Date | null>();
  for (const entitlement of Object.values(subscriber?.entitlements ?? {})) {
    if (entitlement?.product_identifier) {
      products.set(entitlement.product_identifier, entitlement.expires_date);
    }
  }
  for (const [productId, subscription] of Object.entries(subscriptions)) {
    if (!products.has(productId) && !subscription?.refunded_at) {
      products.set(productId, subscription?.expires_date ?? null);
    }
  }

  const live = [...products].filter(([productId, expires]) => {
    if (subscriptions[productId]?.is_sandbox === true && !sandboxAllowed) {
      return false;
    }
    return !!expires && new Date(expires) > now;
  });

  const best = (live.find(([id]) => !isAppStoreStarterProduct(id)) ??
    live[0])?.[0];

  return {
    active: !!best,
    /** the live product, e.g. com.pmuforms.mobile.starter_monthly */
    productId: best ?? null,
    currentSubscriptionPlan: planOf(best ?? [...products.keys()][0]),
  };
};

/** REVENUECAT_APP_ID may list several apps, separated by commas */
export const isOurRevenueCatApp = (appId: string, configured?: string) =>
  (configured ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
    .includes(appId);
