import type { ActorRef } from 'src/database/schema';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { createHash, randomUUID } from 'node:crypto';
import { ClientNotesLogService } from 'src/client-messages/client-notes-log.service';
import { renderPaymentRequestEmail } from 'src/client-messages/email';
import {
  AppointmentDocument,
  CustomerDocument,
  IntegrationDocument,
  PaymentRequest,
  PaymentRequestDocument,
  UserDocument,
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
  SQUARE_PAYMENT_SCOPES,
  SquareApiError,
  SquareService,
} from '../square/square.service';
import { SquarePayment } from '../square/square.types';
import { CreatePaymentRequestDto } from './dto';
import { formatMoney, fromMinorUnits, toMinorUnits } from './money';

/** A request stuck in "creating" this long is assumed abandoned and retried. */
const STALE_CREATE_MS = 2 * 60 * 1000;
const EMAIL_MESSAGE_TYPE = 'payment-request';

const fail = (status: HttpStatus, code: string, message: string) => {
  const body = { statusCode: status, code, message };
  switch (status) {
    case HttpStatus.CONFLICT:
      return new ConflictException(body);
    case HttpStatus.NOT_FOUND:
      return new NotFoundException(body);
    default:
      return new BadRequestException(body);
  }
};

const KIND_LABEL: Record<PaymentRequestKind, string> = {
  [PaymentRequestKind.DEPOSIT]: 'Deposit',
  [PaymentRequestKind.PAYMENT]: 'Payment',
};

/**
 * Payment requests collected through Square payment links. The client pays
 * on Square's own checkout page and the money goes to the artist's Square
 * account; PMU Forms only keeps track of whether it was paid.
 */
@Injectable()
export class PaymentRequestsService {
  private readonly logger = new Logger(PaymentRequestsService.name);

  constructor(
    @InjectModel('payment-requests')
    private readonly requestModel: Model<PaymentRequestDocument>,
    @InjectModel('integrations')
    private readonly integrationModel: Model<IntegrationDocument>,
    @InjectModel('appointments')
    private readonly appointmentModel: Model<AppointmentDocument>,
    @InjectModel('customers')
    private readonly customerModel: Model<CustomerDocument>,
    @InjectModel('users')
    private readonly userModel: Model<UserDocument>,
    private readonly squareService: SquareService,
    private readonly integrationsService: IntegrationsService,
    private readonly utilsService: UtilsService,
    private readonly notesLog: ClientNotesLogService,
  ) {}

  // ---------------------------------------------------------------- status

  /** Whether this artist can take payments, for the UI to explain what's missing. */
  async squareStatus(artistId: string) {
    const integration = await this.findIntegration(artistId);
    const connected = integration?.status === IntegrationStatus.CONNECTED;
    const paymentsEnabled = connected && this.hasPaymentScopes(integration);

    let location: { name: string | null; currency: string | null } = {
      name: null,
      currency: null,
    };
    if (paymentsEnabled) {
      try {
        const token =
          await this.integrationsService.getValidSquareAccessToken(integration);
        const main = await this.squareService.getMainLocation(token);
        location = { name: main.name ?? null, currency: main.currency ?? null };
      } catch (error: any) {
        this.logger.warn(
          `Couldn't read the Square location for ${artistId}: ${error?.message}`,
        );
      }
    }

    return {
      connected,
      // connected before payments existed: Square must be connected again to grant them
      reconnectRequired:
        !!integration &&
        (integration.status === IntegrationStatus.ERROR ||
          (connected && !paymentsEnabled)),
      paymentsEnabled,
      accountName: integration?.externalAccountName ?? null,
      locationName: location.name,
      currency: location.currency,
    };
  }

  // ------------------------------------------------------------------ read

  async listForAppointment(artistId: string, appointmentId: string) {
    const requests = await this.requestModel
      .find({
        artistId,
        appointmentId,
        status: { $ne: PaymentRequestStatus.CREATING },
      })
      .sort({ createdAt: -1 })
      .lean();

    return requests.map((r) => this.present(r));
  }

