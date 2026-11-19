import { z } from 'zod';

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
  ARTIST_APP_URL: z.string().url().optional(),

  // email
  SMTP_HOST: z.string(),
  SMTP_PORT: z.string().transform((val) => parseInt(val)),
  SMTP_USERNAME: z.string(),
  SMTP_PASSWORD: z.string(),

  CONTACT_US_EMAIL: z.string(),

  FIREBASE_SERVICE_ACCOUNT_JSON: z.string(),

  REVENUECAT_APP_ID: z.string(),
  REVENUECAT_API_KEY: z.string(),
  REVENUECAT_WEBHOOK_SECRET: z.string(),

  STRIPE_SECRET_KEY: z.string(),
  STRIPE_WEBHOOK_SECRET: z.string(),

  // integrations (optional so the app still boots without them)
  INTEGRATIONS_ENCRYPTION_KEY: z.string().optional(),
  SQUARE_ENVIRONMENT: z.enum(['sandbox', 'production']).default('sandbox'),
  SQUARE_APPLICATION_ID: z.string().optional(),
  SQUARE_APPLICATION_SECRET: z.string().optional(),
  // signature key of the webhook subscription in the Square developer console
  SQUARE_WEBHOOK_SIGNATURE_KEY: z.string().optional(),
  // only needed when the URL registered with Square differs from API_URL + /api/integrations/square/webhook
  SQUARE_WEBHOOK_URL: z.string().url().optional(),
});

export type AppConfig = z.infer<typeof configSchema>;
