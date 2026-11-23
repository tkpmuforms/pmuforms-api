import { BadGatewayException } from '@nestjs/common';
import { getModelToken, MongooseModule } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model } from 'mongoose';
import { ClientNotesLogService } from 'src/client-messages/client-notes-log.service';
import {
  AppointmentSchema,
  CustomerSchema,
  IntegrationSchema,
  PaymentRequestDocument,
  PaymentRequestSchema,
  ServiceSchema,
  UserSchema,
} from 'src/database/schema';
import {
  IntegrationProvider,
  IntegrationStatus,
  PaymentRequestKind,
  PaymentRequestStatus,
} from 'src/enums';
import { UtilsService } from 'src/utils/utils.service';
import { IntegrationsService } from '../integrations.service';
import {
  SQUARE_OAUTH_SCOPES,
  SquareApiError,
  SquareService,
} from '../square/square.service';
import { fromMinorUnits, toMinorUnits } from './money';
import { PaymentRequestsService } from './payment-requests.service';

// starting MongoDB can take a while, especially alongside other suites
jest.setTimeout(120_000);

const ARTIST = 'artist-1';
const OLD_SCOPES = [
  'MERCHANT_PROFILE_READ',
  'ITEMS_READ',
  'APPOINTMENTS_READ',
  'APPOINTMENTS_ALL_READ',
  'CUSTOMERS_READ',
];

