import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Model } from 'mongoose';
import {
  AppointmentDocument,
  AppointmentSchema,
  RelationshipDocument,
  RelationshipSchema,
  UserDocument,
  UserSchema,
} from 'src/database/schema';
import { PlanLimitsService } from './plan-limits.service';
import {
  monthOf,
  NotTakingBookingsException,
  planFor,
  PlanLimitException,
} from './plan-limits';

jest.setTimeout(120_000);

const STARTER = 'price_starter';
const PRO = 'price_month';
const ZONE = 'America/Chicago';

describe('Starter plan limits', () => {
  let mongod: MongoMemoryServer;
  let conn: mongoose.Connection;
  let users: Model<UserDocument>;
  let relationships: Model<RelationshipDocument>;
  let appointments: Model<AppointmentDocument>;
  let sent: Array<{ to: string; subject: string; message: string }>;
  let limits: PlanLimitsService;
  let n = 0;

  const config = {
    get: (key: string) =>
      ({
        STRIPE_STARTER_PRICE_ID: STARTER,
        ARTIST_APP_URL: 'https://app.test/',
      })[key],
  };

  const newArtist = (priceId = STARTER, active = true) => {
    const id = `artist-${++n}`;
    return users.create({
      userId: id,
      email: `${id}@studio.com`,
      businessName: `Studio ${n}`,
      businessUri: `studio-${n}`,
      stripeSubscriptionActive: active,
      activeStripePriceId: priceId,
    });
  };

  const addClients = (artistId: string, count: number) =>
    relationships.insertMany(
      Array.from({ length: count }, (_, i) => ({
        artistId,
        customerId: `${artistId}-client-${i}-${Math.random()}`,
      })),
    );

  /** noon on a day, in Chicago */
  const day = (iso: string) => new Date(`${iso}T18:00:00Z`);

  const addAppointments = (
    artistId: string,
    dates: Date[],
    extra: Record<string, unknown> = {},
  ) =>
    appointments.insertMany(
      dates.map((date, i) => ({
        id: `${artistId}-appt-${i}-${Math.random()}`,
        artistId,
        customerId: 'c',
        date,
        timeZone: ZONE,
        ...extra,
      })),
    );

  /** lets the fire-and-forget emails finish */
  const settle = () => new Promise((r) => setTimeout(r, 50));

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    conn = await mongoose.createConnection(mongod.getUri()).asPromise();
    users = conn.model('users', UserSchema) as never;
    relationships = conn.model('relationships', RelationshipSchema) as never;
    appointments = conn.model('appointments', AppointmentSchema) as never;
    await users.init();
    await users.collection.dropIndexes();
  });

  afterAll(async () => {
    await conn?.close();
    await mongod?.stop();
  });

  beforeEach(() => {
    sent = [];
    limits = new PlanLimitsService(
      users,
      relationships,
      appointments,
      config as never,
      {
        sendEmail: async (e: {
          to: string;
          subject: string;
          message: string;
        }) => {
          sent.push(e);
        },
      } as never,
    );
  });

  it('knows the plan from the App Store product', () => {
    const starter = 'com.pmuforms.mobile.starter_monthly';
    expect(
      planFor({ appStorePurchaseActive: true, appStoreProductId: starter }),
    ).toBe('starter');
    for (const pro of [
      'com.pmuforms.mobile.monthly',
      'com.pmuforms.mobile.yearly',
      'monthly_full_access',
      'pmu.forms.yearly',
    ]) {
      expect(
        planFor({ appStorePurchaseActive: true, appStoreProductId: pro }),
      ).toBe('pro');
    }
    // an expired App Store Starter is no plan
    expect(
      planFor({ appStorePurchaseActive: false, appStoreProductId: starter }),
    ).toBe('none');
    // paying both ways: the better plan wins
    expect(
      planFor(
        {
          appStorePurchaseActive: true,
          appStoreProductId: starter,
          stripeSubscriptionActive: true,
          activeStripePriceId: PRO,
        },
        STARTER,
      ),
    ).toBe('pro');
    expect(
      planFor(
        {
          appStorePurchaseActive: true,
          appStoreProductId: 'com.pmuforms.mobile.yearly',
          stripeSubscriptionActive: true,
          activeStripePriceId: STARTER,
        },
        STARTER,
      ),
    ).toBe('pro');
  });

  it('knows the plan from the Stripe price', () => {
    expect(
      planFor(
        { stripeSubscriptionActive: true, activeStripePriceId: STARTER },
        STARTER,
      ),
    ).toBe('starter');
    expect(
      planFor(
        { stripeSubscriptionActive: true, activeStripePriceId: PRO },
        STARTER,
      ),
    ).toBe('pro');
    expect(
      planFor(
        { stripeSubscriptionActive: false, activeStripePriceId: STARTER },
        STARTER,
      ),
    ).toBe('none');
    // older App Store products are Pro; without a Starter price nobody is Starter
    expect(
      planFor(
        { appStorePurchaseActive: true, activeStripePriceId: STARTER },
        STARTER,
      ),
    ).toBe('pro');
    expect(
      planFor(
        { stripeSubscriptionActive: true, activeStripePriceId: STARTER },
        undefined,
      ),
    ).toBe('pro');
  });

  it('counts months in the local time zone', () => {
    // 9pm Nov 30 in Chicago is already December in UTC
    const lateNov = new Date('2026-12-01T03:00:00Z');
    expect(monthOf(lateNov, ZONE).key).toBe('2026-11');
    expect(monthOf(lateNov, 'UTC').key).toBe('2026-12');
    expect(monthOf(lateNov, 'Not/AZone').key).toBe('2026-12');
  });

  describe('10 clients', () => {
    it("stops the artist's 11th client with an upgrade message", async () => {
      const artist = await newArtist();
      await addClients(artist.userId, 9);
      await expect(
        limits.assertCanAddClient(artist, { source: 'artist' }),
      ).resolves.toBeUndefined();

      await addClients(artist.userId, 1);
      const error = await limits
        .assertCanAddClient(artist, { source: 'artist' })
        .catch((e) => e);
      expect(error).toBeInstanceOf(PlanLimitException);
      expect(error.getResponse()).toMatchObject({
        code: 'STARTER_CLIENT_LIMIT',
        limit: 10,
        message: expect.stringContaining('10-client limit'),
      });
      // the artist saw it on screen: no email
      expect(sent).toHaveLength(0);
    });

    it('skips a Square booking from a new client and emails the artist', async () => {
      const artist = await newArtist();
      await addClients(artist.userId, 10);
      await expect(
        limits.assertCanAddClient(artist, {
          source: 'square',
          clientName: 'Jane Doe',
          clientEmail: 'jane@mail.com',
          appointmentDate: day('2026-12-10'),
        }),
      ).rejects.toBeInstanceOf(PlanLimitException);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        to: artist.email,
        subject: "A booking from Square wasn't added: Starter limit reached",
      });
      expect(sent[0].message).toContain('Jane Doe');
      expect(sent[0].message).toContain('https://app.test/profile/payment');
    });

    it('turns a client booking online away politely, emailing the artist once a day', async () => {
      const artist = await newArtist();
      await addClients(artist.userId, 10);
      const tryOnline = () =>
        limits.assertCanAddClient(artist, {
          source: 'online',
          clientName: 'Kim',
          clientEmail: 'kim@mail.com',
        });
      const error = await tryOnline().catch((e) => e);
      expect(error).toBeInstanceOf(NotTakingBookingsException);
      expect(error.getResponse()).toEqual({
        statusCode: 403,
        code: 'ARTIST_NOT_TAKING_BOOKINGS',
        message:
          "This artist isn't taking new online bookings right now. Please contact them directly.",
      });
      await tryOnline().catch(() => undefined);
      expect(sent).toHaveLength(1);
      expect(sent[0].subject).toContain('your form link');
    });

    it("doesn't limit Pro", async () => {
      const artist = await newArtist(PRO);
      await addClients(artist.userId, 40);
      await expect(
        limits.assertCanAddClient(artist, { source: 'square' }),
      ).resolves.toBeUndefined();
      expect(sent).toHaveLength(0);
    });

    it('warns at 8 and tells them at 10, once each, and again after deleting', async () => {
      const artist = await newArtist();
      await addClients(artist.userId, 8);
      await limits.afterClientAdded(artist);
      await limits.afterClientAdded(artist);
      expect(sent.map((e) => e.subject)).toEqual([
        'You have room for 2 more clients',
      ]);

      await addClients(artist.userId, 2);
      await limits.afterClientAdded(artist);
      expect(sent[1].subject).toBe("You've reached 10 clients on Starter");

      // they delete some, then fill up again
      await relationships.deleteMany({ artistId: artist.userId });
      await addClients(artist.userId, 5);
      await limits.afterClientAdded(artist);
      await addClients(artist.userId, 3);
      await limits.afterClientAdded(artist);
      expect(sent).toHaveLength(3);
      expect(sent[2].subject).toBe('You have room for 2 more clients');
    });
  });

  describe('5 appointments a month', () => {
    it('counts by the appointment date, per calendar month, skipping deleted ones', async () => {
      const artist = await newArtist();
      await addAppointments(artist.userId, [
        day('2026-12-02'),
        day('2026-12-09'),
        day('2026-12-16'),
        day('2026-12-23'),
      ]);
      await addAppointments(artist.userId, [day('2026-12-24')], {
        deleted: true,
      });
      // November and January don't count toward December
      await addAppointments(artist.userId, [
        day('2026-11-30'),
        day('2027-01-04'),
      ]);

      await expect(
        limits.assertCanAddAppointment(artist, day('2026-12-30'), {
          source: 'artist',
        }),
      ).resolves.toBeUndefined();

      await addAppointments(artist.userId, [day('2026-12-30')]);
      const error = await limits
        .assertCanAddAppointment(artist, day('2026-12-31'), {
          source: 'artist',
        })
        .catch((e) => e);
      expect(error).toBeInstanceOf(PlanLimitException);
      expect(error.getResponse()).toMatchObject({
        code: 'STARTER_APPOINTMENT_LIMIT',
        limit: 5,
        message: expect.stringContaining('in December'),
      });

      // January is a new month
      await expect(
        limits.assertCanAddAppointment(artist, day('2027-01-12'), {
          source: 'artist',
        }),
      ).resolves.toBeUndefined();
    });

    it('warns at 4 and tells them at 5, per month', async () => {
      const artist = await newArtist();
      await addAppointments(
        artist.userId,
        [1, 2, 3, 4].map((d) => day(`2026-12-0${d}`)),
      );
      await limits.afterAppointmentAdded(artist, day('2026-12-04'), ZONE);
      await addAppointments(artist.userId, [day('2026-12-05')]);
      await limits.afterAppointmentAdded(artist, day('2026-12-05'), ZONE);
      await limits.afterAppointmentAdded(artist, day('2026-12-05'), ZONE);
      expect(sent.map((e) => e.subject)).toEqual([
        '1 appointment left for December',
        "You've used all 5 appointments for December",
      ]);
    });

    it('sums it up for the apps', async () => {
      const artist = await newArtist();
      await addClients(artist.userId, 3);
      await addAppointments(artist.userId, [new Date()]);
      await expect(limits.summary(artist, ZONE)).resolves.toMatchObject({
        plan: 'starter',
        limits: { clients: 10, appointmentsPerMonth: 5 },
        usage: { clients: 3, appointmentsThisMonth: 1 },
      });
      const pro = await newArtist(PRO);
      await expect(limits.summary(pro, ZONE)).resolves.toMatchObject({
        plan: 'pro',
        limits: null,
      });
    });
  });

  afterEach(settle);
});
