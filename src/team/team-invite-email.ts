import { escapeHtml } from 'src/utils/html';

const PURPLE = '#8e2d8e';
const INK = '#1f1724';
const MUTED = '#6b6472';
const FONT = 'font-family:Arial,Helvetica,sans-serif;';

export function renderTeamInviteEmail(params: {
  ownerName: string;
  businessName: string;
  email: string;
  link: string;
  expiresInDays: number;
}): { subject: string; html: string } {
  const owner = escapeHtml(params.ownerName);
  const business = escapeHtml(params.businessName);
  const subject = `${params.ownerName} invited you to ${params.businessName} on PMU Forms`;
  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:#f6f4f8;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f6f4f8;">
    <tr><td align="center" style="padding:28px 12px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background:#ffffff;border-radius:16px;">
        <tr><td style="padding:32px 32px 8px 32px;${FONT}">
          <p style="margin:0 0 6px 0;font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:${PURPLE};">You're invited</p>
          <h1 style="margin:0 0 14px 0;font-size:24px;line-height:1.3;color:${INK};">Join ${business} on PMU Forms</h1>
          <p style="margin:0 0 14px 0;font-size:15px;line-height:1.55;color:${INK};">${owner} added you to their team. You'll work in the same account: clients, appointments, consent forms, notes and inventory, with everything you do saved under your name.</p>
          <p style="margin:0 0 22px 0;font-size:15px;line-height:1.55;color:${INK};">Sign up or log in with <strong>${escapeHtml(params.email)}</strong>, the address this invite was sent to.</p>
        </td></tr>
        <tr><td align="center" style="padding:0 32px 24px 32px;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
            <td align="center" bgcolor="${PURPLE}" style="border-radius:10px;background:linear-gradient(180deg,#8e2d8e,#a654cd);">
              <a href="${escapeHtml(params.link)}" target="_blank" rel="noopener" style="display:inline-block;padding:14px 28px;${FONT}font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:10px;">Join ${business}</a>
            </td>
          </tr></table>
        </td></tr>
        <tr><td style="padding:0 32px 30px 32px;${FONT}">
          <p style="margin:0;font-size:13px;line-height:1.5;color:${MUTED};">This invite works for ${params.expiresInDays} days. If you weren't expecting it, you can ignore this email.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
  return { subject, html };
}
