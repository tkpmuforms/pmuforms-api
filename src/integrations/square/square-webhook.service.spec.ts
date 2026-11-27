import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { IntegrationProvider, IntegrationStatus } from 'src/enums';
import { SquareWebhookService } from './square-webhook.service';
import { isValidSquareSignature } from './square-webhook.signature';
import { SquareApiError } from './square.service';
import { PlanLimitException } from 'src/plans/plan-limits';

const SIGNATURE_KEY = 'sig-key';
const WEBHOOK_URL = 'https://api.example.com/api/integrations/square/webhook';
const FUTURE = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

const sign = (body: Buffer, url = WEBHOOK_URL, key = SIGNATURE_KEY) =>
  createHmac('sha256', key).update(url).update(body).digest('base64');

const bookingEvent = (type = 'booking.created') =>
  Buffer.from(
    JSON.stringify({
      merchant_id: 'MERCHANT_1',
      type,
      event_id: 'evt-1',
      data: {
        type: 'booking',
        id: 'BOOKING_1',
        object: { booking: { id: 'BOOKING_1', status: 'ACCEPTED' } },
      },
    }),
  );

function setup(
  overrides: {
    integrations?: any[];
    artist?: any;
    booking?: any;
    squareCustomer?: any;
    existingAppointment?: any;
    signatureKey?: string | null;
    /** a Starter limit the booking runs into */
    limit?: 'clients' | 'appointments';
    isClient?: boolean;
  } = {},
) {
  const integration = {
    artistId: 'artist-1',
    provider: IntegrationProvider.SQUARE,
    status: IntegrationStatus.CONNECTED,
    serviceMappings: [
      {
        pmuServiceId: 12,
        externalServiceId: 'ITEM_LASH',
        externalVariationId: 'VAR_LASH',
        enabled: true,
      },
      {
        pmuServiceId: 7,
        externalServiceId: 'ITEM_MICRO',
        externalVariationId: 'VAR_MICRO',
        enabled: false,
      },
    ],
    save: jest.fn().mockResolvedValue(undefined),
  };
  const integrations = overrides.integrations ?? [integration];

  const artist =
    overrides.artist === undefined
      ? {
          userId: 'artist-1',
          stripeSubscriptionActive: true,
          services: [
            { id: 12, service: 'Lash Line' },
            { id: 7, service: 'Microblading' },
          ],
        }
      : overrides.artist;

  const config = {
    get: jest.fn((key: string) =>
      key === 'SQUARE_WEBHOOK_SIGNATURE_KEY'
        ? overrides.signatureKey === undefined
          ? SIGNATURE_KEY
          : overrides.signatureKey
        : undefined,
    ),
  };
  const squareService = {
    getWebhookUrl: jest.fn(() => WEBHOOK_URL),
    retrieveBooking: jest.fn().mockResolvedValue(
      overrides.booking ?? {
        id: 'BOOKING_1',
        status: 'ACCEPTED',
        start_at: FUTURE,
        customer_id: 'CUST_1',
        appointment_segments: [{ service_variation_id: 'VAR_LASH' }],
      },
    ),
    retrieveCustomer: jest.fn().mockResolvedValue(
      overrides.squareCustomer ?? {
        id: 'CUST_1',
        given_name: 'Ada',
        family_name: 'Lovelace',
        email_address: 'Ada@Example.com',
        phone_number: '+15125551234',
      },
    ),
  };
  const integrationsService = {
    getValidSquareAccessToken: jest.fn().mockResolvedValue('EAAA-token'),
  };
  const appointmentsService = {
    bookAppointment: jest.fn().mockResolvedValue({ id: 'appt-1' }),
  };
  const customersService = {
    findOrCreateCustomerForArtist: jest
      .fn()
      .mockResolvedValue({ id: 'customer-1' }),
    isClientOfArtist: jest.fn().mockResolvedValue(overrides.isClient ?? false),
  };
  const planLimits = {
    assertCanAddClient: jest.fn(async () => {
      if (overrides.limit === 'clients') {
        throw new PlanLimitException('clients', 'full');
      }
    }),
    assertCanAddAppointment: jest.fn(async () => {
      if (overrides.limit === 'appointments') {
        throw new PlanLimitException('appointments', 'full');
      }
    }),
    afterClientAdded: jest.fn(async () => undefined),
    afterAppointmentAdded: jest.fn(async () => undefined),
  };
  const integrationModel = {
    find: jest.fn(() => ({
      select: jest.fn().mockResolvedValue(integrations),
    })),
    updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
  };
  const appointmentModel = {
    findOne: jest.fn().mockResolvedValue(overrides.existingAppointment ?? null),
    updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
  };
  const userModel = { findOne: jest.fn().mockResolvedValue(artist) };
  const paymentRequests = {
    handleSquareEvent: jest.fn().mockResolvedValue(undefined),
  };

  const service = new SquareWebhookService(
    config as any,
    squareService as any,
    integrationsService as any,
    appointmentsService as any,
    customersService as any,
    integrationModel as any,
    appointmentModel as any,
    userModel as any,
    paymentRequests as any,
    planLimits as never,
  );

  const deliver = (body = bookingEvent()) =>
    service.handleWebhook(sign(body), body);

  return {
    service,
    deliver,
    integration,
    squareService,
    appointmentsService,
    customersService,
    integrationModel,
    appointmentModel,
    paymentRequests,
    planLimits,
  };
}

