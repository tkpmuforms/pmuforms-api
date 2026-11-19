import { BadRequestException, NotFoundException } from '@nestjs/common';
import { IntegrationProvider, IntegrationStatus } from 'src/enums';
import { IntegrationsService } from './integrations.service';
import { SquareApiError } from './square/square.service';
import { TokenCipher } from './token-cipher';

const KEY = 'test-encryption-key';
const cipher = new TokenCipher(KEY);

const SQUARE_ITEMS = [
  {
    id: 'ITEM_LASH',
    item_data: {
      name: 'Lash Line Enhancement',
      variations: [
        { id: 'VAR_LASH', item_variation_data: { name: 'Regular' } },
      ],
    },
  },
  {
    id: 'ITEM_MICRO',
    item_data: {
      name: 'Microblading',
      variations: [
        { id: 'VAR_INITIAL', item_variation_data: { name: 'Initial' } },
        { id: 'VAR_TOUCHUP', item_variation_data: { name: 'Touch-up' } },
      ],
    },
  },
];

function setup(overrides: { integration?: any; artist?: any } = {}) {
  const integration =
    overrides.integration === undefined
      ? {
          artistId: 'artist-1',
          provider: IntegrationProvider.SQUARE,
          status: IntegrationStatus.CONNECTED,
          accessToken: cipher.encrypt('EAAA-token'),
          serviceMappings: [],
          save: jest.fn().mockResolvedValue(undefined),
        }
      : overrides.integration;

  const artist =
    overrides.artist === undefined
      ? {
          userId: 'artist-1',
          services: [
            { id: 12, service: 'Lash Line' },
            { id: 7, service: 'Microblading' },
          ],
        }
      : overrides.artist;

  const integrationModel = {
    findOne: jest.fn(() => ({
      select: jest.fn().mockResolvedValue(integration),
      then: (resolve: any) => resolve(integration),
    })),
  };
  const userModel = { findOne: jest.fn().mockResolvedValue(artist) };
  const squareService = {
    listAppointmentServices: jest.fn().mockResolvedValue(SQUARE_ITEMS),
  };
  const config = { get: jest.fn(() => KEY) };

  const service = new IntegrationsService(
    integrationModel as any,
    userModel as any,
    {} as any,
    config as any,
    squareService as any,
  );

  return { service, integration, squareService };
}

const mapping = (overrides: Partial<Record<string, any>> = {}) => ({
  pmuServiceId: 12,
  squareServiceId: 'ITEM_LASH',
  squareVariationId: 'VAR_LASH',
  enabled: true,
  ...overrides,
});

describe('IntegrationsService.saveSquareMappings', () => {
  it('saves valid mappings and returns them in the request shape', async () => {
    const { service, integration } = setup();

    const result = await service.saveSquareMappings('artist-1', [
      mapping(),
      mapping({
        pmuServiceId: 7,
        squareServiceId: 'ITEM_MICRO',
        squareVariationId: 'VAR_INITIAL',
      }),
      mapping({
        pmuServiceId: 7,
        squareServiceId: 'ITEM_MICRO',
        squareVariationId: 'VAR_TOUCHUP',
        enabled: false,
      }),
    ]);

    expect(integration.save).toHaveBeenCalled();
    expect(integration.serviceMappings).toEqual([
      {
        pmuServiceId: 12,
        externalServiceId: 'ITEM_LASH',
        externalVariationId: 'VAR_LASH',
        enabled: true,
      },
      {
        pmuServiceId: 7,
        externalServiceId: 'ITEM_MICRO',
        externalVariationId: 'VAR_INITIAL',
        enabled: true,
      },
      {
        pmuServiceId: 7,
        externalServiceId: 'ITEM_MICRO',
        externalVariationId: 'VAR_TOUCHUP',
        enabled: false,
      },
    ]);
    expect(result[0]).toEqual(mapping());
  });

  it('clears all mappings on an empty array without calling Square', async () => {
    const { service, integration, squareService } = setup();
    integration.serviceMappings = [
      {
        pmuServiceId: 12,
        externalServiceId: 'ITEM_LASH',
        externalVariationId: 'VAR_LASH',
        enabled: true,
      },
    ];

    await expect(service.saveSquareMappings('artist-1', [])).resolves.toEqual(
      [],
    );
    expect(integration.serviceMappings).toEqual([]);
    expect(squareService.listAppointmentServices).not.toHaveBeenCalled();
  });

  it('rejects the same Square variation mapped twice', async () => {
    const { service, integration } = setup();

    await expect(
      service.saveSquareMappings('artist-1', [
        mapping(),
        mapping({ pmuServiceId: 7 }),
      ]),
    ).rejects.toThrow(/mapped more than once/);
    expect(integration.save).not.toHaveBeenCalled();
  });

  it('rejects PMU services the artist does not offer', async () => {
    const { service } = setup();

    await expect(
      service.saveSquareMappings('artist-1', [mapping({ pmuServiceId: 99 })]),
    ).rejects.toThrow(/does not offer these services- 99/);
  });

  it('rejects variations missing from Square or under the wrong item', async () => {
    const { service, integration } = setup();

    await expect(
      service.saveSquareMappings('artist-1', [
        mapping({ squareVariationId: 'VAR_GONE' }),
      ]),
    ).rejects.toThrow(/ITEM_LASH\/VAR_GONE/);

    await expect(
      service.saveSquareMappings('artist-1', [
        mapping({ squareServiceId: 'ITEM_MICRO' }),
      ]),
    ).rejects.toThrow(/ITEM_MICRO\/VAR_LASH/);
    expect(integration.save).not.toHaveBeenCalled();
  });

  it('rejects when Square is not connected', async () => {
    const { service } = setup({
      integration: {
        status: IntegrationStatus.DISCONNECTED,
        serviceMappings: [],
      },
    });

    await expect(
      service.saveSquareMappings('artist-1', [mapping()]),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('throws when the artist does not exist', async () => {
    const { service } = setup({ artist: null });

    await expect(
      service.saveSquareMappings('artist-1', [mapping()]),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('marks the integration as errored when Square rejects the token', async () => {
    const { service, integration, squareService } = setup();
    squareService.listAppointmentServices.mockRejectedValue(
      new SquareApiError('unauthorized', 401),
    );

    await expect(
      service.saveSquareMappings('artist-1', [mapping()]),
    ).rejects.toThrow(/Reconnect Square/);
    expect(integration.status).toBe(IntegrationStatus.ERROR);
  });
});

describe('IntegrationsService.getSquareMappings', () => {
  it('returns saved mappings in the request shape', async () => {
    const { service, integration } = setup();
    integration.serviceMappings = [
      {
        pmuServiceId: 12,
        externalServiceId: 'ITEM_LASH',
        externalVariationId: 'VAR_LASH',
        enabled: false,
      },
    ];

    await expect(service.getSquareMappings('artist-1')).resolves.toEqual([
      mapping({ enabled: false }),
    ]);
  });

  it('returns [] when Square was never connected', async () => {
    const { service } = setup({ integration: null });

    await expect(service.getSquareMappings('artist-1')).resolves.toEqual([]);
  });
});