  // ---------------------------------------------------------------- create

  async create(
    artistId: string,
    dto: CreatePaymentRequestDto,
    // who asked for it: the owner or a team member
    createdBy?: ActorRef,
  ) {
    const existing = await this.requestModel.findOne({
      artistId,
      requestId: dto.requestId,
    });
    if (existing && existing.status !== PaymentRequestStatus.CREATING) {
      return { request: this.present(existing), emailSent: false };
    }
    if (
      existing &&
      Date.now() - existing.createdAt.getTime() < STALE_CREATE_MS
    ) {
      throw fail(
        HttpStatus.CONFLICT,
        'payment_request_in_progress',
        'This payment link is still being created. Try again in a moment.',
      );
    }

    const appointment = await this.findAppointment(artistId, dto.appointmentId);
    const customer = await this.customerModel
      .findOne({ id: appointment.customerId })
      .lean();
    if (!customer) {
      throw fail(
        HttpStatus.NOT_FOUND,
        'client_not_found',
        "This appointment's client could not be found.",
      );
    }

    const integration = await this.requirePaymentsIntegration(artistId);
    const token =
      await this.integrationsService.getValidSquareAccessToken(integration);
    const location = await this.squareCall(integration, () =>
      this.squareService.getMainLocation(token),
    );
    const currency = (location.currency ?? 'USD').toUpperCase();

    const amount = toMinorUnits(dto.amount, currency);
    if (amount === null || amount <= 0) {
      throw fail(
        HttpStatus.BAD_REQUEST,
        'invalid_amount',
        `Enter an amount greater than zero in ${currency}.`,
      );
    }

    const services = (appointment.serviceDetails ?? [])
      .map((s) => s.service)
      .filter(Boolean)
      .join(', ');
    const when = this.appointmentDate(appointment);
    const title = [
      `${KIND_LABEL[dto.kind]}${services ? `: ${services}` : ''}`,
      when,
    ]
      .join(' · ')
      .slice(0, 255);

    // Claim the requestId first; the unique index stops a double submit
    // from creating two links.
    let request: PaymentRequestDocument;
    if (existing) {
      request = existing;
    } else {
      try {
        request = await this.requestModel.create({
          id: randomUUID(),
          artistId,
          appointmentId: appointment.id,
          customerId: appointment.customerId,
          requestId: dto.requestId,
          kind: dto.kind,
          status: PaymentRequestStatus.CREATING,
          amount,
          currency,
          title,
          note: dto.note || undefined,
          provider: IntegrationProvider.SQUARE,
          merchantId: integration.externalAccountId,
          locationId: location.id,
          createdBy: createdBy?.id ?? artistId,
        });
      } catch (error: any) {
        if (error?.code === 11000) {
          return this.create(artistId, dto);
        }
        throw error;
      }
    }

    let link;
    try {
      link = await this.squareCall(integration, () =>
        this.squareService.createPaymentLink(token, {
          // derived from the requestId, so a retry after a lost response
          // gets the same link back from Square instead of a second one
          idempotencyKey: this.idempotencyKey(artistId, dto.requestId),
          locationId: location.id,
          title,
          amount,
          currency,
          paymentNote: `PMU Forms ${KIND_LABEL[dto.kind].toLowerCase()} ${request.id}`,
          buyerEmail: this.usableEmail(customer.email),
        }),
      );
    } catch (error) {
      // free the requestId so the artist can simply try again
      await this.requestModel.deleteOne({
        id: request.id,
        status: PaymentRequestStatus.CREATING,
      });
      throw error;
    }

    request = await this.requestModel.findOneAndUpdate(
      { id: request.id },
      {
        $set: {
          status: PaymentRequestStatus.PENDING,
          paymentLinkId: link.id,
          orderId: link.order_id,
          url: link.url,
        },
      },
      { new: true },
    );

    let emailSent = false;
    let emailError: string | null = null;
    if (dto.sendEmail !== false) {
      try {
        request = await this.email(request, appointment, customer);
        emailSent = true;
      } catch (error: any) {
        emailError =
          error?.response?.message ?? error?.message ?? 'Email failed';
      }
    }

    return { request: this.present(request), emailSent, emailError };
  }

