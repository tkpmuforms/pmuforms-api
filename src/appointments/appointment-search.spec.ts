import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Model } from 'mongoose';
import {
  AppointmentDocument,
  AppointmentSchema,
  CustomerDocument,
  CustomerSchema,
  ServiceDocument,
  ServiceSchema,
} from 'src/database/schema';
import { artistAppointmentsFilter, literalPattern } from './appointment-search';
import { ArtistAppointmentsQueryDto } from './dto';

jest.setTimeout(120_000);

describe('searching and filtering an artist’s appointments', () => {
  let mongod: MongoMemoryServer;
  let conn: mongoose.Connection;
  let appointments: Model<AppointmentDocument>;
  let customers: Model<CustomerDocument>;
  let services: Model<ServiceDocument>;

  const find = async (
    options: Parameters<typeof artistAppointmentsFilter>[1],
    artistId = 'artist-1',
  ) => {
    const filter = await artistAppointmentsFilter(artistId, options, {
      appointments,
      customers,
      services,
    });
    const found = await appointments.find(filter).sort({ date: 1 }).lean();
    return found.map((a) => a.id);
  };

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    conn = await mongoose.createConnection(mongod.getUri()).asPromise();
    appointments = conn.model('appointments', AppointmentSchema) as never;
    customers = conn.model('customers', CustomerSchema) as never;
    services = conn.model('services', ServiceSchema) as never;

    await services.insertMany([
      { id: 1, service: 'Microblading' },
      { id: 2, service: 'Lip Blush' },
      { id: 100001, service: 'Freckles', artistId: 'artist-1' },
      // another artist's own service with a matching name
      { id: 100002, service: 'Freckle Touch-Up', artistId: 'artist-2' },
    ]);
    await customers.insertMany([
      {
        id: 'c-ada',
        email: 'ada@example.com',
        info: { client_name: 'Ada Obi' },
      },
      {
        id: 'c-bea',
        email: 'bea@example.com',
        info: { client_name: 'Bea (VIP) Lee' },
      },
      // only artist-2's client
      {
        id: 'c-ada2',
        email: 'other@example.com',
        info: { client_name: 'Ada Stone' },
      },
    ]);
    const day = (d: string) => new Date(`2026-${d}T10:00:00.000Z`);
    await appointments.insertMany([
      {
        id: 'a1',
        artistId: 'artist-1',
        customerId: 'c-ada',
        services: [1],
        date: day('11-01'),
      },
      {
        id: 'a2',
        artistId: 'artist-1',
        customerId: 'c-bea',
        services: [2],
        date: day('11-20'),
        signed: true,
      },
      {
        id: 'a3',
        artistId: 'artist-1',
        customerId: 'c-bea',
        services: [100001],
        date: day('12-05'),
        signed: true,
        completedAt: day('12-05'),
      },
      {
        id: 'a4',
        artistId: 'artist-1',
        customerId: 'c-ada',
        services: [2],
        date: day('12-10'),
        deleted: true,
      },
      {
        id: 'b1',
        artistId: 'artist-2',
        customerId: 'c-ada2',
        services: [100002],
        date: day('11-02'),
      },
    ]);
  });

  afterAll(async () => {
    await conn?.close();
    await mongod?.stop();
  });

  it('lists only the artist’s own, undeleted appointments', async () => {
    expect(await find({})).toEqual(['a1', 'a2', 'a3']);
  });

  it('finds appointments by client name or email, ignoring case', async () => {
    expect(await find({ search: 'ada' })).toEqual(['a1']);
    expect(await find({ search: 'BEA@EXAMPLE' })).toEqual(['a2', 'a3']);
    // another artist's client with the same name stays out
    expect(await find({ search: 'Stone' })).toEqual([]);
  });

  it('finds appointments by service name, including the artist’s own', async () => {
    expect(await find({ search: 'lip' })).toEqual(['a2']);
    expect(await find({ search: 'freckles' })).toEqual(['a3']);
    expect(await find({ search: 'Touch-Up' })).toEqual([]);
  });

  it('treats typed symbols as text', async () => {
    expect(await find({ search: '(VIP)' })).toEqual(['a2', 'a3']);
    expect(await find({ search: '.*' })).toEqual([]);
    expect(literalPattern(' a+b ').test('A+B')).toBe(true);
  });

  it('filters by forms status', async () => {
    expect(await find({ status: 'pending' })).toEqual(['a1']);
    expect(await find({ status: 'signed' })).toEqual(['a2']);
    expect(await find({ status: 'completed' })).toEqual(['a3']);
  });

  it('filters by service and date, and combines with search', async () => {
    expect(await find({ service: 2 })).toEqual(['a2']);
    const today = new Date('2026-11-20T00:00:00.000Z');
    expect(await find({ from: today })).toEqual(['a2', 'a3']);
    expect(await find({ to: today })).toEqual(['a1']);
    expect(
      await find({ search: 'bea', from: today, status: 'signed' }),
    ).toEqual(['a2']);
  });

  it('sends each client’s name with the list', async () => {
    const [first] = await appointments
      .find({ id: 'a1' })
      .populate('customer', 'id info.client_name info.avatar_url');
    const json = first.toJSON() as any;
    expect(json.customer.info.client_name).toBe('Ada Obi');
    expect(json.customer.email).toBeUndefined();
  });

  it('checks the query the apps send', async () => {
    const ok = plainToInstance(ArtistAppointmentsQueryDto, {
      page: '2',
      perPage: '12',
      search: 'ada',
      status: 'signed',
      service: '100001',
      from: '2026-11-20T00:00:00.000Z',
      sort: 'asc',
    });
    expect(await validate(ok)).toHaveLength(0);
    expect(ok.perPage).toBe(12);
    expect(ok.service).toBe(100001);

    const bad = plainToInstance(ArtistAppointmentsQueryDto, {
      status: 'everything',
      perPage: '5000',
      sort: 'sideways',
    });
    const errors = (await validate(bad)).map((e) => e.property).sort();
    expect(errors).toEqual(['perPage', 'sort', 'status']);
  });
});
