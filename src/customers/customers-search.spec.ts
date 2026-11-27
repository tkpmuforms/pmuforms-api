import { CustomersService } from './customers.service';

const now = Date.now();
const day = 86400000;

const rows = [
  {
    customerId: 'bea',
    sortName: 'bea lee',
    addedAt: new Date(now - 400 * day),
  },
  {
    customerId: 'ada',
    sortName: 'ada obi',
    addedAt: new Date(now - 300 * day),
  },
  // saved twice; shown once
  {
    customerId: 'ada',
    sortName: 'ada obi',
    addedAt: new Date(now - 300 * day),
  },
  { customerId: 'eve', sortName: 'eve gray', addedAt: new Date(now - 5 * day) },
];
const appointments = [
  {
    customerId: 'ada',
    date: new Date(now + 7 * day),
    services: [1],
    signed: false,
  },
  {
    customerId: 'bea',
    date: new Date(now - 200 * day),
    services: [2],
    signed: true,
  },
];

const setup = () => {
  const relationshipModel = { aggregate: jest.fn().mockResolvedValue(rows) };
  const appointmentModel = {
    find: jest.fn((filter: { customerId?: { $in: string[] } }) => ({
      lean: () =>
        Promise.resolve(
          appointments.filter(
            (a) =>
              !filter.customerId ||
              filter.customerId.$in.includes(a.customerId),
          ),
        ),
    })),
  };
  const customerModel = {
    find: jest.fn((filter: { id: { $in: string[] } }) => ({
      lean: () =>
        Promise.resolve(
          // the database returns them in any order
          [...filter.id.$in]
            .reverse()
            .map((id) => ({ id, email: `${id}@x.com` })),
        ),
    })),
  };
  const service = new CustomersService(
    {} as never,
    relationshipModel as never,
    {} as never,
    customerModel as never,
    appointmentModel as never,
    {} as never,
    {
      assertCanAddClient: async () => undefined,
      assertCanAddAppointment: async () => undefined,
      afterClientAdded: async () => undefined,
      afterAppointmentAdded: async () => undefined,
    } as never,
  );
  return { service, relationshipModel, appointmentModel, customerModel };
};

describe('searching the artist’s clients', () => {
  it('pages by name and adds each client’s appointment summary', async () => {
    const { service, appointmentModel } = setup();
    const { metadata, customers } = await service.searchMyCustomers(
      'artist-1',
      {
        page: 1,
        limit: 2,
        name: undefined,
      },
    );

    expect(metadata.total).toBe(3);
    expect(customers.map((c) => c.id)).toEqual(['ada', 'bea']);
    expect(customers[0].summary).toMatchObject({
      appointmentCount: 1,
      formsPending: true,
      lastVisit: null,
    });
    // with no filter, only this page's appointments are read
    expect(appointmentModel.find).toHaveBeenCalledTimes(1);
    expect(appointmentModel.find.mock.calls[0][0]).toMatchObject({
      artistId: 'artist-1',
      customerId: { $in: ['ada', 'bea'] },
    });
  });

  it('filters on appointments across all clients', async () => {
    const { service } = setup();
    const upcoming = await service.searchMyCustomers('artist-1', {
      name: undefined,
      activity: 'upcoming',
    });
    expect(upcoming.customers.map((c) => c.id)).toEqual(['ada']);

    const lapsed = await service.searchMyCustomers('artist-1', {
      name: undefined,
      activity: 'lapsed',
    });
    expect(lapsed.customers.map((c) => c.id)).toEqual(['bea']);

    const never = await service.searchMyCustomers('artist-1', {
      name: undefined,
      activity: 'never',
    });
    expect(never.customers.map((c) => c.id)).toEqual(['eve']);
    expect(never.customers[0].summary.appointmentCount).toBe(0);
  });

  it('searches the typed text literally', async () => {
    const { service, relationshipModel } = setup();
    await service.searchMyCustomers('artist-1', { name: ' (555) 0100 ' });
    const pipeline = relationshipModel.aggregate.mock.calls[0][0];
    const match = pipeline.find((stage: any) => stage.$match?.$or);
    const pattern: RegExp = match.$match.$or[0]['customer.info.client_name'];
    expect(pattern.test('call (555) 0100 today')).toBe(true);
    expect(pattern.test('555 0100')).toBe(false);
  });
});
