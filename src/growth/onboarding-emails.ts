import { escapeHtml } from 'src/utils/html';
import {
  offerSentence,
  PLANS_SENTENCE,
  SETUP_STEPS,
  SetupStepKey,
  WelcomeOffer,
} from './welcome-email';

export type OnboardingStep = 'day-1' | 'day-3' | 'day-7';

/** Hours after signup each email goes out; a step more than 48h late is skipped. */
export const ONBOARDING_STEPS: Array<{
  step: OnboardingStep;
  afterHours: number;
}> = [
  { step: 'day-1', afterHours: 24 },
  { step: 'day-3', afterHours: 72 },
  { step: 'day-7', afterHours: 168 },
];
export const LATE_LIMIT_HOURS = 48;

export interface OnboardingFacts {
  businessName?: string | null;
  hasBusinessName: boolean;
  /** setup steps already done */
  done: Record<SetupStepKey, boolean>;
  /** a referral, their own code, or the code every new artist gets */
  offer: WelcomeOffer | null;
}

export interface OnboardingLinks {
  app: string;
  subscribe: string;
  unsubscribe: string;
  postalAddress?: string;
}

const BUTTON =
  'display:inline-block;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:600;background:linear-gradient(180deg,#8e2d8e,#a654cd);color:#ffffff;';
const P = 'margin:0 0 14px 0;font-size:16px;line-height:1.55;';

const button = (href: string, label: string) =>
  `<p style="margin:20px 0;"><a href="${escapeHtml(href)}" target="_blank" rel="noopener" style="${BUTTON}">${escapeHtml(label)}</a></p>`;

const greeting = (facts: OnboardingFacts) =>
  facts.hasBusinessName && facts.businessName
    ? `Hi <strong>${escapeHtml(facts.businessName)}</strong>,`
    : 'Hi there,';

const layout = (
  inner: string,
  links: OnboardingLinks,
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
    You're getting this because you created a PMU Forms account.
    <a href="${escapeHtml(links.unsubscribe)}" style="color:#6b7280;">Unsubscribe from tips and reminders</a>.
    ${links.postalAddress ? `<br/>${escapeHtml(links.postalAddress)}` : ''}
  </p>
</body>`;

const check = (done: boolean, text: string, href: string) =>
  `<li style="margin:0 0 10px 0;font-size:15px;line-height:1.5;list-style:none;">
     <span style="display:inline-block;width:22px;color:${done ? '#16a34a' : '#8e2d8e'};font-weight:700;">${done ? '&#10003;' : '&#9675;'}</span>
     ${done ? `<span style="color:#6b7280;text-decoration:line-through;">${escapeHtml(text)}</span>` : `<a href="${escapeHtml(href)}" style="color:#111;">${escapeHtml(text)}</a>`}
   </li>`;

const plansLine = `<p style="${P}">${PLANS_SENTENCE}</p>`;

const discountLine = (facts: OnboardingFacts) =>
  facts.offer
    ? `<p style="${P}background:#f7eef9;border-radius:8px;padding:12px 14px;">&#127873; ${offerSentence(facts.offer)}</p>`
    : '';

export function renderOnboardingEmail(
  step: OnboardingStep,
  facts: OnboardingFacts,
  links: OnboardingLinks,
): { subject: string; html: string } {
  if (step === 'day-1') {
    return {
      subject: 'Your PMU Forms setup: 3 quick steps',
      html: layout(
        `<p style="${P}">${greeting(facts)}</p>
         <p style="${P}">Welcome to PMU Forms! Most artists finish setting up in about 5 minutes. Here's where you are:</p>
         <ul style="margin:0 0 8px 0;padding:0;">
           ${SETUP_STEPS.map((s) => check(facts.done[s.key], s.title, links.app + s.path)).join('')}
         </ul>
         ${plansLine}
         ${discountLine(facts)}
         ${button(links.app, 'Finish setting up')}`,
        links,
      ),
    };
  }

  if (step === 'day-3') {
    return {
      subject: 'What happens after your client signs',
      html: layout(
        `<p style="${P}">${greeting(facts)}</p>
         <p style="${P}">Consent forms are only the start. With a subscription, PMU Forms also takes care of the follow-up:</p>
         <ul style="margin:0 0 14px 0;padding-left:20px;">
           <li style="margin:0 0 8px 0;font-size:15px;line-height:1.5;"><strong>Pre-care and aftercare emails</strong> sent to each client for their service</li>
           <li style="margin:0 0 8px 0;font-size:15px;line-height:1.5;"><strong>Healing check-ins</strong> scheduled for the days or weeks after the appointment</li>
           <li style="margin:0 0 8px 0;font-size:15px;line-height:1.5;"><strong>Deposits and payments</strong> by Square payment link, if you use Square</li>
           <li style="margin:0 0 8px 0;font-size:15px;line-height:1.5;"><strong>Pigment and needle tracking</strong> with lot numbers for each client</li>
           <li style="margin:0 0 8px 0;font-size:15px;line-height:1.5;"><strong>Signed forms stored for you</strong>, ready if you ever need them</li>
         </ul>
         <p style="${P}">Work with other artists? <strong>Invite up to 5 people to your account at no extra cost.</strong> Everyone works with the same clients and forms, and each appointment shows who performed it.</p>
         ${plansLine}
         ${discountLine(facts)}
         ${button(links.subscribe, 'See plans')}`,
        links,
      ),
    };
  }

  return {
    subject: 'Can we help you get started?',
    html: layout(
      `<p style="${P}">${greeting(facts)}</p>
       <p style="${P}">You signed up for PMU Forms a week ago. If something got in the way, or you're not sure it fits how you work, reply and tell us. A real person reads every reply, and we're happy to walk you through it.</p>
       <p style="${P}">When you're ready, subscribing unlocks your personal form link, so clients can fill out and sign their forms from their phone before they arrive.</p>
       <p style="${P}">Only take a few clients a month? That's what <strong>Starter</strong> is for: <strong>$9.99 a month</strong>, every feature included, for up to 10 clients and 5 appointments a month. Part-time artists, we've got you covered. If you get busier, upgrade to Pro anytime.</p>
       ${discountLine(facts)}
       ${button(links.subscribe, 'Subscribe to PMU Forms')}`,
      links,
    ),
  };
}
