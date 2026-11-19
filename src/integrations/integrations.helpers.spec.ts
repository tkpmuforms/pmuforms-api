import { TokenCipher } from './token-cipher';
import { flattenSquareServices } from './square/square.mapper';

describe('TokenCipher', () => {
  it('round-trips a token', () => {
    const cipher = new TokenCipher('secret');
    const encrypted = cipher.encrypt('EAAA-access-token');

    expect(encrypted).not.toContain('EAAA-access-token');
    expect(cipher.decrypt(encrypted)).toBe('EAAA-access-token');
  });

  it('produces a different ciphertext each time', () => {
    const cipher = new TokenCipher('secret');

    expect(cipher.encrypt('token')).not.toBe(cipher.encrypt('token'));
  });

  it('fails to decrypt with a different secret', () => {
    const encrypted = new TokenCipher('secret').encrypt('token');

    expect(() => new TokenCipher('other').decrypt(encrypted)).toThrow();
  });

  it('fails on tampered or malformed payloads', () => {
    const cipher = new TokenCipher('secret');
    const [version, iv, tag] = cipher.encrypt('token').split(':');
    const tampered = [
      version,
      iv,
      tag,
      Buffer.from('other').toString('base64'),
    ].join(':');

    expect(() => cipher.decrypt(tampered)).toThrow();
    expect(() => cipher.decrypt('not-encrypted')).toThrow();
  });
});

describe('flattenSquareServices', () => {
  it('returns one row per variation', () => {
    const services = flattenSquareServices([
      {
        id: 'ITEM_1',
        item_data: {
          name: 'Microblading',
          description: 'Brows',
          variations: [
            {
              id: 'VAR_1',
              item_variation_data: {
                name: 'Regular',
                price_money: { amount: 37500, currency: 'USD' },
                service_duration: 12_600_000,
                available_for_booking: true,
              },
            },
          ],
        },
      },
      {
        id: 'ITEM_2',
        item_data: {
          name: 'Full Back',
          variations: [
            { id: 'VAR_2', item_variation_data: { name: 'Short' } },
            { id: 'VAR_3', item_variation_data: { name: 'Long' } },
            { id: 'VAR_4', is_deleted: true },
          ],
        },
      },
    ]);

    expect(services).toHaveLength(3);
    expect(services[0]).toEqual({
      id: 'VAR_1',
      externalServiceId: 'ITEM_1',
      externalVariationId: 'VAR_1',
      name: 'Microblading',
      serviceName: 'Microblading',
      variationName: 'Regular',
      description: 'Brows',
      price: { amount: 37500, currency: 'USD' },
      durationMinutes: 210,
      availableForBooking: true,
    });
    expect(services[1].name).toBe('Full Back - Short');
    expect(services[2].name).toBe('Full Back - Long');
    expect(services[1].price).toBeNull();
    expect(services[1].durationMinutes).toBeNull();
  });

  it('skips deleted items and handles empty input', () => {
    expect(flattenSquareServices([])).toEqual([]);
    expect(flattenSquareServices(undefined)).toEqual([]);
    expect(
      flattenSquareServices([
        {
          id: 'ITEM_1',
          is_deleted: true,
          item_data: { name: 'Old', variations: [{ id: 'VAR_1' }] },
        },
      ]),
    ).toEqual([]);
  });
});
