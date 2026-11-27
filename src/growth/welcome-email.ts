import { escapeHtml } from 'src/utils/html';

/**
 * The welcome email artists get the moment they sign up. It sells what a
 * subscription does, since a free account can't share forms with clients.
 *
 * Prices match the Stripe plans and the landing page
 * (pmuforms-landpage/src/constants/pricing.ts); change them together.
 */
export const MONTHLY_PRICE_CENTS = 1999;
export const YEARLY_PRICE_CENTS = 14999;
/** Starter: everything, for up to 10 clients and 5 appointments a month */
export const STARTER_PRICE_CENTS = 999;

/** One sentence on the two plans, for the welcome and onboarding emails. */
export const PLANS_SENTENCE = `<strong>Part-time? Starter is $9.99 a month</strong> with every feature, for up to 10 clients and 5 appointments a month. We've got you covered. Busier? <strong>Pro is $19.99 a month</strong> (or $149.99 a year) with no limits.`;

export interface WelcomeOffer {
  /** referral: a fellow artist invited them; code: a Stripe promotion code */
  kind: 'referral' | 'code';
  code?: string;
  amountOffCents: number | null;
  percentOff: number | null;
  duration: 'once' | 'repeating' | 'forever';
  durationInMonths?: number | null;
}

export interface WelcomeFacts {
  businessName?: string | null;
  offer: WelcomeOffer | null;
}

export interface WelcomeLinks {
  app: string;
  subscribe: string;
  unsubscribe: string;
  postalAddress?: string;
  logo: string;
  ios: string;
  android: string;
}

/** The setup steps, the same in the welcome email and the day 1 checklist. */
export const SETUP_STEPS = [
  {
    key: 'bookingApp',
    path: '/integrations',
    title: 'Connect your booking app, like Square',
    text: 'New bookings add the client and send their forms automatically.',
  },
  {
    key: 'services',
    path: '/services',
    title: 'Choose your services, or add your own',
    text: 'The right forms are lined up for each one.',
  },
  {
    key: 'signature',
    path: '/profile/edit',
    title: 'Add your signature',
    text: "It's applied to each form after your client signs.",
  },
] as const;

export type SetupStepKey = (typeof SETUP_STEPS)[number]['key'];

const PURPLE = '#8e2d8e';
const INK = '#1f1724';
const MUTED = '#6b6472';
const FONT = 'font-family:Arial,Helvetica,sans-serif;';

const money = (cents: number) =>
  `$${(cents / 100).toFixed(2).replace(/\.00$/, '')}`;

const cleanName = (name?: string | null) => {
  const trimmed = name?.trim();
  return trimmed && !/^new business/i.test(trimmed) ? trimmed : null;
};

/** "$19.99 off your first payment", "20% off your first 3 months", ... */
export const describeDiscount = (offer: WelcomeOffer) => {
  const amount =
    offer.amountOffCents != null
      ? money(offer.amountOffCents)
      : `${offer.percentOff}%`;
  if (offer.duration === 'forever') return `${amount} off every payment`;
  if (offer.duration === 'repeating' && offer.durationInMonths) {
    return offer.durationInMonths === 1
      ? `${amount} off your first month`
      : `${amount} off each of your first ${offer.durationInMonths} months`;
  }
  return `${amount} off your first payment`;
};

/** A first payment that's fully covered: the first month is free. */
export const isFreeMonth = (offer: WelcomeOffer | null) =>
  Boolean(
    offer &&
      offer.duration !== 'forever' &&
      ((offer.amountOffCents ?? 0) >= MONTHLY_PRICE_CENTS ||
        offer.percentOff === 100),
  );