describe('isValidSquareSignature', () => {
  const body = Buffer.from('{"type":"booking.created"}');

  it('accepts a correct signature', () => {
    expect(
      isValidSquareSignature({
        signatureKey: SIGNATURE_KEY,
        notificationUrl: WEBHOOK_URL,
        rawBody: body,
        signature: sign(body),
      }),
    ).toBe(true);
  });

  it('rejects a missing, wrong, or malformed signature', () => {
    const base = {
      signatureKey: SIGNATURE_KEY,
      notificationUrl: WEBHOOK_URL,
      rawBody: body,
    };
    expect(isValidSquareSignature({ ...base, signature: undefined })).toBe(
      false,
    );
    expect(
      isValidSquareSignature({ ...base, signature: sign(body, 'http://x') }),
    ).toBe(false);
    expect(
      isValidSquareSignature({
        ...base,
        signature: sign(body, WEBHOOK_URL, 'x'),
      }),
    ).toBe(false);
    expect(isValidSquareSignature({ ...base, signature: 'abc' })).toBe(false);
  });
});

describe('SquareWebhookService', () => {
  it('imports an accepted booking for a mapped service and notifies the customer', async () => {
    const { deliver, appointmentsService, customersService } = setup();

    await deliver();

    expect(customersService.findOrCreateCustomerForArtist).toHaveBeenCalledWith(
      'artist-1',
      {
        email: 'Ada@Example.com',
        name: 'Ada Lovelace',
        phone: '+15125551234',
      },
    );
    expect(appointmentsService.bookAppointment).toHaveBeenCalledWith(
      new Date(FUTURE),
      'artist-1',
      'customer-1',
      [12],
      {
        notifyCustomer: true,
        source: { provider: 'square', bookingId: 'BOOKING_1' },
        limitSource: 'square',
      },
    );
  });

  it.each(['clients', 'appointments'] as const)(
    'adds nothing when a Starter %s limit is reached',
    async (limit) => {
      const { deliver, appointmentsService, customersService, planLimits } =
        setup({ limit });

      await deliver();

      expect(planLimits.assertCanAddClient).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          source: 'square',
          clientName: 'Ada Lovelace',
          clientEmail: 'Ada@Example.com',
        }),
      );
      expect(
        customersService.findOrCreateCustomerForArtist,
      ).not.toHaveBeenCalled();
      expect(appointmentsService.bookAppointment).not.toHaveBeenCalled();
    },
  );

  it("doesn't count an existing client against the client limit", async () => {
    const { deliver, appointmentsService, planLimits } = setup({
      isClient: true,
    });
    await deliver();
    expect(planLimits.assertCanAddClient).not.toHaveBeenCalled();
    expect(planLimits.assertCanAddAppointment).toHaveBeenCalled();
    expect(appointmentsService.bookAppointment).toHaveBeenCalled();
  });

  it('imports on booking.updated once the booking is accepted', async () => {
    const { deliver, appointmentsService } = setup();

    await deliver(bookingEvent('booking.updated'));

    expect(appointmentsService.bookAppointment).toHaveBeenCalled();
  });

  it('only books the mapped services of a multi-service booking', async () => {
    const { deliver, appointmentsService } = setup({
      booking: {
        id: 'BOOKING_1',
        status: 'ACCEPTED',
        start_at: FUTURE,
        customer_id: 'CUST_1',
        appointment_segments: [
          { service_variation_id: 'VAR_LASH' },
          { service_variation_id: 'VAR_UNMAPPED' },
          { service_variation_id: 'VAR_LASH' },
        ],
      },
    });

    await deliver();

    expect(appointmentsService.bookAppointment.mock.calls[0][3]).toEqual([12]);
  });

  it.each([
    [
      'the booking is pending',
      { booking: { id: 'B', status: 'PENDING', start_at: FUTURE } },
    ],
    [
      'the booking was cancelled',
      {
        booking: { id: 'B', status: 'CANCELLED_BY_CUSTOMER', start_at: FUTURE },
      },
    ],
    [
      'only a disabled mapping matches',
      {
        booking: {
          id: 'B',
          status: 'ACCEPTED',
          start_at: FUTURE,
          customer_id: 'CUST_1',
          appointment_segments: [{ service_variation_id: 'VAR_MICRO' }],
        },
      },
    ],
    [
      'the booking is in the past',
      {
        booking: {
          id: 'B',
          status: 'ACCEPTED',
          start_at: '2020-01-01T10:00:00Z',
          customer_id: 'CUST_1',
          appointment_segments: [{ service_variation_id: 'VAR_LASH' }],
        },
      },
    ],
    [
      'the Square customer has no email',
      { squareCustomer: { id: 'CUST_1', given_name: 'Ada' } },
    ],
    [
      'the artist has no active subscription',
      { artist: { userId: 'artist-1', services: [{ id: 12 }] } },
    ],
    ['no artist connected this Square account', { integrations: [] }],
  ])('does nothing when %s', async (_label, overrides: any) => {
    const { deliver, appointmentsService, customersService } = setup(overrides);

    await expect(deliver()).resolves.toBeUndefined();
    expect(appointmentsService.bookAppointment).not.toHaveBeenCalled();
    expect(
      customersService.findOrCreateCustomerForArtist,
    ).not.toHaveBeenCalled();
  });

  describe('reschedules of an imported booking', () => {
    const OLD_DATE = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    const imported = (extra: Record<string, unknown> = {}) => ({
      _id: 'mongo-id-1',
      id: 'appt-1',
      date: OLD_DATE,
      deleted: false,
      ...extra,
    });

    it('moves the PMU appointment to the new Square time without re-importing or emailing', async () => {
      const {
        deliver,
        appointmentModel,
        appointmentsService,
        customersService,
        squareService,
      } = setup({ existingAppointment: imported() });

      await deliver(bookingEvent('booking.updated'));

      expect(appointmentModel.updateOne).toHaveBeenCalledWith(
        { _id: 'mongo-id-1' },
        { $set: { date: new Date(FUTURE) } },
      );
      expect(appointmentsService.bookAppointment).not.toHaveBeenCalled();
      expect(
        customersService.findOrCreateCustomerForArtist,
      ).not.toHaveBeenCalled();
      expect(squareService.retrieveCustomer).not.toHaveBeenCalled();
    });

    it('still moves the date when the mapping is off, the artist is unsubscribed, or the appointment is signed', async () => {
      const { deliver, appointmentModel, integration } = setup({
        existingAppointment: imported({ signed: true }),
        artist: { userId: 'artist-1', services: [] },
      });
      integration.serviceMappings.forEach((m) => (m.enabled = false));

      await deliver(bookingEvent('booking.updated'));

      expect(appointmentModel.updateOne).toHaveBeenCalled();
    });

    it('accepts a reschedule into the past (Square is the source of truth)', async () => {
      const past = '2020-01-01T10:00:00.000Z';
      const { deliver, appointmentModel } = setup({
        existingAppointment: imported(),
        booking: { id: 'BOOKING_1', status: 'ACCEPTED', start_at: past },
      });

      await deliver(bookingEvent('booking.updated'));

      expect(appointmentModel.updateOne).toHaveBeenCalledWith(
        { _id: 'mongo-id-1' },
        { $set: { date: new Date(past) } },
      );
    });

    it.each([
      [
        'the date did not change',
        { existingAppointment: imported({ date: new Date(FUTURE) }) },
      ],
      [
        'the booking is no longer accepted',
        {
          existingAppointment: imported(),
          booking: {
            id: 'BOOKING_1',
            status: 'CANCELLED_BY_SELLER',
            start_at: FUTURE,
          },
        },
      ],
      [
        'the appointment was deleted in PMU',
        { existingAppointment: imported({ deleted: true }) },
      ],
      [
        'start_at is invalid',
        {
          existingAppointment: imported(),
          booking: { id: 'BOOKING_1', status: 'ACCEPTED', start_at: 'nope' },
        },
      ],
    ])('leaves the date alone when %s', async (_label, overrides: any) => {
      const { deliver, appointmentModel, appointmentsService } =
        setup(overrides);

      await expect(
        deliver(bookingEvent('booking.updated')),
      ).resolves.toBeUndefined();
      expect(appointmentModel.updateOne).not.toHaveBeenCalled();
      expect(appointmentsService.bookAppointment).not.toHaveBeenCalled();
    });

    it('throws on transient Square errors so the reschedule is retried', async () => {
      const { deliver, squareService } = setup({
        existingAppointment: imported(),
      });
      squareService.retrieveBooking.mockRejectedValue(
        new SquareApiError('server error', 503),
      );

      await expect(
        deliver(bookingEvent('booking.updated')),
      ).rejects.toBeInstanceOf(SquareApiError);
    });
  });

  it('treats a duplicate-key race as already imported', async () => {
    const { deliver, appointmentsService } = setup();
    appointmentsService.bookAppointment.mockRejectedValue({ code: 11000 });

    await expect(deliver()).resolves.toBeUndefined();
  });

  it('flags the integration and acknowledges when Square rejects the token', async () => {
    const { deliver, integration, squareService, appointmentsService } =
      setup();
    squareService.retrieveBooking.mockRejectedValue(
      new SquareApiError('unauthorized', 401),
    );

    await expect(deliver()).resolves.toBeUndefined();
    expect(integration.status).toBe(IntegrationStatus.ERROR);
    expect(appointmentsService.bookAppointment).not.toHaveBeenCalled();
  });

  it('acknowledges bookings Square no longer has (e.g. dashboard test events)', async () => {
    const { deliver, squareService, appointmentsService } = setup();
    squareService.retrieveBooking.mockRejectedValue(
      new SquareApiError('not found', 404),
    );

    await expect(deliver()).resolves.toBeUndefined();
    expect(appointmentsService.bookAppointment).not.toHaveBeenCalled();
  });

  it('passes payment and refund events for an order to payment requests', async () => {
    const { deliver, paymentRequests, appointmentsService } = setup();
    const event = (type: string, object: object) =>
      Buffer.from(
        JSON.stringify({
          merchant_id: 'MERCHANT_1',
          type,
          event_id: `evt-${type}`,
          data: { type: type.split('.')[0], id: 'X', object },
        }),
      );

    await deliver(
      event('payment.updated', {
        payment: { id: 'PAY_1', order_id: 'ORDER_1', status: 'COMPLETED' },
      }),
    );
    await deliver(
      event('refund.updated', {
        refund: { id: 'REF_1', order_id: 'ORDER_1', status: 'COMPLETED' },
      }),
    );

    expect(paymentRequests.handleSquareEvent).toHaveBeenNthCalledWith(
      1,
      'MERCHANT_1',
      'ORDER_1',
    );
    expect(paymentRequests.handleSquareEvent).toHaveBeenNthCalledWith(
      2,
      'MERCHANT_1',
      'ORDER_1',
    );
    expect(appointmentsService.bookAppointment).not.toHaveBeenCalled();
  });

  it('throws on transient Square errors so Square retries', async () => {
    const { deliver, squareService } = setup();
    squareService.retrieveBooking.mockRejectedValue(
      new SquareApiError('server error', 500),
    );

    await expect(deliver()).rejects.toBeInstanceOf(SquareApiError);
  });

  it.each([403, 406])(
    'acknowledges non-retryable %i errors instead of making Square retry',
    async (status) => {
      const { deliver, integration, squareService, appointmentsService } =
        setup();
      squareService.retrieveBooking.mockRejectedValue(
        new SquareApiError('client error', status),
      );

      await expect(deliver()).resolves.toBeUndefined();
      expect(integration.status).toBe(IntegrationStatus.CONNECTED);
      expect(appointmentsService.bookAppointment).not.toHaveBeenCalled();
    },
  );

  it.each([408, 429])('throws on %i so Square retries', async (status) => {
    const { deliver, squareService } = setup();
    squareService.retrieveBooking.mockRejectedValue(
      new SquareApiError('try again', status),
    );

    await expect(deliver()).rejects.toBeInstanceOf(SquareApiError);
  });

  it('rejects an invalid signature', async () => {
    const { service } = setup();
    const body = bookingEvent();

    await expect(
      service.handleWebhook(sign(body, WEBHOOK_URL, 'wrong'), body),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('fails when the signature key is not configured', async () => {
    const { deliver } = setup({ signatureKey: null });

    await expect(deliver()).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('rejects a missing raw body', async () => {
    const { service } = setup();

    await expect(
      service.handleWebhook('sig', undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('disconnects integrations when Square authorization is revoked', async () => {
    const { deliver, integrationModel } = setup();

    await deliver(
      Buffer.from(
        JSON.stringify({
          merchant_id: 'MERCHANT_1',
          type: 'oauth.authorization.revoked',
          event_id: 'evt-2',
          data: { type: 'revocation', id: 'r-1', object: {} },
        }),
      ),
    );

    const [filter, update] = integrationModel.updateMany.mock.calls[0];
    expect(filter).toMatchObject({ externalAccountId: 'MERCHANT_1' });
    expect(update.$set.status).toBe(IntegrationStatus.DISCONNECTED);
    expect(update.$unset).toHaveProperty('accessToken');
  });
});
