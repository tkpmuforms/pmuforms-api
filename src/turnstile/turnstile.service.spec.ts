import { AppConfigService } from 'src/config/config.service';
import { TurnstileService } from './turnstile.service';

const service = (config: Record<string, string | undefined>) =>
  new TurnstileService({
    get: (key: string) => config[key],
  } as AppConfigService);

describe('TurnstileService', () => {
  it('is off until a secret is configured', () => {
    expect(service({}).isEnabled()).toBe(false);
    expect(service({ TURNSTILE_SECRET_KEY: 's' }).isEnabled()).toBe(true);
  });

  it('expects tokens from the client app unless hostnames are listed', () => {
    expect(
      service({
        CLIENT_BASE_URL: 'https://clients.example.test/app',
      }).allowedHostnames(),
    ).toEqual(['clients.example.test']);
    expect(
      service({
        CLIENT_BASE_URL: 'https://clients.example.test',
        TURNSTILE_ALLOWED_HOSTNAMES: 'A.example.test , b.example.test,',
      }).allowedHostnames(),
    ).toEqual(['a.example.test', 'b.example.test']);
  });

  it('accepts results from Cloudflare test keys without hostname/action checks', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          hostname: 'example.com',
          'error-codes': [],
          metadata: { result_with_testing_key: true },
        }),
      ),
    );
    const result = await service({
      TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
      CLIENT_BASE_URL: 'https://clients.example.test',
    }).verify('token', { expectedAction: 'contact' });
    expect(result.success).toBe(true);
    fetchMock.mockRestore();
  });

  // Calls Cloudflare's real Siteverify with its documented test secret keys.
  // Run with: TURNSTILE_LIVE=1 npx jest src/turnstile
  const live = process.env.TURNSTILE_LIVE ? describe : describe.skip;
  live('against Cloudflare (test keys)', () => {
    const verify = (secret: string) =>
      service({
        TURNSTILE_SECRET_KEY: secret,
        CLIENT_BASE_URL: 'https://clients.example.test',
      }).verify('XXXX.DUMMY.TOKEN.XXXX', { expectedAction: 'contact' });

    it('passes with the always-pass key', async () => {
      expect(await verify('1x0000000000000000000000000000000AA')).toMatchObject(
        { success: true },
      );
    });
    it('fails with the always-fail key', async () => {
      expect(await verify('2x0000000000000000000000000000000AA')).toMatchObject(
        { reason: 'invalid' },
      );
    });
    it('reports a spent token with the already-used key', async () => {
      expect(await verify('3x0000000000000000000000000000000AA')).toMatchObject(
        { reason: 'expired-or-used' },
      );
    });
  });
});
