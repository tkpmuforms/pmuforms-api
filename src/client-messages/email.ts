import { CareContent } from './care-content';

const escapeHtml = (text: string) =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const paragraphs = (text: string, style: string) =>
  text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map(
      (p) =>
        `<p style="${style}">${escapeHtml(p).replace(/\n/g, '<br />')}</p>`,
    )
    .join('');

const BUTTON_STYLE =
  'display:inline-block;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:600;background:linear-gradient(180deg,#8e2d8e,#a654cd);color:#ffffff;box-shadow:0 6px 14px rgba(92,46,198,0.18);';

const layout = (inner: string, signOff: string) => `<body>
  <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:600px;margin:32px auto;background:#ffffff;border-radius:8px;box-shadow:0 6px 18px rgba(17,24,39,0.08);overflow:hidden;">
    <tr>
      <td style="padding:24px 28px;font-family:Arial,Helvetica,sans-serif;color:#111;">
        ${inner}
        <p style="margin:24px 0 0 0;font-size:15px;color:#6b7280;">
          Warmly,<br /><strong>${escapeHtml(signOff)}</strong>
        </p>
      </td>
    </tr>
  </table>
</body>`;

/** Pre-care / aftercare email. Every string is escaped: it may come from AI or the artist. */
export const renderCareEmail = (content: CareContent, signOff: string) => {
  const sections = content.sections
    .filter((s) => s.items.length)
    .map(
      (s) => `
        ${s.heading ? `<p style="margin:20px 0 8px 0;font-size:16px;font-weight:700;color:#8e2d8e;">${escapeHtml(s.heading)}</p>` : ''}
        <ul style="margin:0;padding-left:20px;">
          ${s.items.map((i) => `<li style="margin:0 0 6px 0;font-size:15px;line-height:1.5;">${escapeHtml(i)}</li>`).join('')}
        </ul>`,
    )
    .join('');

  return layout(
    `${paragraphs(content.intro, 'margin:0 0 12px 0;font-size:16px;line-height:1.5;')}
     ${sections}
     ${paragraphs(content.closing, 'margin:20px 0 0 0;font-size:15px;line-height:1.5;')}`,
    signOff,
  );
};

/** The artist's healing check-in, with an optional photo upload button. */
export const renderCheckInEmail = (params: {
  message: string;
  signOff: string;
  photoUrl: string | null;
}) =>
  layout(
    `${paragraphs(params.message, 'margin:0 0 14px 0;font-size:16px;line-height:1.5;')}
     ${
       params.photoUrl
         ? `<p style="margin:20px 0 12px 0;"><a href="${escapeHtml(params.photoUrl)}" target="_blank" rel="noopener" style="${BUTTON_STYLE}">📷 Share a Healing Photo</a></p>
            <p style="margin:0;font-size:13px;line-height:1.5;color:#6b7280;">No login needed. The button works for 30 days.</p>`
         : ''
     }`,
    params.signOff,
  );

export const renderFormNudgeEmail = (params: {
  firstName: string;
  businessName: string;
  appointmentDate: string;
  hoursLabel: string;
  formUrl: string | null;
  loginUrl: string;
}) => {
  const button = params.formUrl
    ? `<p style="margin:0 0 12px 0;"><a href="${escapeHtml(params.formUrl)}" target="_blank" rel="noopener" style="${BUTTON_STYLE}">👉 Fill Out My Forms</a></p>
       <p style="margin:0;font-size:13px;line-height:1.5;color:#6b7280;">No login needed. The button works for 24 hours; after that you can <a href="${escapeHtml(params.loginUrl)}" target="_blank" rel="noopener" style="color:#8e2d8e;">log in to your PMU Forms account</a>.</p>`
    : `<p style="margin:0;"><a href="${escapeHtml(params.loginUrl)}" target="_blank" rel="noopener" style="${BUTTON_STYLE}">👉 Log In to Complete Forms</a></p>`;

  return layout(
    `<p style="margin:0 0 16px 0;font-size:16px;line-height:1.5;">Hi <strong>${escapeHtml(params.firstName)}</strong>,</p>
     <p style="margin:0 0 16px 0;font-size:16px;line-height:1.5;">Your appointment with ${escapeHtml(params.businessName)} is ${escapeHtml(params.hoursLabel)} (${escapeHtml(params.appointmentDate)}), and your forms aren't finished yet.</p>
     <p style="margin:0 0 20px 0;font-size:16px;line-height:1.5;">Completing them ahead of time keeps your appointment on schedule. It only takes a few minutes.</p>
     ${button}`,
    params.businessName,
  );
};

/** Asks a client to pay a deposit or balance through a Square payment link. */
export const renderPaymentRequestEmail = (params: {
  firstName: string;
  businessName: string;
  /** e.g. "deposit of $50.00" */
  description: string;
  appointmentDate: string;
  note?: string;
  url: string;
}) =>
  layout(
    `<p style="margin:0 0 16px 0;font-size:16px;line-height:1.5;">Hi <strong>${escapeHtml(params.firstName)}</strong>,</p>
     <p style="margin:0 0 16px 0;font-size:16px;line-height:1.5;">${escapeHtml(params.businessName)} has requested a ${escapeHtml(params.description)} for your appointment on ${escapeHtml(params.appointmentDate)}.</p>
     ${params.note ? paragraphs(params.note, 'margin:0 0 16px 0;font-size:16px;line-height:1.5;') : ''}
     <p style="margin:0 0 12px 0;"><a href="${escapeHtml(params.url)}" target="_blank" rel="noopener" style="${BUTTON_STYLE}">Pay securely with Square</a></p>
     <p style="margin:0;font-size:13px;line-height:1.5;color:#6b7280;">Payment is handled by Square. Card details are never shared with PMU Forms or ${escapeHtml(params.businessName)}.</p>`,
    params.businessName,
  );
