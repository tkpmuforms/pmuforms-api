import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AppointmentsService } from 'src/appointments/appointments.service';
import { AppConfigService } from 'src/config/config.service';
import { CustomersService } from 'src/customers/customers.service';
import {
  AppointmentDocument,
  IntegrationDocument,
  UserDocument,
} from 'src/database/schema';
import { IntegrationProvider, IntegrationStatus } from 'src/enums';
import { IntegrationsService } from '../integrations.service';
import { PaymentRequestsService } from '../payments/payment-requests.service';
import { isValidSquareSignature } from './square-webhook.signature';
import { SquareApiError, SquareService } from './square.service';
import { SquareCustomer, SquareWebhookEvent } from './square.types';
import { PlanLimitsService } from 'src/plans/plan-limits.service';
import { PlanLimitException } from 'src/plans/plan-limits';

const BOOKING_EVENTS = ['booking.created', 'booking.updated'];
const REVOKED_EVENT = 'oauth.authorization.revoked';
// payments on our payment links (subscribe to these in the Square app's webhook settings)
const PAYMENT_EVENTS = [
  'payment.created',
  'payment.updated',
  'refund.created',
  'refund.updated',
];
// manual booking rejects dates older than this too
const MAX_PAST_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class SquareWebhookService {
  private readonly logger = new Logger(SquareWebhookService.name);

  constructor(
    private readonly config: AppConfigService,
    private readonly squareService: SquareService,
    private readonly integrationsService: IntegrationsService,
    private readonly appointmentsService: AppointmentsService,
    private readonly customersService: CustomersService,
    @InjectModel('integrations')
    private readonly integrationModel: Model<IntegrationDocument>,
    @InjectModel('appointments')
    private readonly appointmentModel: Model<AppointmentDocument>,
    @InjectModel('users')
    private readonly userModel: Model<UserDocument>,
    private readonly paymentRequests: PaymentRequestsService,
    private readonly planLimits: PlanLimitsService,
  ) {}

  /**
   * Returning normally answers 200. Throwing makes Square retry, so only
   * failures that a retry could fix should throw.
   */
  async handleWebhook(signature: string | undefined, rawBody?: Buffer) {
    const signatureKey = this.config.get('SQUARE_WEBHOOK_SIGNATURE_KEY');
    if (!signatureKey) {
      this.logger.error('SQUARE_WEBHOOK_SIGNATURE_KEY is not configured');
      throw new ServiceUnavailableException('Square webhooks not configured');
    }

    if (!rawBody) {
      throw new BadRequestException('Missing raw request body.');
    }

    const valid = isValidSquareSignature({
      signatureKey,
      notificationUrl: this.squareService.getWebhookUrl(),
      rawBody,
      signature,
    });
    if (!valid) {
      this.logger.warn('Square webhook signature verification failed');
      throw new ForbiddenException('Invalid Square webhook signature');
    }

    let event: SquareWebhookEvent;
    try {
      event = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new BadRequestException('Invalid JSON payload');
    }

    this.logger.log(
      `Square event ${event.event_id} (${event.type}) for merchant ${event.merchant_id}`,
    );

    if (BOOKING_EVENTS.includes(event.type)) {
      await this.handleBookingEvent(event);
    } else if (event.type === REVOKED_EVENT) {
      await this.handleAuthorizationRevoked(event);
    } else if (PAYMENT_EVENTS.includes(event.type)) {
      const object = event.data?.object;
      const orderId = object?.payment?.order_id ?? object?.refund?.order_id;
      if (orderId) {
        await this.paymentRequests.handleSquareEvent(
          event.merchant_id,
          orderId,
        );
      }
    } else {
      this.logger.log(`Unhandled Square event type: ${event.type}`);
    }
  }

  private async findConnectedIntegrations(merchantId?: string) {
    if (!merchantId) {
      return [];
    }

    return this.integrationModel
      .find({
        provider: IntegrationProvider.SQUARE,
        externalAccountId: merchantId,
        status: IntegrationStatus.CONNECTED,
      })
      .select('+accessToken +refreshToken');
  }

  private async handleBookingEvent(event: SquareWebhookEvent) {
    const bookingId = event.data?.object?.booking?.id ?? event.data?.id;
    if (!bookingId) {
      this.logger.warn(`Square event ${event.event_id} has no booking id`);
      return;
    }

    // the same Square account could be connected by more than one artist
    const integrations = await this.findConnectedIntegrations(
      event.merchant_id,
    );

    for (const integration of integrations) {
      const existing = await this.appointmentModel.findOne({
        artistId: integration.artistId,
        externalProvider: IntegrationProvider.SQUARE,
        externalBookingId: bookingId,
      });

      if (existing) {
        await this.syncImportedBooking(integration, existing, bookingId);
      } else {
        await this.importBooking(integration, bookingId);
      }
    }
  }

  /**
   * Keeps an already imported appointment in step with Square. Square is
   * the source of truth for the date, so a reschedule always moves the PMU
   * appointment, whatever its mapping or signing state. Like a manual date
   * change, the customer is not emailed.
   */
  private async syncImportedBooking(
    integration: IntegrationDocument,
    appointment: AppointmentDocument,
    bookingId: string,
  ) {
    const skip = (reason: string) =>
      this.logger.log(
        `Square booking ${bookingId} not synced to appointment ${appointment.id}: ${reason}`,
      );

    if (appointment.deleted) {
      return skip('appointment was deleted in PMU');
    }

    const accessToken = await this.getAccessToken(integration, skip);
    if (!accessToken) {
      return;
    }

    // re-read the booking so out-of-order events never apply a stale date
    const booking = await this.callSquare(integration, () =>
      this.squareService.retrieveBooking(accessToken, bookingId),
    );
    if (!booking) {
      return skip('booking not available from Square');
    }
    if (booking.status !== 'ACCEPTED') {
      return skip(`booking status is ${booking.status}`);
    }

    const newDate = this.parseStartAt(booking.start_at);
    if (!newDate) {
      return skip(`invalid start_at ${booking.start_at}`);
    }
    if (appointment.date?.getTime() === newDate.getTime()) {
      return skip('date unchanged');
    }

    await this.appointmentModel.updateOne(
      { _id: appointment._id },
      { $set: { date: newDate } },
    );

    this.logger.log(
      `Square booking ${bookingId} rescheduled: appointment ${appointment.id} moved from ${appointment.date?.toISOString()} to ${newDate.toISOString()}`,
    );
  }

  /**
   * Returns null (after logging) when Square rejected the refresh token;
   * the integration is already flagged and retrying cannot help. Anything
   * else (e.g. Square unreachable) is rethrown so Square retries.
   */
  private async getAccessToken(
    integration: IntegrationDocument,
    skip: (reason: string) => void,
  ) {
    try {
      return await this.integrationsService.getValidSquareAccessToken(
        integration,
      );
    } catch (error) {
      if (error instanceof BadRequestException) {
        skip(`unable to get Square access token: ${error.message}`);
        return null;
      }
      throw error;
    }
  }

  private parseStartAt(startAt?: string) {
    const date = startAt ? new Date(startAt) : null;
    return date && !Number.isNaN(date.getTime()) ? date : null;
  }

  private async importBooking(
    integration: IntegrationDocument,
    bookingId: string,
  ) {
    const artistId = integration.artistId;
    const skip = (reason: string) =>
      this.logger.log(
        `Square booking ${bookingId} not imported for artist ${artistId}: ${reason}`,
      );

    const enabledMappings = (integration.serviceMappings ?? []).filter(
      (mapping) => mapping.enabled,
    );
    if (!enabledMappings.length) {
      return skip('no enabled service mappings');
    }

    const artist = await this.userModel.findOne({ userId: artistId });
    if (!artist) {
      return skip('artist not found');
    }
    if (!artist.appStorePurchaseActive && !artist.stripeSubscriptionActive) {
      return skip('artist subscription inactive');
    }

    const accessToken = await this.getAccessToken(integration, skip);
    if (!accessToken) {
      return;
    }

    // re-read the booking so out-of-order events never act on a stale status
    const booking = await this.callSquare(integration, () =>
      this.squareService.retrieveBooking(accessToken, bookingId),
    );
    if (!booking) {
      return skip('booking not available from Square');
    }
    if (booking.status !== 'ACCEPTED') {
      return skip(`booking status is ${booking.status}`);
    }

    const offeredServiceIds = new Set(
      (artist.services ?? []).map((service) => service.id),
    );
    const variationToPmuService = new Map(
      enabledMappings.map((mapping) => [
        mapping.externalVariationId,
        mapping.pmuServiceId,
      ]),
    );
    const pmuServiceIds = [
      ...new Set(
        (booking.appointment_segments ?? [])
          .map((segment) =>
            variationToPmuService.get(segment.service_variation_id),
          )
          .filter(
            (id): id is number =>
              typeof id === 'number' && offeredServiceIds.has(id),
          ),
      ),
    ];
    if (!pmuServiceIds.length) {
      return skip('no booked service is mapped');
    }

    const appointmentDate = this.parseStartAt(booking.start_at);
    if (!appointmentDate) {
      return skip(`invalid start_at ${booking.start_at}`);
    }
    if (appointmentDate.getTime() < Date.now() - MAX_PAST_MS) {
      return skip('booking is in the past');
    }

    if (!booking.customer_id) {
      return skip('booking has no customer');
    }
    const squareCustomer = await this.callSquare(integration, () =>
      this.squareService.retrieveCustomer(accessToken, booking.customer_id),
    );
    if (!squareCustomer) {
      return skip('customer not available from Square');
    }
    if (!squareCustomer.email_address) {
      return skip('Square customer has no email address');
    }

    // Starter limits: checked before the client is added, so a booking over
    // the limit adds nothing; the artist is emailed about it
    const clientName = this.customerName(squareCustomer);
    const isNewClient = !(await this.customersService.isClientOfArtist(
      artistId,
      squareCustomer.email_address,
    ));
    try {
      const ctx = {
        source: 'square' as const,
        clientName,
        clientEmail: squareCustomer.email_address,
      };
      if (isNewClient) {
        await this.planLimits.assertCanAddClient(artist, {
          ...ctx,
          appointmentDate,
        });
      }
      await this.planLimits.assertCanAddAppointment(
        artist,
        appointmentDate,
        ctx,
      );
    } catch (error) {
      if (error instanceof PlanLimitException) {
        return skip(`Starter ${error.kind} limit reached`);
      }
      throw error;
    }

    const customer = await this.customersService.findOrCreateCustomerForArtist(
      artistId,
      {
        email: squareCustomer.email_address,
        name: clientName,
        phone: squareCustomer.phone_number,
      },
    );
    if (isNewClient) void this.planLimits.afterClientAdded(artist);

    try {
      const appointment = await this.appointmentsService.bookAppointment(
        appointmentDate,
        artistId,
        customer.id,
        pmuServiceIds,
        {
          notifyCustomer: true,
          source: { provider: IntegrationProvider.SQUARE, bookingId },
          limitSource: 'square',
        },
      );

      this.logger.log(
        `Square booking ${bookingId} imported as appointment ${appointment.id} for artist ${artistId}`,
      );
    } catch (error: any) {
      // a concurrent delivery of the same booking won the race
      if (error?.code === 11000) {
        return skip('already imported');
      }
      throw error;
    }
  }

  /**
   * Runs a Square call for this integration. Returns null when retrying
   * cannot help: the record no longer exists (404), Square rejected the
   * token (401), in which case the integration is flagged so the artist
   * sees the reconnect state, or any other client error (e.g. 403, 406)
   * that would fail identically on every redelivery. Timeouts (408), rate
   * limits (429), 5xx and network failures are rethrown so Square retries.
   */
  private async callSquare<T>(
    integration: IntegrationDocument,
    fn: () => Promise<T>,
  ): Promise<T | null> {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof SquareApiError && error.status === 404) {
        return null;
      }
      if (error instanceof SquareApiError && error.status === 401) {
        integration.status = IntegrationStatus.ERROR;
        integration.lastError = error.message;
        await integration.save();
        return null;
      }
      if (
        error instanceof SquareApiError &&
        error.status &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 408 &&
        error.status !== 429
      ) {
        this.logger.error(
          `Square call for artist ${integration.artistId} failed with ${error.status} (${error.message}); not retrying`,
        );
        return null;
      }
      throw error;
    }
  }

  private customerName(customer: SquareCustomer) {
    const fullName = [customer.given_name, customer.family_name]
      .filter(Boolean)
      .join(' ')
      .trim();

    return (
      fullName ||
      customer.nickname ||
      customer.email_address.split('@')[0] ||
      'Client'
    );
  }

  private async handleAuthorizationRevoked(event: SquareWebhookEvent) {
    if (!event.merchant_id) {
      return;
    }

    const result = await this.integrationModel.updateMany(
      {
        provider: IntegrationProvider.SQUARE,
        externalAccountId: event.merchant_id,
        status: { $ne: IntegrationStatus.DISCONNECTED },
      },
      {
        $set: {
          status: IntegrationStatus.DISCONNECTED,
          disconnectedAt: new Date(),
          lastError: 'Access was revoked from Square',
        },
        $unset: {
          accessToken: '',
          refreshToken: '',
          accessTokenExpiresAt: '',
        },
      },
    );

    this.logger.log(
      `Square authorization revoked for merchant ${event.merchant_id}; ${result.modifiedCount} integration(s) disconnected`,
    );
  }
}
