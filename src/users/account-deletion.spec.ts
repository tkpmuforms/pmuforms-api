import { BadRequestException, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Model } from 'mongoose';
import {
  AppointmentSchema,
  ClientMessageSchema,
  ComplianceDocumentSchema,
  CustomerSchema,
  FilledFormSchema,
  FormLinkSchema,
  FormTemplateSchema,
  IntegrationSchema,
  InventoryBatchSchema,
  InventorySettingsSchema,
  ManufacturerSchema,
  PaymentRequestSchema,
  ProductCategorySchema,
  ProductSchema,
  ProductUsageSchema,
  RelationshipSchema,
  ReminderSchema,
  ServiceSchema,
  SupplierSchema,
  TeamMemberSchema,
  UserSchema,
} from 'src/database/schema';
import {
  ACCOUNT_OWNED,
  AccountDeletionService,
  LOCAL_DELETE_REFUSED,
} from './account-deletion.service';
import { ACCOUNT_DELETING_EVENT } from './account-events';
import { UsersController } from './users.controller';

jest.setTimeout(120_000);

const BUCKET = 'pmu-test.appspot.com';
const url = (path: string) =>
  `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(
    path,
  )}?alt=media&token=abc`;

const SCHEMAS: Record<string, mongoose.Schema> = {
  users: UserSchema,
  customers: CustomerSchema,
  relationships: RelationshipSchema,
  services: ServiceSchema,
  appointments: AppointmentSchema,
  'form-templates': FormTemplateSchema,
  'filled-forms': FilledFormSchema,
  reminders: ReminderSchema,
  integrations: IntegrationSchema,
  'form-links': FormLinkSchema,
  'client-messages': ClientMessageSchema,
  'product-categories': ProductCategorySchema,
  manufacturers: ManufacturerSchema,
  suppliers: SupplierSchema,
  products: ProductSchema,
  'inventory-batches': InventoryBatchSchema,
  'product-usages': ProductUsageSchema,
  'inventory-settings': InventorySettingsSchema,
  'compliance-documents': ComplianceDocumentSchema,
  'payment-requests': PaymentRequestSchema,
  'team-members': TeamMemberSchema,
};