  // ------------------------------------------------------------ send again

  async resend(artistId: string, id: string) {
    const request = await this.findRequest(artistId, id);
    if (request.status !== PaymentRequestStatus.PENDING) {
      throw fail(
        HttpStatus.CONFLICT,
        'payment_request_closed',
        `This request is ${request.status}, so there is nothing to send.`,
      );
    }
    const appointment = await this.findAppointment(
      artistId,
      request.appointmentId,
    );
    const customer = await this.customerModel
      .findOne({ id: request.customerId })
      .lean();
    const updated = await this.email(request, appointment, customer);
    return { request: this.present(updated) };
  }

  // ---------------------------------------------------------------- cancel

  async cancel(artistId: string, id: string) {
    let request = await this.findRequest(artistId, id);
    if (request.status === PaymentRequestStatus.CANCELED) {
      return { request: this.present(request) };
    }
    if (request.status !== PaymentRequestStatus.PENDING) {
      throw fail(
        HttpStatus.CONFLICT,
        'payment_request_closed',
        `This request is ${request.status} and can't be canceled. Refunds are made in Square.`,
      );
    }

    const integration = await this.requirePaymentsIntegration(artistId);
    const token =
      await this.integrationsService.getValidSquareAccessToken(integration);

    // the client may have paid moments ago
    request = await this.syncWith(request, integration, token);
    if (request.status !== PaymentRequestStatus.PENDING) {
      throw fail(
        HttpStatus.CONFLICT,
        'payment_request_paid',
        'The client has already paid this request.',
      );
    }

    if (request.paymentLinkId) {
      try {
        await this.squareCall(integration, () =>
          this.squareService.deletePaymentLink(token, request.paymentLinkId),
        );
      } catch (error: any) {
        // already gone on Square's side is fine
        if (!(error?.status === HttpStatus.NOT_FOUND)) throw error;
      }
    }

    const updated = await this.requestModel.findOneAndUpdate(
      { id: request.id, status: PaymentRequestStatus.PENDING },
      {
        $set: {
          status: PaymentRequestStatus.CANCELED,
          canceledAt: new Date(),
        },
      },
      { new: true },
    );
    return { request: this.present(updated ?? request) };
  }

  // ------------------------------------------------------------------ sync

  /** Re-reads the payment from Square (the "Refresh" button). */
  async refresh(artistId: string, id: string) {
    const request = await this.findRequest(artistId, id);
    const integration = await this.requirePaymentsIntegration(artistId);
    const token =
      await this.integrationsService.getValidSquareAccessToken(integration);
    const updated = await this.syncWith(request, integration, token);
    return { request: this.present(updated) };
  }

  /**
   * Square webhook for a payment or refund on one of our links. Throws only
   * for failures a retry could fix, so Square redelivers.
   */
  async handleSquareEvent(merchantId: string | undefined, orderId: string) {
    if (!merchantId || !orderId) return;

    const requests = await this.requestModel.find({
      merchantId,
      orderId,
      status: { $ne: PaymentRequestStatus.CREATING },
    });

    for (const request of requests) {
      const integration = await this.findIntegration(request.artistId);
      if (!integration || integration.status !== IntegrationStatus.CONNECTED) {
        this.logger.warn(
          `Payment event for request ${request.id}, but its Square connection is gone`,
        );
        continue;
      }
      try {
        const token =
          await this.integrationsService.getValidSquareAccessToken(integration);
        await this.syncWith(request, integration, token);
      } catch (error: any) {
        // Square or the network having a moment: let Square retry
        const retryable =
          error instanceof BadGatewayException ||
          (error instanceof SquareApiError &&
            (!error.status || error.status >= 500 || error.status === 429));
        if (retryable) throw error;
        this.logger.error(
          `Couldn't sync payment request ${request.id}: ${error?.message}`,
        );
      }
    }
  }

