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

## trainers-referral.html and trainers-referral-followup.html

- **Audience:** PMU academies and trainers (cold list). Most won't have a PMU Forms account yet.
- **Goal:** trainers create a free account and share their referral link with students.
- **Email 1 subject:** A free first month for your PMU students
  - Alternatives to A/B test: "Helping your graduates start like pros" / "For your students: forms, aftercare and client records from day one"
- **Email 1 preview text:** Your students get their first month free with your link, and you earn $19.99 for each one.
- **Email 2 (follow-up):** send 4–5 days later to anyone who didn't click. It's deliberately plain, like a personal note.
  - **Subject:** Re: your students' first month
  - **Preview text:** Quick follow-up, plus a free handout with your code.
- **Button / link:** `https://artist.pmuforms.com/refer` (sign up or log in, then Refer & Earn).
- Replace `[Your name]` and `[Company mailing address]` before sending.

Referral facts the copy relies on (API config `REFERRAL_REWARD_CENTS` = 1999,
`REFERRAL_MAX_REWARDS_PER_YEAR` = 12): students get $19.99 off their first web
payment (a free first month on Starter or Pro); the trainer gets $19.99 Stripe
credit each time a referred student first pays, up to 12 a year; the credit is
used on the trainer's own web subscription and waits until they subscribe. If
either setting changes, update both emails.

Sending tips for a cold list of ~111: send from a real person's name, in two
or three small batches rather than all at once, and reply to every response
by hand. Brevo's "Code your own" editor keeps the layout as written.