describe('deleting an account', () => {
  let mongod: MongoMemoryServer;
  let conn: mongoose.Connection;
  const m = (name: string) => conn.model(name) as Model<any>;
  const raw = (name: string) => m(name).collection;
  let deletedUrls: string[];
  let deletedPaths: string[];
  let order: string[];
  const firebase = {
    deleteFilesByUrl: jest.fn(async (urls: Iterable<unknown>) => {
      const list = [...urls].filter((u): u is string => typeof u === 'string');
      deletedUrls.push(...list);
      return list.length;
    }),
    deleteFileFromBucket: jest.fn(async (path: string) => {
      deletedPaths.push(path);
    }),
    deleteUser: jest.fn(async (uid: string) => void uid),
  };
  const stripe = {
    cancelAllSubscriptionsNow: jest.fn(async () => {
      order.push('stripe');
      return [];
    }),
  };
  const events = {
    emitAsync: jest.fn(async () => {
      order.push('event');
      return [];
    }),
  };
  let apiUrl = 'https://admin.pmuforms.com';
  const config = { get: jest.fn(() => apiUrl) };
  let service: AccountDeletionService;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    // unique indexes aren't what's tested; seeded docs only carry owner ids
    conn = await mongoose
      .createConnection(mongod.getUri(), { autoIndex: false })
      .asPromise();
    Object.entries(SCHEMAS).forEach(([name, schema]) =>
      conn.model(name, schema),
    );
    service = new AccountDeletionService(
      conn,
      firebase as never,
      stripe as never,
      events as never,
      config as never,
    );
  });

  beforeEach(async () => {
    apiUrl = 'https://admin.pmuforms.com';
    deletedUrls = [];
    deletedPaths = [];
    order = [];
    jest.clearAllMocks();
    await Promise.all(
      Object.keys(SCHEMAS).map((name) => raw(name).deleteMany({})),
    );
    await raw('users').insertMany([
      {
        userId: 'a1',
        email: 'a1@x.com',
        stripeCustomerId: 'cus_1',
        stripeSubscriptionId: 'sub_1',
        signature_url: url('signatures/artists/a1.png'),
      },
      { userId: 'a2', email: 'a2@x.com', stripeCustomerId: 'cus_2' },
    ]);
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

  it('is only possible for your own account', () => {
    const handler = UsersController.prototype.deleteMyAccount;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('/delete-me');
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.DELETE,
    );
    // no route takes another artist's id
    const routes = Object.getOwnPropertyNames(UsersController.prototype)
      .map((k) => (UsersController.prototype as any)[k])
      .filter(
        (fn) =>
          typeof fn === 'function' &&
          Reflect.getMetadata(METHOD_METADATA, fn) === RequestMethod.DELETE,
      );
    expect(routes).toEqual([handler]);
  });

  it.each([
    'http://localhost:3003',
    'http://127.0.0.1:3333',
    'http://studio.local:3000',
    '',
  ])(
    'is refused on a local server (%s), which shares Firebase and Stripe with production',
    async (local) => {
      apiUrl = local;
      await raw('appointments').insertOne({ id: 'ap1', artistId: 'a1' });

      await expect(service.deleteAccount('a1')).rejects.toThrow(
        LOCAL_DELETE_REFUSED,
      );
      expect(stripe.cancelAllSubscriptionsNow).not.toHaveBeenCalled();
      expect(events.emitAsync).not.toHaveBeenCalled();
      expect(firebase.deleteUser).not.toHaveBeenCalled();
      expect(firebase.deleteFilesByUrl).not.toHaveBeenCalled();
      expect(await m('users').countDocuments({ userId: 'a1' })).toBe(1);
      expect(await m('appointments').countDocuments()).toBe(1);
    },
  );

  it('stops billing and lets go of Square before anything is deleted', async () => {
    await service.deleteAccount('a1');

    expect(stripe.cancelAllSubscriptionsNow).toHaveBeenCalledWith({
      customerId: 'cus_1',
      subscriptionId: 'sub_1',
    });
    expect(events.emitAsync).toHaveBeenCalledWith(ACCOUNT_DELETING_EVENT, {
      artistId: 'a1',
    });
    expect(order).toEqual(['stripe', 'event']);
  });

  it('deletes nothing when the subscription cannot be cancelled', async () => {
    stripe.cancelAllSubscriptionsNow.mockRejectedValueOnce(new Error('down'));
    await raw('appointments').insertOne({ id: 'ap1', artistId: 'a1' });

    await expect(service.deleteAccount('a1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(await m('users').countDocuments({ userId: 'a1' })).toBe(1);
    expect(await m('appointments').countDocuments()).toBe(1);
    expect(firebase.deleteUser).not.toHaveBeenCalled();
  });

  it("deletes everything the account owns and leaves other artists' data alone", async () => {
    for (const { model, field } of ACCOUNT_OWNED) {
      await raw(model).insertMany([
        { id: `${model}-mine`, [field]: 'a1' },
        { id: `${model}-theirs`, [field]: 'a2' },
      ]);
    }
    // a built-in service has no owner
    await raw('services').insertOne({ id: 1, service: 'Microblading' });

    await service.deleteAccount('a1');

    for (const { model, field } of ACCOUNT_OWNED) {
      expect(await m(model).countDocuments({ [field]: 'a1' })).toBe(0);
      expect(await m(model).countDocuments({ [field]: 'a2' })).toBe(1);
    }
    expect(await m('services').countDocuments({ id: 1 })).toBe(1);
    expect(await m('users').find().distinct('userId')).toEqual(['a2']);
    expect(firebase.deleteUser).toHaveBeenCalledWith('a1');
  });

  it('deletes every stored file its records link to', async () => {
    await raw('appointments').insertOne({
      id: 'ap1',
      artistId: 'a1',
      signature_url: url('6signatures/a1/ap1/s.png'),
    });
    await raw('filled-forms').insertOne({
      artistId: 'a1',
      data: { sections: [{ value: url('images/c1/form.jpg') }] },
    });
    await raw('client-messages').insertOne({
      id: 'm1',
      artistId: 'a1',
      photoUrls: [url('healing-photos/c1/h.jpg')],
    });
    await raw('compliance-documents').insertOne({
      id: 'd1',
      artistId: 'a1',
      file: {
        path: 'compliance/a1/sds.pdf',
        name: 'sds.pdf',
        contentType: 'application/pdf',
        size: 10,
      },
    });

    await service.deleteAccount('a1');

    expect(deletedUrls.sort()).toEqual(
      [
        url('signatures/artists/a1.png'),
        url('6signatures/a1/ap1/s.png'),
        url('images/c1/form.jpg'),
        url('healing-photos/c1/h.jpg'),
      ].sort(),
    );
    expect(deletedPaths).toEqual(['compliance/a1/sds.pdf']);
  });

  it("deletes clients only this artist had, and only this artist's notes on shared clients", async () => {
    await raw('customers').insertMany([
      {
        id: 'only-mine',
        name: 'A',
        notes: [note('n1', 'a1', url('images/a1/n1.jpg'))],
      },
      {
        id: 'shared',
        name: 'B',
        notes: [note('n2', 'a1', url('images/a1/n2.jpg')), note('n3', 'a2')],
      },
      // added by the artist, so no login of their own
      { id: '0f8fad5b-d9cb-469f-a165-70867728950e', name: 'C' },
    ]);
    await raw('relationships').insertMany([
      { artistId: 'a1', customerId: 'only-mine' },
      { artistId: 'a1', customerId: 'shared' },
      { artistId: 'a2', customerId: 'shared' },
      { artistId: 'a1', customerId: '0f8fad5b-d9cb-469f-a165-70867728950e' },
    ]);

    await service.deleteAccount('a1');

    expect(await m('customers').find().distinct('id')).toEqual(['shared']);
    const shared = await m('customers').findOne({ id: 'shared' }).lean<any>();
    expect(shared.notes.map((n: { id: string }) => n.id)).toEqual(['n3']);
    expect(await m('relationships').find().lean()).toEqual([
      expect.objectContaining({ artistId: 'a2', customerId: 'shared' }),
    ]);
    expect(deletedUrls).toEqual(
      expect.arrayContaining([
        url('images/a1/n1.jpg'),
        url('images/a1/n2.jpg'),
      ]),
    );
    const logins = firebase.deleteUser.mock.calls.map((c) => c[0]);
    expect(logins.sort()).toEqual(['a1', 'only-mine']);
  });

  it("deletes the team's logins, but never a login that is someone else's account", async () => {
    await raw('team-members').insertMany([
      { id: 't1', ownerId: 'a1', email: 't1@x.com', memberUid: 'uid-t1' },
      { id: 't2', ownerId: 'a1', email: 't2@x.com' }, // still invited
    ]);
    // a client who is also an artist
    await raw('customers').insertOne({ id: 'a2', name: 'Artist Two' });
    await raw('relationships').insertOne({ artistId: 'a1', customerId: 'a2' });

    await service.deleteAccount('a1');

    const logins = firebase.deleteUser.mock.calls.map((c) => c[0]);
    expect(logins.sort()).toEqual(['a1', 'uid-t1']);
  });
});