const FEATURES: Array<{ icon: string; title: string; text: string }> = [
  {
    icon: '&#128221;', // memo
    title: 'Forms clients finish before they arrive',
    text: 'Share one link. Clients fill out consent and medical forms on their phone and sign by hand. Start from 30+ ready-made PMU forms, edit them, or add your own.',
  },
  {
    icon: '&#128197;', // calendar
    title: 'Square bookings, ready for consent',
    text: 'Connect Square Appointments once. New bookings add the client and appointment and send the right forms automatically.',
  },
  {
    icon: '&#128179;', // card
    title: 'Deposits without the chasing',
    text: 'Send a Square payment link from any appointment. It shows Paid the moment your client pays, and PMU Forms adds no fee.',
  },
  {
    icon: '&#128140;', // love letter
    title: 'Pre-care and aftercare in a tap',
    text: "Send pre-care before the visit and aftercare when you mark it complete. Every email is saved to the client's notes.",
  },
  {
    icon: '&#128248;', // camera
    title: 'Healing check-ins with photos',
    text: 'Check in days or weeks later. Clients upload healing photos from a link, with no login or app, ready for the touch-up.',
  },
  {
    icon: '&#129514;', // test tube
    title: 'Every pigment lot tracked',
    text: "Track pigments and supplies by lot and expiry, see what's low or expired, and record which lot you used on each client.",
  },
  {
    icon: '&#128101;', // two people
    title: 'Your whole team, one account',
    text: 'Invite up to 5 artists or front-desk staff at no extra cost. Everyone works with the same clients and forms, each appointment shows who performed it, and only you manage billing and settings.',
  },
  {
    icon: '&#128274;', // lock
    title: 'Records you can find in seconds',
    text: 'Signed forms, client notes and before/after photos are stored for you, with PDF export whenever you need a copy.',
  },
];

const feature = (f: (typeof FEATURES)[number]) => `
  <tr>
    <td valign="top" width="52" style="padding:0 0 18px 0;">
      <div style="width:40px;height:40px;line-height:40px;text-align:center;font-size:20px;background:#f4e9f6;border-radius:10px;">${f.icon}</div>
    </td>
    <td valign="top" style="padding:0 0 18px 0;${FONT}">
      <p style="margin:0 0 3px 0;font-size:16px;line-height:1.35;font-weight:700;color:${INK};">${f.title}</p>
      <p style="margin:0;font-size:14px;line-height:1.5;color:${MUTED};">${f.text}</p>
    </td>
  </tr>`;

const step = (n: number, html: string) => `
  <tr>
    <td valign="top" width="36" style="padding:0 0 12px 0;">
      <div style="width:26px;height:26px;line-height:26px;text-align:center;border-radius:13px;background:${PURPLE};color:#ffffff;${FONT}font-size:13px;font-weight:700;">${n}</div>
    </td>
    <td valign="top" style="padding:3px 0 12px 0;${FONT}font-size:15px;line-height:1.45;color:${INK};">${html}</td>
  </tr>`;

const button = (href: string, label: string) => `
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 auto;">
    <tr>
      <td align="center" bgcolor="${PURPLE}" style="border-radius:10px;background:linear-gradient(180deg,#8e2d8e,#a654cd);">
        <a href="${escapeHtml(href)}" target="_blank" rel="noopener" style="display:inline-block;padding:15px 30px;${FONT}font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:10px;">${escapeHtml(label)}</a>
      </td>
    </tr>
  </table>`;

/** One or two sentences (HTML) saying what the offer is and how to use it. */
export const offerSentence = (offer: WelcomeOffer) => {
  const discount = escapeHtml(describeDiscount(offer));
  const free = isFreeMonth(offer) ? ', which makes your first month free' : '';
  return offer.kind === 'referral'
    ? `A fellow artist invited you, so you get <strong>${discount}</strong>${free}. It's applied automatically when you subscribe.`
    : `Use code <strong>${escapeHtml(offer.code ?? '')}</strong> to get <strong>${discount}</strong>${free}. Enter it under Coupon code when you subscribe.`;
};

