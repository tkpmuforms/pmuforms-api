# Broadcast emails (Brevo)

One-off marketing emails sent by hand from Brevo, not from the API. Paste each
file into Brevo's HTML editor ("Code your own"). They use Brevo merge tags:
`{{ contact.FIRSTNAME | default : "there" }}` for the greeting and
`{{ unsubscribe }}` for the footer link.

Before sending either one, replace `[Company mailing address]` in the footer
with the real postal address (required for marketing email).

Prices and limits match `pmuforms-landpage/src/constants/pricing.ts` and
`src/plans/plan-limits.ts`: Starter $9.99/month (10 clients at a time,
5 appointments a month), Pro $19.99/month or $149.99/year, unlimited.

## starter-announcement.html

- **Audience:** everyone who signed up but never subscribed.
- **Subject:** Meet Starter: every PMU Forms feature for $9.99 a month
- **Preview text:** Made for part-time artists. Your first month is free with code PMUSTUDIO2027.
- **Button:** `https://artist.pmuforms.com/?code=PMUSTUDIO2027` (the app saves the code and applies it at payment).

**After Jan 31, 2027** the holiday code ends. Before sending after that date:
remove the row between `<!-- HOLIDAY OFFER -->` and `<!-- /HOLIDAY OFFER -->`,
drop the second sentence of the hidden preheader and the preview text, and
change the button to `https://artist.pmuforms.com/profile/payment` with the
label "Start with Starter". Every holiday spot is marked with a `HOLIDAY`
comment in the file.

## starter-winback.html

- **Audience:** artists whose subscription lapsed or was cancelled. Leave out anyone with an active subscription.
- **Subject:** Come back to PMU Forms for $9.99 a month
- **Preview text:** Your clients and forms are still in your account. Starter gives you every feature for $9.99 a month.
- **Button:** `https://artist.pmuforms.com/profile/payment`

No holiday code in this one: the code is for new subscribers.
