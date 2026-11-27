import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Model } from 'mongoose';
import { CustomersService } from 'src/customers/customers.service';
import {
  AppointmentSchema,
  ClientMessageSchema,
  CustomerDocument,
  CustomerSchema,
  FilledFormSchema,
  RelationshipSchema,
  UserSchema,
} from 'src/database/schema';
import { collectStorageUrls, storageObjectFromUrl } from './storage-urls';

jest.setTimeout(120_000);

const BUCKET = 'pmu-test.appspot.com';
const url = (path: string) =>
  `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(
    path,
  )}?alt=media&token=abc`;

describe('download links', () => {
  const ours = new Set([BUCKET]);

  it('give back the stored path, decoded', () => {
    expect(storageObjectFromUrl(url('images/a1/photo one.jpg'), ours)).toEqual({
      bucket: BUCKET,
      path: 'images/a1/photo one.jpg',
    });
  });

  it("ignore anything that isn't one of our links", () => {
    for (const bad of [
      undefined,
      '',
      'https://example.com/images/a1/x.jpg',
      url('images/a1/x.jpg').replace(BUCKET, 'someone-else.appspot.com'),
      url('../secrets/x'),
    ]) {
      expect(storageObjectFromUrl(bad, ours)).toBeNull();
    }
  });

  it('are found anywhere inside form answers', () => {
    const found = collectStorageUrls({
      name: 'Jane',
      sections: [
        { photo: url('images/c1/a.jpg') },
        [url('6signatures/x/y.png')],
      ],
      at: new Date(),
    });
    expect([...found]).toEqual([
      url('images/c1/a.jpg'),
      url('6signatures/x/y.png'),
    ]);
  });
});

describe('deleting records deletes their stored files', () => {
  let mongod: MongoMemoryServer;
  let conn: mongoose.Connection;
  let customers: Model<CustomerDocument>;
  let models: Record<string, Model<any>>;
  let deletedUrls: string[];
  const firebase = {
    deleteFilesByUrl: jest.fn(async (urls: Iterable<unknown>) => {
      const list = [...urls].filter((u): u is string => typeof u === 'string');
      deletedUrls.push(...list);
      return list.length;
    }),
    deleteUser: jest.fn(),
  };
  let customersService: CustomersService;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    conn = await mongoose.createConnection(mongod.getUri()).asPromise();
    models = {
      relationships: conn.model('relationships', RelationshipSchema),
      users: conn.model('users', UserSchema),
      customers: conn.model('customers', CustomerSchema),
      appointments: conn.model('appointments', AppointmentSchema),
      filledForms: conn.model('filled-forms', FilledFormSchema),
      clientMessages: conn.model('client-messages', ClientMessageSchema),
    };
    customers = models.customers as never;
    customersService = new CustomersService(
      firebase as never,
      models.relationships as never,
      models.users as never,
      customers,
      models.appointments as never,
      models.filledForms as never,
      {
        assertCanAddClient: async () => undefined,
        assertCanAddAppointment: async () => undefined,
        afterClientAdded: async () => undefined,
        afterAppointmentAdded: async () => undefined,
      } as never,
    );
  });

  beforeEach(async () => {
    deletedUrls = [];
    jest.clearAllMocks();
    await Promise.all(
      Object.values(models).map((m) => m.collection.deleteMany({})),
    );
  });

  afterAll(async () => {
    await conn?.close();
    await mongod?.stop();
  });

  const note = (id: string, artistId: string, imageUrl?: string) => ({
    id,
    artistId,
    note: 'n',
    date: new Date(),
    ...(imageUrl ? { imageUrl } : {}),
  });

  const clientOf = async (
    artists: string[],
    notes: unknown[] = [],
    extra = {},
  ) => {
    await customers.collection.insertOne({
      id: 'c1',
      name: 'Jane',
      notes,
      ...extra,
    });
    await models.relationships.collection.insertMany(
      artists.map((artistId) => ({ artistId, customerId: 'c1' })),
    );
  };

  it('deleting a note deletes its photo', async () => {
    await clientOf(['a1'], [note('n1', 'a1', url('images/a1/n1.jpg'))]);
    await customersService.deleteCustomerNote('a1', 'c1', 'n1');
    expect(deletedUrls).toEqual([url('images/a1/n1.jpg')]);
  });

  it("replacing a note's photo deletes the old one", async () => {
    await clientOf(['a1'], [note('n1', 'a1', url('images/a1/old.jpg'))]);
    await customersService.editCustomerNote('a1', 'c1', 'n1', {
      imageUrl: url('images/a1/new.jpg'),
    } as never);
    expect(deletedUrls).toEqual([url('images/a1/old.jpg')]);

    deletedUrls = [];
    await customersService.editCustomerNote('a1', 'c1', 'n1', {
      note: 'just the text',
    } as never);
    expect(deletedUrls).toEqual([]);

    // the app sends the same photo back as a different (unsigned) link
    deletedUrls = [];
    await customersService.editCustomerNote('a1', 'c1', 'n1', {
      note: 'text again',
      imageUrl: url('images/a1/new.jpg').replace('&token=abc', ''),
    } as never);
    expect(deletedUrls).toEqual([]);
  });

  it('deleting a client deletes their record and every file it links to', async () => {
    await clientOf(['a1'], [note('n1', 'a1', url('images/a1/n1.jpg'))], {
      signature_url: url('signatures/c1.png'),
      info: { avatar_url: url('dps/me.jpg') },
    });
    await customersService.deleteCustomer('a1', 'c1');

    expect(await customers.findOne({ id: 'c1' })).toBeNull();
    expect(deletedUrls.sort()).toEqual(
      [
        url('dps/me.jpg'),
        url('images/a1/n1.jpg'),
        url('signatures/c1.png'),
      ].sort(),
    );
  });

  it("a client shared with another artist keeps everything but this artist's notes", async () => {
    await clientOf(
      ['a1', 'a2'],
      [
        note('n1', 'a1', url('images/a1/n1.jpg')),
        note('n2', 'a2', url('images/a2/n2.jpg')),
      ],
      { signature_url: url('signatures/c1.png') },
    );
    await customersService.deleteCustomer('a1', 'c1');

    const left = await customers.findOne({ id: 'c1' }).lean();
    expect(left?.notes.map((n) => n.id)).toEqual(['n2']);
    expect(left?.signature_url).toBe(url('signatures/c1.png'));
    expect(deletedUrls).toEqual([url('images/a1/n1.jpg')]);
    // and their own login is left alone
    expect(firebase.deleteUser).not.toHaveBeenCalled();
  });
});