describe('Square payment requests (against MongoDB)', () => {
  let mongo: MongoMemoryServer;
  let moduleRef: TestingModule;
  let service: PaymentRequestsService;
  let requests: Model<PaymentRequestDocument>;
  let db: Record<string, Model<any>>;
  let square: Record<string, jest.Mock>;
  let utils: { sendEmailOrThrow: jest.Mock };
  let notes: { logEmail: jest.Mock };
  let n = 0;

  const linkFor = (orderId = 'ORDER_1') => ({
    id: 'LINK_1',
    url: 'https://square.link/u/abc',
    order_id: orderId,
  });

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create({ binary: { version: '7.0.14' } });
    square = {
      getMainLocation: jest.fn(),
      createPaymentLink: jest.fn(),
      deletePaymentLink: jest.fn(),
      retrieveOrder: jest.fn(),
      retrievePayment: jest.fn(),
    };
    utils = { sendEmailOrThrow: jest.fn() };
    notes = { logEmail: jest.fn() };

    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongo.getUri(), { dbName: 'payments-test' }),
        MongooseModule.forFeature([
          { name: 'payment-requests', schema: PaymentRequestSchema },
          { name: 'integrations', schema: IntegrationSchema },
          { name: 'appointments', schema: AppointmentSchema },
          { name: 'customers', schema: CustomerSchema },
          { name: 'users', schema: UserSchema },
          { name: 'services', schema: ServiceSchema },
        ]),
      ],
      providers: [
        PaymentRequestsService,
        { provide: SquareService, useValue: square },
        {
          provide: IntegrationsService,
          useValue: {
            getValidSquareAccessToken: jest.fn(async () => 'access-token'),
            handleSquareError: jest.fn(async () => {
              throw new BadGatewayException(
                'Unable to reach Square, try again',
              );
            }),
          },
        },
        { provide: UtilsService, useValue: utils },
        { provide: ClientNotesLogService, useValue: notes },
      ],
    }).compile();
    await moduleRef.init();

    service = moduleRef.get(PaymentRequestsService);
    requests = moduleRef.get(getModelToken('payment-requests'));
    db = Object.fromEntries(
      ['integrations', 'appointments', 'customers', 'users', 'services'].map(
        (name) => [name, moduleRef.get(getModelToken(name))],
      ),
    );
    await requests.syncIndexes();
  });

  afterAll(async () => {
    await moduleRef?.close();
    await mongo?.stop();
  });

  const connect = (over: Record<string, unknown> = {}) =>
    db.integrations.collection.insertOne({
      id: 'int-1',
      artistId: ARTIST,
      provider: IntegrationProvider.SQUARE,
      status: IntegrationStatus.CONNECTED,
      externalAccountId: 'MERCHANT_1',
      externalAccountName: 'Brow Studio',
      accessToken: 'encrypted',
      scopes: SQUARE_OAUTH_SCOPES,
      ...over,
    });

  beforeEach(async () => {
    jest.clearAllMocks();
    await Promise.all(
      ([requests, ...Object.values(db)] as Model<any>[]).map((m) =>
        m.deleteMany({}),
      ),
    );
    await db.users.collection.insertOne({
      userId: ARTIST,
      businessName: 'Brow Studio',
      email: 'studio@example.com',
    });
    await db.customers.collection.insertOne({
      id: 'c1',
      name: 'Jane Smith',
      email: 'jane@example.com',
      info: { client_name: 'Jane Smith' },
    });
    await db.services.collection.insertOne({ id: 7, service: 'Microblading' });
    await db.appointments.collection.insertOne({
      id: 'a1',
      artistId: ARTIST,
      customerId: 'c1',
      date: new Date('2026-12-01T15:00:00Z'),
      services: [7],
      timeZone: 'America/New_York',
      deleted: false,
    });
    await connect();
    square.getMainLocation.mockResolvedValue({
      id: 'LOC_1',
      name: 'Main',
      currency: 'USD',
    });
    square.createPaymentLink.mockResolvedValue(linkFor());
  });

  const create = (over: Record<string, unknown> = {}) =>
    service.create(ARTIST, {
      appointmentId: 'a1',
      kind: PaymentRequestKind.DEPOSIT,
      amount: '49.99',
      requestId: `req-${++n}`,
      ...over,
    } as any);

  const paidOrder = (payment: Record<string, unknown> = {}) => {
    square.retrieveOrder.mockResolvedValue({
      id: 'ORDER_1',
      state: 'OPEN',
      tenders: [{ id: 'T1', payment_id: 'PAY_1' }],
    });
    square.retrievePayment.mockResolvedValue({
      id: 'PAY_1',
      status: 'COMPLETED',
      order_id: 'ORDER_1',
      total_money: { amount: 4999, currency: 'USD' },
      receipt_url: 'https://squareup.com/receipt/preview/PAY_1',
      updated_at: '2026-11-25T10:00:00Z',
      ...payment,
    });
  };

  describe('setup status', () => {
    it('is off until Square is connected', async () => {
      await db.integrations.deleteMany({});
      expect(await service.squareStatus(ARTIST)).toMatchObject({
        connected: false,
        paymentsEnabled: false,
        reconnectRequired: false,
      });
    });

    it('asks artists connected before payments existed to reconnect', async () => {
      await db.integrations.updateOne({}, { $set: { scopes: OLD_SCOPES } });
      expect(await service.squareStatus(ARTIST)).toMatchObject({
        connected: true,
        paymentsEnabled: false,
        reconnectRequired: true,
      });
      expect(square.getMainLocation).not.toHaveBeenCalled();
    });

    it("reports the location's currency once payments are allowed", async () => {
      expect(await service.squareStatus(ARTIST)).toMatchObject({
        paymentsEnabled: true,
        reconnectRequired: false,
        currency: 'USD',
        locationName: 'Main',
      });
    });
  });

  describe('creating a request', () => {
    it('creates a Square link for the exact amount and emails it to the client', async () => {
      const result = await create({ note: 'Deposit holds your spot.' });

      expect(square.createPaymentLink).toHaveBeenCalledWith('access-token', {
        idempotencyKey: expect.stringMatching(/^[0-9a-f]{64}$/),
        locationId: 'LOC_1',
        title: 'Deposit: Microblading · Dec 1, 2026',
        amount: 4999,
        currency: 'USD',
        paymentNote: expect.stringContaining('PMU Forms deposit'),
        buyerEmail: 'jane@example.com',
      });
      expect(result).toMatchObject({
        emailSent: true,
        request: {
          status: PaymentRequestStatus.PENDING,
          amount: '49.99',
          amountLabel: '$49.99',
          url: 'https://square.link/u/abc',
          sentTo: 'jane@example.com',
        },
      });

      const email = utils.sendEmailOrThrow.mock.calls[0][0];
      expect(email).toMatchObject({
        to: 'jane@example.com',
        fromName: 'Brow Studio',
        replyTo: 'studio@example.com',
        subject: 'Brow Studio: Deposit request ($49.99)',
      });
      expect(email.message).toContain('href="https://square.link/u/abc"');
      expect(email.message).toContain('Deposit holds your spot.');
      expect(notes.logEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          customerId: 'c1',
          appointmentId: 'a1',
          messageType: 'payment-request',
        }),
      );
    });

    it('can create the link without emailing it', async () => {
      const result = await create({ sendEmail: false });
      expect(result.emailSent).toBe(false);
      expect(result.request.url).toBe('https://square.link/u/abc');
      expect(utils.sendEmailOrThrow).not.toHaveBeenCalled();
    });

    it('returns the same request when the same submission arrives twice', async () => {
      const first = await create({ requestId: 'same' });
      const second = await create({ requestId: 'same' });
      expect(second.request.id).toBe(first.request.id);
      expect(square.createPaymentLink).toHaveBeenCalledTimes(1);
      expect(await requests.countDocuments()).toBe(1);
    });

    it('lets a failed attempt be retried, reusing the Square idempotency key', async () => {
      square.createPaymentLink.mockRejectedValueOnce(
        new SquareApiError('timeout', 503),
      );
      await expect(create({ requestId: 'retry' })).rejects.toThrow(
        BadGatewayException,
      );
      expect(await requests.countDocuments()).toBe(0);

      await create({ requestId: 'retry' });
      const [first, second] = square.createPaymentLink.mock.calls;
      expect(second[1].idempotencyKey).toBe(first[1].idempotencyKey);
      expect(await requests.countDocuments()).toBe(1);
    });

    it('rejects zero, and decimals the currency does not have', async () => {
      await expect(create({ amount: '0' })).rejects.toMatchObject({
        response: { code: 'invalid_amount' },
      });
      square.getMainLocation.mockResolvedValue({
        id: 'LOC_1',
        currency: 'JPY',
      });
      await expect(create({ amount: '1000.50' })).rejects.toMatchObject({
        response: { code: 'invalid_amount' },
      });
      expect(square.createPaymentLink).not.toHaveBeenCalled();
    });

    it("passes on Square's reason when it refuses the amount", async () => {
      square.createPaymentLink.mockRejectedValueOnce(
        new SquareApiError('Amount must be at least 100 cents', 400),
      );
      await expect(create({ amount: '0.50' })).rejects.toMatchObject({
        response: {
          code: 'square_rejected',
          message: 'Amount must be at least 100 cents',
        },
      });
    });

    it('needs a reconnect before old connections can take payments', async () => {
      await db.integrations.updateOne({}, { $set: { scopes: OLD_SCOPES } });
      await expect(create()).rejects.toMatchObject({
        response: { code: 'square_reconnect_required' },
      });
      expect(square.createPaymentLink).not.toHaveBeenCalled();
    });

    it('needs Square to be connected', async () => {
      await db.integrations.deleteMany({});
      await expect(create()).rejects.toMatchObject({
        response: { code: 'square_not_connected' },
      });
    });

    it("refuses another artist's appointment", async () => {
      await db.appointments.updateOne(
        {},
        { $set: { artistId: 'someone-else' } },
      );
      await expect(create()).rejects.toMatchObject({
        response: { code: 'appointment_not_found' },
      });
      expect(square.createPaymentLink).not.toHaveBeenCalled();
    });

    it('keeps the link when the client has no email, and says why', async () => {
      await db.customers.updateOne({}, { $set: { email: '' } });
      const result = await create();
      expect(result.emailSent).toBe(false);
      expect(result.emailError).toContain('no email address');
      expect(result.request.url).toBe('https://square.link/u/abc');
    });
  });

  describe('getting paid', () => {
    it('marks the request paid when Square reports the payment', async () => {
      const { request } = await create();
      paidOrder();

      await service.handleSquareEvent('MERCHANT_1', 'ORDER_1');

      const [listed] = await service.listForAppointment(ARTIST, 'a1');
      expect(listed).toMatchObject({
        id: request.id,
        status: PaymentRequestStatus.PAID,
        amountPaid: '49.99',
        receiptUrl: 'https://squareup.com/receipt/preview/PAY_1',
        // no link to share once it's paid
        url: null,
      });
      expect(square.retrieveOrder).toHaveBeenCalledWith(
        'access-token',
        'ORDER_1',
      );
    });

    it('shows partial and full refunds made in Square', async () => {
      const { request } = await create();
      paidOrder({ refunded_money: { amount: 1000, currency: 'USD' } });
      let { request: updated } = await service.refresh(ARTIST, request.id);
      expect(updated).toMatchObject({
        status: PaymentRequestStatus.PAID,
        amountRefunded: '10.00',
      });

      paidOrder({ refunded_money: { amount: 4999, currency: 'USD' } });
      ({ request: updated } = await service.refresh(ARTIST, request.id));
      expect(updated.status).toBe(PaymentRequestStatus.REFUNDED);
    });

    it('stays pending while no payment has completed', async () => {
      const { request } = await create();
      square.retrieveOrder.mockResolvedValue({
        id: 'ORDER_1',
        state: 'OPEN',
        tenders: [{ payment_id: 'PAY_X' }],
      });
      square.retrievePayment.mockResolvedValue({
        id: 'PAY_X',
        status: 'FAILED',
      });
      const { request: updated } = await service.refresh(ARTIST, request.id);
      expect(updated.status).toBe(PaymentRequestStatus.PENDING);
    });

    it("ignores events for orders that aren't ours", async () => {
      await create();
      await service.handleSquareEvent('MERCHANT_1', 'SOMEONE_ELSES_ORDER');
      expect(square.retrieveOrder).not.toHaveBeenCalled();
    });

    it('throws on a Square outage so the webhook is retried', async () => {
      await create();
      square.retrieveOrder.mockRejectedValue(new SquareApiError('down', 503));
      await expect(
        service.handleSquareEvent('MERCHANT_1', 'ORDER_1'),
      ).rejects.toThrow(BadGatewayException);
    });
  });

  describe('canceling and resending', () => {
    it('turns the link off', async () => {
      const { request } = await create();
      square.retrieveOrder.mockResolvedValue({ id: 'ORDER_1', state: 'OPEN' });

      const { request: canceled } = await service.cancel(ARTIST, request.id);

      expect(square.deletePaymentLink).toHaveBeenCalledWith(
        'access-token',
        'LINK_1',
      );
      expect(canceled.status).toBe(PaymentRequestStatus.CANCELED);
      await expect(service.resend(ARTIST, request.id)).rejects.toMatchObject({
        response: { code: 'payment_request_closed' },
      });
    });

    it('refuses to cancel if the client paid in the meantime', async () => {
      const { request } = await create();
      paidOrder();
      await expect(service.cancel(ARTIST, request.id)).rejects.toMatchObject({
        response: { code: 'payment_request_paid' },
      });
      expect(square.deletePaymentLink).not.toHaveBeenCalled();
      const [listed] = await service.listForAppointment(ARTIST, 'a1');
      expect(listed.status).toBe(PaymentRequestStatus.PAID);
    });

    it('emails a pending link again', async () => {
      const { request } = await create({ sendEmail: false });
      await service.resend(ARTIST, request.id);
      expect(utils.sendEmailOrThrow).toHaveBeenCalledTimes(1);
    });

    it("hides another artist's requests", async () => {
      const { request } = await create();
      await expect(
        service.refresh('artist-2', request.id),
      ).rejects.toMatchObject({
        response: { code: 'payment_request_not_found' },
      });
      expect(await service.listForAppointment('artist-2', 'a1')).toEqual([]);
    });
  });
});

describe('money', () => {
  it.each([
    ['49.99', 'USD', 4999],
    ['50', 'USD', 5000],
    ['0.5', 'GBP', 50],
    ['1000', 'JPY', 1000],
    ['10.5', 'JPY', null],
    ['1.999', 'USD', null],
  ])('%s %s -> %p', (amount, currency, expected) => {
    expect(toMinorUnits(amount, currency)).toBe(expected);
  });

  it('formats minor units back to text', () => {
    expect(fromMinorUnits(4999, 'USD')).toBe('49.99');
    expect(fromMinorUnits(5, 'USD')).toBe('0.05');
    expect(fromMinorUnits(1000, 'JPY')).toBe('1000');
  });
});
