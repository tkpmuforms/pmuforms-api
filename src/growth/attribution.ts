import { randomInt } from 'node:crypto';
import type { Acquisition } from 'src/database/schema/user.schema';

const TEXT_FIELDS = [
  'source',
  'medium',
  'campaign',
  'content',
  'term',
  'landingPage',
  'referrer',
] as const;
const CLICK_IDS = ['gclid', 'fbclid', 'ttclid'] as const;
const PLATFORMS = ['web', 'ios', 'android'];

const text = (value: unknown, max: number) => {
  if (typeof value !== 'string') return undefined;
  // no control characters; these end up in reports and emails
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return cleaned ? cleaned.slice(0, max) : undefined;
};

/** Referral codes are letters, digits and dashes (same rule as the web apps). */
export const normalizeReferralCode = (value: unknown) => {
  if (typeof value !== 'string') return undefined;
  const code = value.trim().toUpperCase();
  // artists' referral codes and Stripe promotion codes (which may use _)
  return /^[A-Z0-9_-]{3,30}$/.test(code) ? code : undefined;
};

/**
 * Keeps only the known fields of what the browser sent, trimmed to sane
 * lengths. Always returns the platform so every new artist has an entry.
 */
export function sanitizeAcquisition(
  input: unknown,
  platform: unknown,
): Acquisition {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<
    string,
    unknown
  >;
  const result: Acquisition = {};

  for (const key of TEXT_FIELDS) {
    const value = text(
      raw[key],
      key === 'landingPage' || key === 'referrer' ? 200 : 100,
    );
    if (value) result[key] = value;
  }
  for (const key of CLICK_IDS) {
    const value = text(raw[key], 200);
    if (value) result[key] = value;
  }
  const ref = normalizeReferralCode(raw.ref);
  if (ref) result.ref = ref;

  const seen =
    typeof raw.firstSeenAt === 'string' ? new Date(raw.firstSeenAt) : null;
  if (seen && !Number.isNaN(seen.getTime()) && seen.getTime() <= Date.now()) {
    result.firstSeenAt = seen;
  }

  result.platform =
    typeof platform === 'string' && PLATFORMS.includes(platform)
      ? platform
      : 'unknown';
  return result;
}

/**
 * One label per signup for reports: referral, the utm_source, the ad network
 * of a click id, the referring website, or direct.
 */
export function acquisitionChannel(a: Acquisition | undefined | null): string {
  if (!a) return 'unknown (before tracking)';
  if (a.ref) return 'referral';
  if (a.source) return a.medium ? `${a.source} / ${a.medium}` : a.source;
  if (a.gclid) return 'google ads';
  if (a.fbclid) return 'facebook / instagram';
  if (a.ttclid) return 'tiktok';
  if (a.referrer) {
    try {
      return new URL(a.referrer).hostname.replace(/^www\./, '');
    } catch {
      return 'other website';
    }
  }
  if (a.platform === 'ios' || a.platform === 'android')
    return `${a.platform} app`;
  if (a.platform === 'unknown') return 'unknown (app or old version)';
  return 'direct';
}

/**
 * The artist's own answer to "How did you hear about PMU Forms?", asked
 * once during onboarding. It covers what tracking can't see: links shared in
 * chats, word of mouth, typed addresses.
 */
export const HEARD_FROM = [
  'google',
  'instagram',
  'facebook',
  'tiktok',
  'youtube',
  'another_artist',
  'academy_trainer',
  'app_store',
  'other',
] as const;
export type HeardFrom = (typeof HEARD_FROM)[number];

export const HEARD_FROM_LABELS: Record<HeardFrom, string> = {
  google: 'Google search',
  instagram: 'Instagram',
  facebook: 'Facebook',
  tiktok: 'TikTok',
  youtube: 'YouTube',
  another_artist: 'Another artist or friend',
  academy_trainer: 'A PMU academy or trainer',
  app_store: 'App Store',
  other: 'Other',
};

/** the "Other" text: trimmed, no control characters, at most 100 long */
export const cleanHeardFromOther = (value: unknown) => text(value, 100);

// no 0/O/1/I so codes read clearly when shared out loud
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** e.g. "GLOWSTUD-7K2Q": a readable prefix from the business name plus 4 random characters. */
export function makeReferralCode(businessName?: string | null): string {
  const prefix = (businessName ?? '')
    .toUpperCase()
    .replace(/NEW BUSINESS.*/, '')
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
  let suffix = '';
  for (let i = 0; i < 4; i++) suffix += ALPHABET[randomInt(ALPHABET.length)];
  return prefix.length >= 3 ? `${prefix}-${suffix}` : `PMU-${suffix}`;
}