const offerBox = (offer: WelcomeOffer) => {
  const headline = isFreeMonth(offer)
    ? 'Your first month is free'
    : `You get ${describeDiscount(offer)}`;
  const how = offerSentence(offer);
  return `
  <tr>
    <td style="padding:0 32px 28px 32px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#fbf5fc;border:2px dashed #c98bd6;border-radius:12px;">
        <tr>
          <td style="padding:18px 20px;${FONT}">
            <p style="margin:0 0 6px 0;font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:${PURPLE};">&#127873; Your offer</p>
            <p style="margin:0 0 6px 0;font-size:20px;line-height:1.3;font-weight:700;color:${INK};">${escapeHtml(headline)}</p>
            <p style="margin:0;font-size:14px;line-height:1.5;color:${MUTED};">${how}</p>
          </td>
        </tr>
      </table>
    </td>
  </tr>`;
};

const priceCard = (label: string, price: string, per: string, note: string) => `
  <td valign="top" width="33%" style="padding:0 4px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#ffffff;border:1px solid #e7dcea;border-radius:12px;">
      <tr>
        <td align="center" style="padding:16px 10px;${FONT}">
          <p style="margin:0 0 4px 0;font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:${MUTED};">${label}</p>
          <p style="margin:0;font-size:22px;line-height:1.2;font-weight:700;color:${INK};">${price}</p>
          <p style="margin:0;font-size:13px;line-height:1.4;color:${MUTED};">${per}</p>
          <p style="margin:6px 0 0 0;font-size:13px;line-height:1.4;color:${PURPLE};font-weight:700;">${note}</p>
        </td>
      </tr>
    </table>
  </td>`;

