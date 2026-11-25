import type Stripe from 'stripe';
import type { AppConfigService } from 'src/config/config.service';
import type { UserDocument } from 'src/database/schema';
import { StripeService } from './stripe.service';

const customer = (
  id: string,
  created: number,
  metadata: Record<string, string> = {},
) => ({ id, created, metadata }) as unknown as Stripe.Customer;

const artist = (over: Partial<UserDocument> = {}) =>
  ({
    userId: 'artist-1',
    email: 'Glow@Example.com',
    businessName: 'Glow',
    ...over,
  }) as UserDocument;

const setup = (byEmail: Record<string, Stripe.Customer[]>) => {
  const client = {
    customers: {
      list: jest.fn(async ({ email }: { email: string }) => ({
        data: byEmail[email] ?? [],
      })),
      create: jest.fn(async () => customer('cus_new', 999)),
      update: jest.fn(async () => ({})),
    },
  };
  const service = new StripeService(
    client as unknown as Stripe,
    {} as AppConfigService,
  );
  return { client, service };
};

describe('finding or creating the Stripe customer', () => {
  it('reuses a customer with the same email instead of creating one', async () => {
    const { client, service } = setup({
      'glow@example.com': [customer('cus_old', 100)],
    });
    const result = await service.findOrCreateCustomer(artist());

    expect(result.id).toBe('cus_old');
    expect(client.customers.create).not.toHaveBeenCalled();
    // checks the email as typed and in lower case
    expect(client.customers.list).toHaveBeenCalledWith({
      email: 'Glow@Example.com',
      limit: 20,
    });
    expect(client.customers.list).toHaveBeenCalledWith({
      email: 'glow@example.com',
      limit: 20,
    });
    // tagged with the artist, so it's found first next time
    expect(client.customers.update).toHaveBeenCalledWith('cus_old', {
      metadata: { userId: 'artist-1' },
    });
  });

  it("prefers the artist's own customer, then the oldest", async () => {
    const { client, service } = setup({
      'glow@example.com': [
        customer('cus_oldest', 100),
        customer('cus_mine', 300, { userId: 'artist-1' }),
        customer('cus_middle', 200),
      ],
    });
    expect((await service.findOrCreateCustomer(artist())).id).toBe('cus_mine');
    expect(client.customers.update).not.toHaveBeenCalled();

    const other = setup({
      'glow@example.com': [customer('cus_b', 200), customer('cus_a', 100)],
    });
    expect((await other.service.findOrCreateCustomer(artist())).id).toBe(
      'cus_a',
    );
  });

  it('skips customers another artist already uses', async () => {
    const { client, service } = setup({
      'glow@example.com': [customer('cus_taken', 100)],
    });
    const result = await service.findOrCreateCustomer(
      artist(),
      async (id) => id === 'cus_taken',
    );
    expect(result.id).toBe('cus_new');
    expect(client.customers.create).toHaveBeenCalledTimes(1);
  });

  it('creates one when nobody has the email', async () => {
    const { client, service } = setup({});
    expect((await service.findOrCreateCustomer(artist())).id).toBe('cus_new');
    expect(client.customers.create).toHaveBeenCalledWith(
      {
        email: 'Glow@Example.com',
        name: 'Glow',
        metadata: { userId: 'artist-1' },
      },
      { idempotencyKey: 'create_stripe_customer_artist-1' },
    );
  });

  it('still creates one when the lookup fails', async () => {
    const { client, service } = setup({});
    client.customers.list.mockRejectedValue(new Error('Stripe is down'));
    expect((await service.findOrCreateCustomer(artist())).id).toBe('cus_new');
  });
});
