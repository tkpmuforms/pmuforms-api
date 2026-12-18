import { z } from 'zod';

// `KEY=` in a .env file arrives as '', which should mean "not set"
const optionalUrl = () =>
  z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().url().optional(),
  );

export const configSchema = z.object({
  PORT: z
    .string()
    .transform((val) => parseInt(val, 10))
    .default('3333'),
  API_URL: z.string().url(),

  NODE_ENV: z
    .enum(['development', 'production', 'test', 'staging'])
    .default('development'),

  //DB
  MONGO_URI: z.string(),

  // JWT auth
  JWT_SECRET: z.string(),

  // bitly
  BITLY_BASE_URL: z.string().url(),
  BITLY_TOKEN: z.string(),

  // customer-facing web client (consent forms, appointment links in emails)
  CLIENT_BASE_URL: z.string().url(),

  // artist dashboard, e.g. where Square sends the artist back after connecting.
  // Not the same app as CLIENT_BASE_URL.
  ARTIST_APP_URL: optionalUrl(),

  // email
  SMTP_HOST: z.string(),
  SMTP_PORT: z.string().transform((val) => parseInt(val)),
  SMTP_USERNAME: z.string(),
  SMTP_PASSWORD: z.string(),

  CONTACT_US_EMAIL: z.string(),
  // the CONTACT_US_EMAIL mailbox's own SMTP password (same host and port).
  // When set, welcome and day 1/3/7 emails are sent from that address
  // instead of SMTP_USERNAME; the provider won't let one login send as another.
  CONTACT_SMTP_PASSWORD: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.string().optional(),
  ),

  FIREBASE_SERVICE_ACCOUNT_JSON: z.string(),
  // defaults to <project_id>.appspot.com from the service account
  FIREBASE_STORAGE_BUCKET: z.string().optional(),

  /** the RevenueCat app ids whose webhooks we act on, separated by commas */
  REVENUECAT_APP_ID: z.string(),
  /** "true" lets sandbox purchases unlock production (App Review buys in the sandbox) */
  REVENUECAT_ALLOW_SANDBOX: z.string().optional(),
  REVENUECAT_API_KEY: z.string(),
  REVENUECAT_WEBHOOK_SECRET: z.string(),

  STRIPE_SECRET_KEY: z.string(),
  STRIPE_WEBHOOK_SECRET: z.string(),
  // the web plans; without them the newest active monthly / yearly USD
  // price in Stripe is used
  STRIPE_MONTHLY_PRICE_ID: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.string().optional(),
  ),
  STRIPE_YEARLY_PRICE_ID: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.string().optional(),
  ),
  // Starter: $9.99/month with 10 clients and 5 appointments a month. Must be
  // set to offer Starter; never picked automatically.
  STRIPE_STARTER_PRICE_ID: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.string().optional(),
  ),

  // OpenAI writes pre-care/aftercare emails and drafts pre-care forms. Without
  // a key, emails fall back to the form text as written.
  OPENAI_API_KEY: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.string().optional(),
  ),
  OPENAI_MODEL: z.string().default('gpt-4.1-mini'),
  // reads photos of paper forms into a draft form; a stronger vision model
  // (e.g. gpt-4.1) reads handwriting and faint print better. Defaults to
  // OPENAI_MODEL.
  FORM_SCAN_MODEL: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.string().optional(),
  ),

  // automatic client emails (form nudges, pre-care). Off unless 'true' so a
  // local or staging API pointed at real data never emails real clients.
  CLIENT_MESSAGES_AUTOSEND: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  // integrations (optional so the app still boots without them)
  INTEGRATIONS_ENCRYPTION_KEY: z.string().optional(),
  SQUARE_ENVIRONMENT: z.enum(['sandbox', 'production']).default('sandbox'),
  SQUARE_APPLICATION_ID: z.string().optional(),
  SQUARE_APPLICATION_SECRET: z.string().optional(),
  // signature key of the webhook subscription in the Square developer console
  SQUARE_WEBHOOK_SIGNATURE_KEY: z.string().optional(),
  // only needed when the URL registered with Square differs from API_URL + /api/integrations/square/webhook
  SQUARE_WEBHOOK_URL: optionalUrl(),

  // Cloudflare Turnstile (contact form spam protection). Without a secret
  // the check is skipped, which is only meant for local development.
  TURNSTILE_SECRET_KEY: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().optional(),
  ),
  // comma-separated hostnames a token may come from; defaults to CLIENT_BASE_URL's
  TURNSTILE_ALLOWED_HOSTNAMES: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().optional(),
  ),
  // required: anonymous senders must pass Turnstile.
  // monitor: a token is checked when sent, but a missing one is only logged
  // (for while a form that doesn't send tokens yet is still live).
  CONTACT_TURNSTILE_MODE: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.enum(['required', 'monitor']).default('required'),
  ),
  // ---- growth
  // referral reward: the friend gets this off their first web payment and the
  // referrer gets the same as Stripe credit once the friend pays (in cents)
  REFERRAL_REWARD_CENTS: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.coerce.number().int().min(0).default(1999),
  ),
  // most rewards one artist can earn in 12 months
  REFERRAL_MAX_REWARDS_PER_YEAR: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.coerce.number().int().min(0).default(12),
  ),
  // where referral links point (the marketing site)
  MARKETING_SITE_URL: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.string().url().default('https://pmuforms.com'),
  ),
  // day 1/3/7 emails to new artists who haven't subscribed. Off unless 'true'
  // so a local or staging API never emails real artists.
  ARTIST_ONBOARDING_EMAILS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  // Stripe promotion codes offered to every new artist who has no referral
  // or code of their own: in the welcome and onboarding emails and on the
  // web payment step. Comma-separated, best first; the first one that still
  // works is used, so a seasonal code can run ahead of the everyday one.
  // Empty turns it off.
  SIGNUP_PROMO_CODE: z.string().trim().default('PMUSTUDIO2027,PMUSTUDIO26'),
  // mailing address in the footer of marketing emails (required by US law
  // for commercial email); e.g. "PMU Forms, 123 Main St, Austin, TX 78701"
  COMPANY_POSTAL_ADDRESS: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.string().optional(),
  ),

  // Express "trust proxy" setting so rate limits see the real client IP
  // behind nginx, e.g. 1 (one proxy hop), loopback, or an IP/CIDR list.
  TRUST_PROXY: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().optional(),
  ),
});

export type AppConfig = z.infer<typeof configSchema>;