  private async syncWith(
    request: PaymentRequestDocument,
    integration: IntegrationDocument,
    token: string,
  ): Promise<PaymentRequestDocument> {
    if (!request.orderId) return request;

    const order = await this.squareCall(integration, () =>
      this.squareService.retrieveOrder(token, request.orderId),
    );

    let paid: SquarePayment | undefined;
    for (const tender of order.tenders ?? []) {
      if (!tender.payment_id) continue;
      const payment = await this.squareCall(integration, () =>
        this.squareService.retrievePayment(token, tender.payment_id),
      );
      if (payment.status === 'COMPLETED') {
        paid = payment;
        break;
      }
    }

    const $set: Partial<PaymentRequest> = { lastSyncedAt: new Date() };
    if (paid) {
      const amountPaid =
        paid.total_money?.amount ?? paid.amount_money?.amount ?? request.amount;
      const amountRefunded = paid.refunded_money?.amount ?? 0;
      Object.assign($set, {
        status:
          amountRefunded >= amountPaid
            ? PaymentRequestStatus.REFUNDED
            : PaymentRequestStatus.PAID,
        paymentId: paid.id,
        amountPaid,
        amountRefunded,
        receiptUrl: paid.receipt_url,
        paidAt: new Date(paid.updated_at ?? paid.created_at ?? Date.now()),
      });
    } else if (
      order.state === 'CANCELED' &&
      request.status === PaymentRequestStatus.PENDING
    ) {
      Object.assign($set, {
        status: PaymentRequestStatus.CANCELED,
        canceledAt: new Date(),
      });
    }

    const updated = await this.requestModel.findOneAndUpdate(
      { id: request.id },
      { $set },
      { new: true },
    );
    if (paid && request.status === PaymentRequestStatus.PENDING) {
      this.logger.log(`Payment request ${request.id} paid`);
    }
    return updated ?? request;
  }

  // --------------------------------------------------------------- helpers

  private async email(
    request: PaymentRequestDocument,
    appointment: AppointmentDocument,
    customer: Pick<CustomerDocument, 'email' | 'name' | 'info'> | null,
  ) {
    const to = this.usableEmail(customer?.email);
    if (!to) {
      throw fail(
        HttpStatus.BAD_REQUEST,
        'no_client_email',
        'This client has no email address. Copy the link and send it another way.',
      );
    }

    const artist = await this.userModel
      .findOne({ userId: request.artistId })
      .lean();
    const businessName = artist?.businessName || 'Your artist';
    const firstName =
      (customer.info?.client_name || customer.name || '')
        .trim()
        .split(/\s+/)[0] || 'there';
    const kind = KIND_LABEL[request.kind].toLowerCase();
    const money = formatMoney(request.amount, request.currency);
    const subject = `${businessName}: ${KIND_LABEL[request.kind]} request (${money})`;
    const html = renderPaymentRequestEmail({
      firstName,
      businessName,
      description: `${kind} of ${money}`,
      appointmentDate: this.appointmentDate(appointment),
      note: request.note,
      url: request.url,
    });

    await this.utilsService.sendEmailOrThrow({
      to,
      subject,
      message: html,
      fromName: businessName,
      replyTo: artist?.email,
    });

    try {
      await this.notesLog.logEmail({
        artistId: request.artistId,
        customerId: request.customerId,
        appointmentId: request.appointmentId,
        to,
        subject,
        html,
        messageType: EMAIL_MESSAGE_TYPE,
      });
    } catch (error: any) {
      this.logger.warn(
        `Couldn't log payment email to notes: ${error?.message}`,
      );
    }

    return this.requestModel.findOneAndUpdate(
      { id: request.id },
      { $set: { sentTo: to, lastSentAt: new Date() } },
      { new: true },
    );
  }

