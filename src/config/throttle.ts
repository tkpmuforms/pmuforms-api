import type { ThrottlerOptions } from '@nestjs/throttler';

/** Rate limits, shared by AppModule and the tests that exercise them. */
export const THROTTLERS: ThrottlerOptions[] = [
  {
    name: 'short',
    ttl: 60_000,
    limit: 2,
  },
];

/** Contact form: 5 submissions per IP per 10 minutes. */
export const CONTACT_FORM_THROTTLE = {
  short: { limit: 5, ttl: 10 * 60_000 },
};

/** Checking a discount or referral code before signing in: per IP. */
export const CODE_PREVIEW_THROTTLE = {
  short: { limit: 30, ttl: 10 * 60_000 },
};

/**
 * Parses TRUST_PROXY for Express: a hop count ("1"), true/false, or a
 * comma-separated list of names/addresses ("loopback, 10.0.0.0/8").
 * Unset leaves Express's default (no proxy trusted).
 */
export function parseTrustProxy(
  value: string | undefined,
): boolean | number | string[] | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (/^\d+$/.test(text)) return Number(text);
  return text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}
