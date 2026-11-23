import { Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from 'src/config/config.service';

export const SITEVERIFY_URL =
  'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** Cloudflare caps tokens at 2048 characters. */
const MAX_TOKEN_LENGTH = 2048;
const TIMEOUT_MS = 10_000;

export type TurnstileFailure =
  /** no token was sent */
  | 'missing'
  /** Cloudflare didn't accept the token, or it was issued elsewhere */
  | 'invalid'
  /** older than 5 minutes, or already redeemed once */
  | 'expired-or-used'
  /** Cloudflare couldn't be reached or the secret is wrong; try again later */
  | 'unavailable';

export type TurnstileResult =
  | { success: true; hostname: string; action?: string }
  | { success: false; reason: TurnstileFailure; errorCodes: string[] };

interface SiteverifyResponse {
  success: boolean;
  'error-codes'?: string[];
  hostname?: string;
  action?: string;
  challenge_ts?: string;
  metadata?: { result_with_testing_key?: boolean };
}

/** Error codes that mean our side is misconfigured, not that the visitor failed. */
const SERVER_ERRORS = new Set([
  'missing-input-secret',
  'invalid-input-secret',
  'bad-request',
  'internal-error',
]);

/**
 * Verifies Cloudflare Turnstile tokens with the Siteverify API.
 * The secret stays here on the server; browsers only ever see the site key.
 */
@Injectable()
export class TurnstileService {
  private readonly logger = new Logger(TurnstileService.name);

  constructor(private readonly config: AppConfigService) {}

  /** False when no secret is configured (local development only). */
  isEnabled(): boolean {
    return Boolean(this.config.get('TURNSTILE_SECRET_KEY'));
  }

  /** Hostnames a token may have been issued on. */
  allowedHostnames(): string[] {
    const listed = this.config.get('TURNSTILE_ALLOWED_HOSTNAMES');
    if (listed) {
      return listed
        .split(',')
        .map((host) => host.trim().toLowerCase())
        .filter(Boolean);
    }
    try {
      return [new URL(this.config.get('CLIENT_BASE_URL')).hostname];
    } catch {
      return [];
    }
  }

  /**
   * @param expectedAction when set, the widget must have been rendered with
   *   this `action`, so a token from another form can't be replayed here.
   */
  async verify(
    token: string | undefined | null,
    options: { remoteIp?: string; expectedAction?: string } = {},
  ): Promise<TurnstileResult> {
    const fail = (
      reason: TurnstileFailure,
      errorCodes: string[] = [],
    ): TurnstileResult => ({ success: false, reason, errorCodes });

    const response = typeof token === 'string' ? token.trim() : '';
    if (!response) return fail('missing');
    if (response.length > MAX_TOKEN_LENGTH) return fail('invalid');

    const secret = this.config.get('TURNSTILE_SECRET_KEY');
    if (!secret) {
      this.logger.error('TURNSTILE_SECRET_KEY is not set');
      return fail('unavailable', ['missing-input-secret']);
    }

    const body = new URLSearchParams({ secret, response });
    if (options.remoteIp) body.set('remoteip', options.remoteIp);

    let data: SiteverifyResponse;
    try {
      const res = await fetch(SITEVERIFY_URL, {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) {
        this.logger.error(`Siteverify returned HTTP ${res.status}`);
        return fail('unavailable', [`http-${res.status}`]);
      }
      data = (await res.json()) as SiteverifyResponse;
    } catch (error: any) {
      this.logger.error(`Siteverify request failed: ${error?.message}`);
      return fail('unavailable', ['network-error']);
    }

    const errorCodes = data['error-codes'] ?? [];
    if (!data.success) {
      if (errorCodes.some((code) => SERVER_ERRORS.has(code))) {
        this.logger.error(`Siteverify rejected our request: ${errorCodes}`);
        return fail('unavailable', errorCodes);
      }
      if (errorCodes.includes('timeout-or-duplicate')) {
        return fail('expired-or-used', errorCodes);
      }
      return fail('invalid', errorCodes);
    }

    const hostname = (data.hostname ?? '').toLowerCase();

    // Cloudflare's test secrets (local development) report hostname
    // "example.com" and no action. They pass every token anyway, so there is
    // nothing more to check.
    if (data.metadata?.result_with_testing_key) {
      this.logger.warn('Turnstile is using a Cloudflare test secret key');
      return { success: true, hostname, action: data.action };
    }

    const allowed = this.allowedHostnames();
    if (!allowed.includes(hostname)) {
      this.logger.warn(
        `Turnstile token from unexpected hostname "${hostname}"`,
      );
      return fail('invalid', ['hostname-mismatch']);
    }

    if (options.expectedAction && data.action !== options.expectedAction) {
      this.logger.warn(
        `Turnstile token for unexpected action "${data.action}"`,
      );
      return fail('invalid', ['action-mismatch']);
    }

    return { success: true, hostname, action: data.action };
  }
}