  private present(r: PaymentRequest) {
    return {
      id: r.id,
      appointmentId: r.appointmentId,
      customerId: r.customerId,
      kind: r.kind,
      status: r.status,
      amount: fromMinorUnits(r.amount, r.currency),
      amountLabel: formatMoney(r.amount, r.currency),
      currency: r.currency,
      title: r.title,
      note: r.note ?? null,
      url: r.status === PaymentRequestStatus.PENDING ? (r.url ?? null) : null,
      amountPaid:
        r.amountPaid != null ? fromMinorUnits(r.amountPaid, r.currency) : null,
      amountRefunded: r.amountRefunded
        ? fromMinorUnits(r.amountRefunded, r.currency)
        : null,
      receiptUrl: r.receiptUrl ?? null,
      paidAt: r.paidAt ?? null,
      sentTo: r.sentTo ?? null,
      lastSentAt: r.lastSentAt ?? null,
      canceledAt: r.canceledAt ?? null,
      createdAt: r.createdAt,
    };
  }

  private hasPaymentScopes(integration: IntegrationDocument) {
    const granted = new Set(integration.scopes ?? []);
    return SQUARE_PAYMENT_SCOPES.every((scope) => granted.has(scope));
  }

  private findIntegration(artistId: string) {
    return this.integrationModel
      .findOne({ artistId, provider: IntegrationProvider.SQUARE })
      .select('+accessToken +refreshToken');
  }

  private async requirePaymentsIntegration(artistId: string) {
    const integration = await this.findIntegration(artistId);
    if (!integration || integration.status === IntegrationStatus.DISCONNECTED) {
      throw fail(
        HttpStatus.CONFLICT,
        'square_not_connected',
        'Connect Square in Integrations to request payments.',
      );
    }
    if (
      integration.status !== IntegrationStatus.CONNECTED ||
      !this.hasPaymentScopes(integration)
    ) {
      throw fail(
        HttpStatus.CONFLICT,
        'square_reconnect_required',
        'Reconnect Square in Integrations to allow PMU Forms to request payments.',
      );
    }
    return integration;
  }

  /** Runs a Square call, turning its errors into ones the artist can act on. */
  private async squareCall<T>(
    integration: IntegrationDocument,
    call: () => Promise<T>,
  ): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof SquareApiError) {
        if (error.status === 403) {
          throw fail(
            HttpStatus.CONFLICT,
            'square_reconnect_required',
            'Reconnect Square in Integrations to allow PMU Forms to request payments.',
          );
        }
        if (error.status === 400 || error.status === 422) {
          throw fail(HttpStatus.BAD_REQUEST, 'square_rejected', error.message);
        }
        if (error.status === 404) throw error;
      }
      // 401 marks the connection broken; anything else is "try again"
      return this.integrationsService.handleSquareError(integration, error, [
        401,
      ]);
    }
  }

  private async findAppointment(artistId: string, appointmentId: string) {
    const appointment = await this.appointmentModel
      .findOne({ id: appointmentId, artistId, deleted: { $ne: true } })
      .populate('serviceDetails');
    if (!appointment) {
      throw fail(
        HttpStatus.NOT_FOUND,
        'appointment_not_found',
        'Appointment not found.',
      );
    }
    return appointment;
  }

  private async findRequest(
    artistId: string,
    id: string,
  ): Promise<PaymentRequestDocument> {
    const request = await this.requestModel.findOne({
      id,
      artistId,
      status: { $ne: PaymentRequestStatus.CREATING },
    });
    if (!request) {
      throw fail(
        HttpStatus.NOT_FOUND,
        'payment_request_not_found',
        'Payment request not found.',
      );
    }
    return request;
  }

  private appointmentDate(appointment: AppointmentDocument) {
    try {
      return appointment.date.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        timeZone: appointment.timeZone || 'UTC',
      });
    } catch {
      return appointment.date.toISOString().slice(0, 10);
    }
  }

  private idempotencyKey(artistId: string, requestId: string) {
    return createHash('sha256')
      .update(`payment-request:${artistId}:${requestId}`)
      .digest('hex');
  }

  private usableEmail(email?: string | null) {
    const value = email?.trim();
    return value && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
      ? value
      : undefined;
  }
}
