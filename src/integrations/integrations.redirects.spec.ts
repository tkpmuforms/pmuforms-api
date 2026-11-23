import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SquareConnectQueryDto } from './dto';
import { IntegrationsService } from './integrations.service';

function setup(config: Record<string, string | undefined>) {
  const jwtService = {
    signAsync: jest.fn().mockResolvedValue('signed-state'),
    verifyAsync: jest.fn().mockRejectedValue(new Error('bad state')),
  };
  const squareService = {
    assertConfigured: jest.fn(),
    buildAuthorizeUrl: jest.fn((state: string) => `https://square/${state}`),
  };

  const service = new IntegrationsService(
    {} as any,
    {} as any,
    jwtService as any,
    { get: jest.fn((key: string) => config[key]) } as any,
    squareService as any,
  );

  return { service, squareService };
}

const BASE_CONFIG = {
  INTEGRATIONS_ENCRYPTION_KEY: 'key',
  JWT_SECRET: 'secret',
  // customer app; artists must never be sent here
  CLIENT_BASE_URL: 'https://business.pmuforms.com',
};

describe('Square redirects back to the artist app', () => {
  it('uses ARTIST_APP_URL with path routing, not CLIENT_BASE_URL', async () => {
    const { service } = setup({
      ...BASE_CONFIG,
      ARTIST_APP_URL: 'https://artist.example.com/',
    });

    const url = await service.handleSquareCallback({
      state: 'tampered',
      code: 'code',
    });

    expect(url).toBe(
      'https://artist.example.com/integrations?provider=square&status=error&reason=invalid_state',
    );
  });

  it('refuses to start connecting when ARTIST_APP_URL is missing', async () => {
    const { service, squareService } = setup(BASE_CONFIG);

    await expect(service.getSquareConnectUrl('artist-1')).rejects.toThrow(
      ServiceUnavailableException,
    );
    expect(squareService.buildAuthorizeUrl).not.toHaveBeenCalled();
  });
});

describe('Square connect from the mobile app', () => {
  const CONFIG = {
    ...BASE_CONFIG,
    ARTIST_APP_URL: 'https://artist.example.com',
  };

  // a real JwtService, so the state is genuinely signed and verified
  function realSetup() {
    const integrationModel = {
      findOne: jest.fn(() => ({ select: jest.fn().mockResolvedValue(null) })),
      findOneAndUpdate: jest.fn().mockResolvedValue({}),
    };
    const squareService = {
      assertConfigured: jest.fn(),
      buildAuthorizeUrl: jest.fn(
        (state: string) => `https://square.test/authorize?state=${state}`,
      ),
      exchangeCode: jest.fn().mockResolvedValue({
        access_token: 'EAAA-secret-access-token',
        refresh_token: 'EQAA-secret-refresh-token',
        merchant_id: 'merchant-1',
        expires_at: '2027-01-01T00:00:00Z',
      }),
      getMerchant: jest.fn().mockResolvedValue({ business_name: 'Brow Co' }),
    };
    const service = new IntegrationsService(
      integrationModel as any,
      {} as any,
      new JwtService({}),
      { get: jest.fn((key: string) => (CONFIG as any)[key]) } as any,
      squareService as any,
    );
    const stateFor = async (returnTo?: 'web' | 'mobile') => {
      const { url } = await service.getSquareConnectUrl('artist-1', returnTo);
      return new URL(url).searchParams.get('state') as string;
    };
    return { service, squareService, stateFor };
  }

  it('sends the mobile app back into the app when connected', async () => {
    const { service, stateFor } = realSetup();
    const url = await service.handleSquareCallback({
      state: await stateFor('mobile'),
      code: 'code',
    });

    expect(url).toBe('pmuforms://integrations/square?status=connected');
    expect(url).not.toContain('EAAA');
    expect(url).not.toContain('EQAA');
  });

  it('sends errors back into the app with the same reason codes', async () => {
    const { service, squareService, stateFor } = realSetup();

    expect(
      await service.handleSquareCallback({
        state: await stateFor('mobile'),
        error: 'access_denied',
      }),
    ).toBe('pmuforms://integrations/square?status=error&reason=access_denied');

    expect(
      await service.handleSquareCallback({ state: await stateFor('mobile') }),
    ).toBe('pmuforms://integrations/square?status=error&reason=missing_code');

    squareService.exchangeCode.mockRejectedValueOnce(new Error('boom'));
    expect(
      await service.handleSquareCallback({
        state: await stateFor('mobile'),
        code: 'code',
      }),
    ).toBe(
      'pmuforms://integrations/square?status=error&reason=connection_failed',
    );
  });

  it('keeps odd error text out of the app link', async () => {
    const { service, stateFor } = realSetup();
    const url = await service.handleSquareCallback({
      state: await stateFor('mobile'),
      error: 'https://evil.example/?x=1',
    });
    expect(url).toBe(
      'pmuforms://integrations/square?status=error&reason=unknown',
    );
  });

  it('leaves the web redirects exactly as they were', async () => {
    const { service, stateFor } = realSetup();

    for (const returnTo of [undefined, 'web'] as const) {
      expect(
        await service.handleSquareCallback({
          state: await stateFor(returnTo),
          code: 'code',
        }),
      ).toBe(
        'https://artist.example.com/integrations/square/mapping?status=connected',
      );
      expect(
        await service.handleSquareCallback({
          state: await stateFor(returnTo),
          error: 'access_denied',
        }),
      ).toBe(
        'https://artist.example.com/integrations?provider=square&status=error&reason=access_denied',
      );
    }
  });

  it('rejects a returnTo that is not web or mobile', async () => {
    const { service, squareService } = realSetup();

    await expect(
      service.getSquareConnectUrl('artist-1', 'https://evil.example' as any),
    ).rejects.toThrow(BadRequestException);
    expect(squareService.buildAuthorizeUrl).not.toHaveBeenCalled();

    const errors = await validate(
      plainToInstance(SquareConnectQueryDto, { returnTo: 'evil' }),
    );
    expect(errors).toHaveLength(1);
    for (const ok of [{}, { returnTo: 'web' }, { returnTo: 'mobile' }]) {
      expect(
        await validate(plainToInstance(SquareConnectQueryDto, ok)),
      ).toHaveLength(0);
    }
  });

  it("can't be switched to the app by editing the state", async () => {
    const { service, stateFor } = realSetup();
    const [header, payload, signature] = (await stateFor('web')).split('.');
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    const forged = Buffer.from(
      JSON.stringify({ ...claims, returnTo: 'mobile' }),
    ).toString('base64url');

    const url = await service.handleSquareCallback({
      state: [header, forged, signature].join('.'),
      code: 'code',
    });

    // signature check fails, so it's treated as a bad state on the web app
    expect(url).toBe(
      'https://artist.example.com/integrations?provider=square&status=error&reason=invalid_state',
    );
  });

  it("ignores a returnTo on the callback's own query", async () => {
    const { service, stateFor } = realSetup();
    const url = await service.handleSquareCallback({
      state: await stateFor('web'),
      code: 'code',
      returnTo: 'mobile',
    } as any);
    expect(url).toBe(
      'https://artist.example.com/integrations/square/mapping?status=connected',
    );
  });
});
