import { BadRequestException } from '@nestjs/common';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Model } from 'mongoose';
import {
  AppointmentDocument,
  AppointmentSchema,
  PaymentRequestDocument,
  PaymentRequestSchema,
  ProductUsageDocument,
  ProductUsageSchema,
} from 'src/database/schema';
import { PaymentRequestStatus, ProductUsageStatus } from 'src/enums';
import { AppointmentsService } from './appointments.service';

jest.setTimeout(120_000);

const ARTIST = 'artist-1';

describe('deleting an appointment', () => {
  let mongod: MongoMemoryServer;
  let conn: mongoose.Connection;
  let appointments: Model<AppointmentDocument>;
  let usages: Model<ProductUsageDocument>;
  let payments: Model<PaymentRequestDocument>;
  let service: AppointmentsService;
  let n = 0;

  /** a new appointment, with whatever it has recorded against it */
  const appointmentWith = async (
    opts: {
      signed?: boolean;
      product?: ProductUsageStatus;
      payment?: PaymentRequestStatus;
    } = {},
  ) => {
    const id = `appt-${++n}`;
    await appointments.create({
      id,
      artistId: ARTIST,
      customerId: 'client-1',
      services: [1],
      date: new Date('2026-12-01T10:00:00.000Z'),
      signed: opts.signed ?? false,
    });
    // only the fields the delete check reads
    if (opts.product) {
      await usages.collection.insertOne({
        id: `use-${n}`,
        artistId: ARTIST,
        appointmentId: id,
        status: opts.product,
      });
    }
    if (opts.payment) {
      await payments.collection.insertOne({
        id: `pay-${n}`,
        requestId: `req-${n}`,
        artistId: ARTIST,
        appointmentId: id,
        status: opts.payment,
      });
    }
    return id;
  };

  const deleted = async (id: string) =>
    (await appointments.findOne({ id }).lean())?.deleted;

  const refusal = async (id: string) => {
    try {
      await service.deleteAppointment(ARTIST, id);
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      expect(await deleted(id)).toBe(false);
      return (error as Error).message;
    }
    throw new Error(`appointment ${id} was deleted`);
  };

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    conn = await mongoose.createConnection(mongod.getUri()).asPromise();
    appointments = conn.model('appointments', AppointmentSchema) as never;
    usages = conn.model('product-usages', ProductUsageSchema) as never;
    payments = conn.model('payment-requests', PaymentRequestSchema) as never;
    const unused = null as never;
    service = new AppointmentsService(
      unused, // utils
      unused, // forms
      unused, // config
      unused, // form links
      unused, // notes log
      appointments,
      unused, // relationships
      unused, // users
      unused, // filled forms
      usages,
      unused, // customers
      unused, // services
      payments,
      {
        assertCanAddClient: async () => undefined,
        assertCanAddAppointment: async () => undefined,
        afterClientAdded: async () => undefined,
        afterAppointmentAdded: async () => undefined,
      } as never,
    );
  });

  afterAll(async () => {
    await conn?.close();
    await mongod?.stop();
  });

  it('deletes an unsigned appointment with nothing recorded', async () => {
    const id = await appointmentWith();
    await service.deleteAppointment(ARTIST, id);
    expect(await deleted(id)).toBe(true);
  });

  it('never deletes a signed appointment', async () => {
    const id = await appointmentWith({ signed: true });
    expect(await refusal(id)).toMatch(/signed/);
  });

  it.each([ProductUsageStatus.ACTIVE, ProductUsageStatus.PENDING])(
    'keeps an unsigned appointment with products used (%s)',
    async (product) => {
      const id = await appointmentWith({ product });
      expect(await refusal(id)).toMatch(/products recorded/);
    },
  );

  it.each([PaymentRequestStatus.PAID, PaymentRequestStatus.REFUNDED])(
    'keeps an unsigned appointment with a payment collected (%s)',
    async (payment) => {
      const id = await appointmentWith({ payment });
      expect(await refusal(id)).toMatch(/payment collected/);
    },
  );

  it.each([PaymentRequestStatus.PENDING, PaymentRequestStatus.CREATING])(
    'asks to cancel an open payment link first (%s)',
    async (payment) => {
      const id = await appointmentWith({ payment });
      expect(await refusal(id)).toMatch(/Cancel the link/);
    },
  );

  it('keeps a signed appointment with products and a payment', async () => {
    const id = await appointmentWith({
      signed: true,
      product: ProductUsageStatus.ACTIVE,
      payment: PaymentRequestStatus.PAID,
    });
    await refusal(id);
  });

  it('allows deleting once products are reversed and the link is canceled', async () => {
    const id = await appointmentWith({
      product: ProductUsageStatus.REVERSED,
      payment: PaymentRequestStatus.CANCELED,
    });
    await service.deleteAppointment(ARTIST, id);
    expect(await deleted(id)).toBe(true);
  });
});
