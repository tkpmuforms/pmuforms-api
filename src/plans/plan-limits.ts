import { HttpStatus } from '@nestjs/common';
import { DateTime, IANAZone } from 'luxon';
import { ForbiddenException } from '@nestjs/common';

/**
 * Starter ($9.99/month) has every feature; only these two are limited.
 * Pro has no limits.
 */
export const STARTER_LIMITS = {
  /** clients in the account at a time; deleting one frees a space */
  clients: 10,
  /** appointments per calendar month, counted by the appointment's date */
  appointmentsPerMonth: 5,
} as const;

/** warn a little before the limit */
export const STARTER_WARN_AT = {
  clients: 8,
  appointmentsPerMonth: 4,
} as const;

export type PlanTier = 'starter' | 'pro' | 'none';

export interface PlanArtist {
  stripeSubscriptionActive?: boolean;
  appStorePurchaseActive?: boolean;
  activeStripePriceId?: string | null;
}

/**
 * Which plan an artist is on. Starter is the Starter Stripe price; any other
 * active subscription (other Stripe prices, the App Store) is Pro.
 */
export const planFor = (
  artist: PlanArtist,
  starterPriceId?: string | null,
): PlanTier => {
  if (artist.appStorePurchaseActive) return 'pro';
  if (!artist.stripeSubscriptionActive) return 'none';
  if (starterPriceId && artist.activeStripePriceId === starterPriceId) {
    return 'starter';
  }
  return 'pro';
};

/** the calendar month a date falls in, in the given time zone */
export const monthOf = (date: Date, timeZone?: string | null) => {
  const zone = timeZone && IANAZone.isValidZone(timeZone) ? timeZone : 'UTC';
  const start = DateTime.fromJSDate(date, { zone }).startOf('month');
  return {
    start: start.toJSDate(),
    end: start.plus({ months: 1 }).toJSDate(),
    /** e.g. "2026-12" */
    key: start.toFormat('yyyy-MM'),
    /** e.g. "December" */
    name: start.toFormat('LLLL'),
  };
};

export type PlanLimitKind = 'clients' | 'appointments';

export const PLAN_LIMIT_CODES = {
  clients: 'STARTER_CLIENT_LIMIT',
  appointments: 'STARTER_APPOINTMENT_LIMIT',
  /** what a client sees when booking online with an artist at the limit */
  notTakingBookings: 'ARTIST_NOT_TAKING_BOOKINGS',
} as const;

/** The artist's own action was stopped by a Starter limit. */
export class PlanLimitException extends ForbiddenException {
  constructor(
    readonly kind: PlanLimitKind,
    message: string,
  ) {
    super({
      statusCode: HttpStatus.FORBIDDEN,
      message,
      code: PLAN_LIMIT_CODES[kind],
      kind,
      limit:
        kind === 'clients'
          ? STARTER_LIMITS.clients
          : STARTER_LIMITS.appointmentsPerMonth,
    });
  }
}

/** A client's online booking was stopped; they never see the artist's plan. */
export class NotTakingBookingsException extends ForbiddenException {
  constructor(readonly kind: PlanLimitKind) {
    super({
      statusCode: HttpStatus.FORBIDDEN,
      message:
        "This artist isn't taking new online bookings right now. Please contact them directly.",
      code: PLAN_LIMIT_CODES.notTakingBookings,
    });
  }
}

export const limitMessage = (kind: PlanLimitKind, monthName?: string) =>
  kind === 'clients'
    ? `You've reached the ${STARTER_LIMITS.clients}-client limit on the Starter plan. Upgrade to Pro for unlimited clients, or delete a client you no longer need.`
    : `You've reached the ${STARTER_LIMITS.appointmentsPerMonth} appointments allowed${monthName ? ` in ${monthName}` : ' this month'} on the Starter plan. Upgrade to Pro for unlimited appointments.`;