export function renderWelcomeEmail(
  facts: WelcomeFacts,
  links: WelcomeLinks,
): { subject: string; html: string } {
  const name = cleanName(facts.businessName);
  const free = isFreeMonth(facts.offer);
  const yearlyPerMonth = Math.round(YEARLY_PRICE_CENTS / 12);
  const savePercent = Math.round(
    (1 - YEARLY_PRICE_CENTS / (MONTHLY_PRICE_CENTS * 12)) * 100,
  );

  const subject = free
    ? 'Welcome to PMU Forms: your first month is free'
    : 'Welcome to PMU Forms: less paperwork, more time for your art';
  const preheader =
    'Consent forms, aftercare, healing check-ins, deposits and pigment tracking, all in one app.';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="color-scheme" content="light" />
<title>Welcome to PMU Forms</title>
</head>
<body style="margin:0;padding:0;background:#f6f4f8;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${preheader}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f6f4f8;">
    <tr>
      <td align="center" style="padding:28px 12px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#ffffff;border-radius:16px;overflow:hidden;">

          <tr>
            <td align="center" bgcolor="${PURPLE}" style="background:linear-gradient(160deg,#7a2479 0%,#8e2d8e 45%,#b05fd2 100%);padding:36px 32px 34px 32px;">
              <img src="${escapeHtml(links.logo)}" width="64" height="64" alt="PMU Forms" style="display:block;margin:0 auto 18px auto;border:3px solid #ffffff;border-radius:16px;" />
              <h1 style="margin:0 0 10px 0;${FONT}font-size:30px;line-height:1.2;font-weight:700;color:#ffffff;">Welcome to PMU Forms${name ? `, ${escapeHtml(name)}` : ''}!</h1>
              <p style="margin:0;${FONT}font-size:17px;line-height:1.5;color:#f6e9f8;">Consent forms, aftercare and deposits for PMU artists, all in one app.</p>
            </td>
          </tr>

          <tr>
            <td style="padding:30px 32px 24px 32px;${FONT}">
              <p style="margin:0 0 14px 0;font-size:16px;line-height:1.6;color:${INK};">You became an artist to create beautiful work, not to chase clipboards, deposits and aftercare texts.</p>
              <p style="margin:0;font-size:16px;line-height:1.6;color:${INK};">PMU Forms takes care of the admin around every appointment, from the moment a client books to their healed results. Here's what it does for your studio.</p>
            </td>
          </tr>

          ${facts.offer ? offerBox(facts.offer) : ''}

          <tr>
            <td style="padding:0 32px 6px 32px;">
              <p style="margin:0 0 18px 0;${FONT}font-size:12px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:${PURPLE};">Every client, from booking to healed</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                ${FEATURES.map(feature).join('')}
              </table>
            </td>
          </tr>

          <tr>
            <td style="padding:6px 32px 26px 32px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#faf7fb;border-radius:12px;">
                <tr>
                  <td style="padding:22px 22px 12px 22px;">
                    <p style="margin:0 0 4px 0;${FONT}font-size:18px;font-weight:700;color:${INK};">Get set up in 5 minutes</p>
                    <p style="margin:0 0 16px 0;${FONT}font-size:14px;line-height:1.5;color:${MUTED};">Your forms are ready to go. Make them yours:</p>
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                      ${SETUP_STEPS.map((s, i) => step(i + 1, `<a href="${escapeHtml(links.app + s.path)}" style="color:${INK};font-weight:700;">${escapeHtml(s.title)}</a><br/><span style="color:${MUTED};font-size:14px;">${escapeHtml(s.text)}</span>`)).join('')}
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <tr>
            <td style="padding:0 32px 8px 32px;${FONT}" align="center">
              <p style="margin:0 0 6px 0;font-size:22px;line-height:1.3;font-weight:700;color:${INK};">One plan. Every feature.</p>
              <p style="margin:0 0 18px 0;font-size:15px;line-height:1.5;color:${MUTED};">Works on iPhone, Android and the web. Cancel anytime.</p>
            </td>
          </tr>
          <tr>
            <td style="padding:0 26px 22px 26px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  ${priceCard('Starter', money(STARTER_PRICE_CENTS), 'per month', free ? 'First month free' : 'For part-timers')}
                  ${priceCard('Pro monthly', money(MONTHLY_PRICE_CENTS), 'per month', free ? 'First month free' : 'No limits')}
                  ${priceCard('Pro yearly', money(YEARLY_PRICE_CENTS), 'per year', `${money(yearlyPerMonth)}/month, save ${savePercent}%`)}
                </tr>
              </table>
              <p style="margin:12px 6px 0 6px;${FONT}font-size:14px;line-height:1.5;color:${MUTED};text-align:center;">Starter has every feature, for up to 10 clients and 5 appointments a month. Pro has no limits.</p>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:0 32px 12px 32px;">
              ${button(links.subscribe, free ? 'Claim my free month' : 'Unlock my form link')}
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:0 32px 30px 32px;${FONT}font-size:13px;line-height:1.6;color:${MUTED};">
              Get the app:
              <a href="${escapeHtml(links.ios)}" style="color:${PURPLE};font-weight:700;">iPhone</a> &middot;
              <a href="${escapeHtml(links.android)}" style="color:${PURPLE};font-weight:700;">Android</a> &middot;
              <a href="${escapeHtml(links.app)}" style="color:${PURPLE};font-weight:700;">Web</a>
            </td>
          </tr>

          <tr>
            <td style="padding:24px 32px 30px 32px;border-top:1px solid #efe8f1;${FONT}">
              <p style="margin:0 0 12px 0;font-size:15px;line-height:1.6;color:${INK};"><strong>Want a quick walkthrough?</strong> Just reply to this email. A real person reads every reply and will help you get set up.</p>
              <p style="margin:0;font-size:15px;line-height:1.6;color:${INK};">Warmly,<br/>The PMU Forms team</p>
            </td>
          </tr>
        </table>

        <p style="max-width:600px;margin:18px auto 0 auto;${FONT}font-size:12px;line-height:1.5;color:#8a8390;text-align:center;">
          You're getting this because you created a PMU Forms account.
          <a href="${escapeHtml(links.unsubscribe)}" style="color:#8a8390;">Unsubscribe from tips and reminders</a>.
          ${links.postalAddress ? `<br/>${escapeHtml(links.postalAddress)}` : ''}
        </p>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, html };
}
