import { ServiceUnavailableException } from '@nestjs/common';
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
