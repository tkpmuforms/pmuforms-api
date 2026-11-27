import { escapeHtml } from 'src/utils/html';
import { PlanLimitKind, STARTER_LIMITS } from './plan-limits';

const BUTTON =
  'display:inline-block;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:600;background:linear-gradient(180deg,#8e2d8e,#a654cd);color:#ffffff;';
const P = 'margin:0 0 14px 0;font-size:16px;line-height:1.55;';
const NOTE =
  'margin:0 0 14px 0;font-size:15px;line-height:1.5;background:#f7eef9;border-radius:8px;padding:12px 14px;';

const button = (href: string, label: string) =>
  `<p style="margin:20px 0;"><a href="${escapeHtml(href)}" target="_blank" rel="noopener" style="${BUTTON}">${escapeHtml(label)}</a></p>`;

const layout = (
  inner: string,
) => `<body style="background:#f6f4f8;margin:0;padding:0;">
  <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:600px;margin:32px auto;background:#ffffff;border-radius:8px;overflow:hidden;">
    <tr>
      <td style="padding:26px 28px;font-family:Arial,Helvetica,sans-serif;color:#111;">
        ${inner}
        <p style="margin:22px 0 0 0;font-size:15px;color:#4b5563;">Questions? Just reply to this email.<br/>The PMU Forms team</p>
      </td>
    </tr>
  </table>
  <p style="max-width:600px;margin:0 auto 32px auto;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.5;color:#6b7280;text-align:center;">
    You're getting this because your PMU Forms account is on the Starter plan.
  </p>
</body>`;

const greeting = (businessName?: string | null) => {
  const name = businessName?.trim();
  return name && !/^new business/i.test(name)
    ? `Hi <strong>${escapeHtml(name)}</strong>,`
    : 'Hi there,';
};

const PRO_LINE = `Pro is $19.99 a month (or $149.99 a year) with unlimited clients and appointments. Nothing else changes: your clients, forms and settings stay exactly as they are.`;

export interface LimitEmailFacts {
  businessName?: string | null;
  upgradeUrl: string;
}

/** Getting close: 8 of 10 clients, or 4 of 5 appointments this month. */
export function renderLimitWarningEmail(
  kind: PlanLimitKind,
  used: number,
  facts: LimitEmailFacts & { monthName?: string },
) {
  const limit =
    kind === 'clients'
      ? STARTER_LIMITS.clients
      : STARTER_LIMITS.appointmentsPerMonth;
  const left = Math.max(limit - used, 0);
  const what =
    kind === 'clients'
      ? `${used} of your ${limit} clients`
      : `${used} of your ${limit} appointments for ${facts.monthName ?? 'this month'}`;
  const subject =
    kind === 'clients'
      ? `You have room for ${left} more client${left === 1 ? '' : 's'}`
      : `${left} appointment${left === 1 ? '' : 's'} left for ${facts.monthName ?? 'this month'}`;
  return {
    subject,
    html: layout(
      `<p style="${P}">${greeting(facts.businessName)}</p>
       <p style="${P}">Just a heads-up: you're using <strong>${escapeHtml(what)}</strong> on the Starter plan.</p>
       <p style="${P}">${
         kind === 'clients'
           ? "Once you reach the limit, you can still see and work with every client you have. New clients, including Square and online bookings from new clients, won't be added until you upgrade or delete a client you no longer need."
           : "Once you reach the limit, new appointments for that month, including Square and online bookings, won't be added until the next month or until you upgrade."
       }</p>
       <p style="${NOTE}">${PRO_LINE}</p>
       ${button(facts.upgradeUrl, 'Upgrade to Pro')}`,
    ),
  };
}

/** At the limit (the artist added the last one themselves). */
export function renderLimitReachedEmail(
  kind: PlanLimitKind,
  facts: LimitEmailFacts & { monthName?: string },
) {
  const subject =
    kind === 'clients'
      ? `You've reached ${STARTER_LIMITS.clients} clients on Starter`
      : `You've used all ${STARTER_LIMITS.appointmentsPerMonth} appointments for ${facts.monthName ?? 'this month'}`;
  return {
    subject,
    html: layout(
      `<p style="${P}">${greeting(facts.businessName)}</p>
       <p style="${P}">${
         kind === 'clients'
           ? `You now have <strong>${STARTER_LIMITS.clients} clients</strong>, the most the Starter plan allows. Everything you have keeps working, but new clients can't be added, and Square or online bookings from new clients won't come in.`
           : `You've booked <strong>${STARTER_LIMITS.appointmentsPerMonth} appointments for ${escapeHtml(facts.monthName ?? 'this month')}</strong>, the most the Starter plan allows. Square and online bookings for that month won't come in until you upgrade.`
       }</p>
       <p style="${NOTE}">${PRO_LINE}</p>
       ${button(facts.upgradeUrl, 'Upgrade to Pro')}`,
    ),
  };
}

/**
 * A booking that came in on its own (Square, or the client booking online)
 * wasn't added because of a limit. Names the client so the artist can
 * follow up by hand.
 */
export function renderBookingBlockedEmail(
  kind: PlanLimitKind,
  facts: LimitEmailFacts & {
    source: 'square' | 'online';
    clientName?: string | null;
    clientEmail?: string | null;
    appointmentDate?: string | null;
    monthName?: string;
  },
) {
  const who = facts.clientName?.trim() || facts.clientEmail || 'A client';
  const from = facts.source === 'square' ? 'Square' : 'your form link';
  const when = facts.appointmentDate ? ` for ${facts.appointmentDate}` : '';
  const why =
    kind === 'clients'
      ? `you already have ${STARTER_LIMITS.clients} clients, the most the Starter plan allows`
      : `you've already booked ${STARTER_LIMITS.appointmentsPerMonth} appointments for ${facts.monthName ?? 'that month'}, the most the Starter plan allows`;
  return {
    subject: `A booking from ${from} wasn't added: Starter limit reached`,
    html: layout(
      `<p style="${P}">${greeting(facts.businessName)}</p>
       <p style="${P}"><strong>${escapeHtml(who)}</strong>${
         facts.clientEmail && facts.clientName
           ? ` (${escapeHtml(facts.clientEmail)})`
           : ''
       } tried to book${escapeHtml(when)} through ${escapeHtml(from)}, but we didn't add it to PMU Forms because ${escapeHtml(why)}.</p>
       <p style="${P}">${
         facts.source === 'square'
           ? "The booking is still in Square, but this client won't get their consent forms from PMU Forms automatically."
           : 'The client was asked to contact you directly. Nothing about your plan was shown to them.'
       }</p>
       <p style="${NOTE}">Upgrade to Pro to keep every booking coming in. ${PRO_LINE}</p>
       ${button(facts.upgradeUrl, 'Upgrade to Pro')}`,
    ),
  };
}
