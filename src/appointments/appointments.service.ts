import type { ActorRef } from 'src/database/schema';
import type { IdCheckType } from 'src/database/schema/appointment.schema';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { InjectModel } from '@nestjs/mongoose';
import { Model, RootFilterQuery } from 'mongoose';
import {
  AppointmentDocument,
  CustomerDocument,
  FilledFormDocument,
  RelationshipDocument,
  ServiceDocument,
  UserDocument,
  ProductUsageDocument,
  PaymentRequestDocument,
} from 'src/database/schema';
import {
  ArtistAppointmentsQueryDto,
  EditAppointmentDto,
  PaginationParamsDto,
} from './dto';
import { artistAppointmentsFilter } from './appointment-search';
import { paginationMetaGenerator } from 'src/utils';
import { DateTime, IANAZone } from 'luxon';
import { FormsService } from 'src/forms/forms.service';
import {
  FilledFormStatus,
  PaymentRequestStatus,
  ProductUsageStatus,
} from 'src/enums';
import { UtilsService } from 'src/utils/utils.service';
import { AppConfigService } from 'src/config/config.service';
import { FormLinkIssuer } from 'src/form-links/form-link-issuer.service';
import { ClientNotesLogService } from 'src/client-messages/client-notes-log.service';
import { AddSource, PlanLimitsService } from 'src/plans/plan-limits.service';

@Injectable()
export class AppointmentsService {
  private readonly logger = new Logger(AppointmentsService.name);

  constructor(
    private utilsService: UtilsService,
    private readonly formsService: FormsService,
    private readonly config: AppConfigService,
    private readonly formLinkIssuer: FormLinkIssuer,
    private readonly notesLog: ClientNotesLogService,
    @InjectModel('appointments')
    private appointmentModel: Model<AppointmentDocument>,
    @InjectModel('relationships')
    private relationshipModel: Model<RelationshipDocument>,
    @InjectModel('users')
    private userModel: Model<UserDocument>,
    @InjectModel('filled-forms')
    private filledFormModel: Model<FilledFormDocument>,
    @InjectModel('product-usages')
    private productUsageModel: Model<ProductUsageDocument>,
    @InjectModel('customers')
    private customerModel: Model<CustomerDocument>,
    @InjectModel('services')
    private serviceModel: Model<ServiceDocument>,
    @InjectModel('payment-requests')
    private paymentRequestModel: Model<PaymentRequestDocument>,
    private readonly planLimits: PlanLimitsService,
  ) {}

  private checkAppointmentAuthorization(
    userId: string,
    appointment: AppointmentDocument,
  ) {
    if (appointment.artistId !== userId && appointment.customerId !== userId) {
      throw new ForbiddenException(
        `You are not allowed to perform this action`,
      );
    }
  }

  async getAllCustomerAppointmentsInAuthContext(
    customerId: string,
    artistId: string,
    options: PaginationParamsDto,
  ) {
    const { page = 1, limit = 10 } = options;
    const skip = (page - 1) * limit;

    const queryObject: RootFilterQuery<AppointmentDocument> = {
      customerId,
      artistId,
      deleted: false,
    };

    const docCount = await this.appointmentModel.countDocuments(queryObject);

    const metadata = paginationMetaGenerator(docCount, page, limit);

    const appointments = await this.appointmentModel
      .find(queryObject)
      .populate('filledForms', 'id status')
      .populate('serviceDetails', 'id service')
      .sort({ date: 'descending' })
      .skip(skip)
      .limit(limit);
    return { metadata, appointments };
  }

  async getAllArtistAppointments(
    artistId: string,
    options: ArtistAppointmentsQueryDto,
  ) {
    const { page = 1 } = options;
    // the apps send perPage
    const limit = Math.min(options.limit ?? options.perPage ?? 10, 100);
    const skip = (page - 1) * limit;

    const queryObject = await artistAppointmentsFilter(artistId, options, {
      appointments: this.appointmentModel,
      customers: this.customerModel,
      services: this.serviceModel,
    });

    const docCount = await this.appointmentModel.countDocuments(queryObject);

    const metadata = paginationMetaGenerator(docCount, page, limit);
    const appointments = await this.appointmentModel
      .find(queryObject)
      .populate('filledForms', 'id status')
      .populate('serviceDetails', 'id service')
      // the client's name, so the list needs no lookup per client
      .populate('customer', 'id info.client_name info.avatar_url')
      .sort({ date: options.sort === 'asc' ? 'ascending' : 'descending' })
      .skip(skip)
      .limit(limit);
    return { metadata, appointments };
  }

  async bookAppointment(
    appointmentDate: Date,
    artistId: string,
    customerId: string,
    services: number[],
    options?: {
      notifyCustomer?: boolean;
      // provider booking this appointment was imported from
      source?: { provider: string; bookingId: string };
      // booker's IANA zone, so automatic client emails go out in the daytime
      timeZone?: string;
      // who booked it: the owner or a team member
      createdBy?: ActorRef;
      // for the Starter limit: the artist in the app, a Square import, or
      // the client booking online (default: the artist)
      limitSource?: AddSource;
    },
  ) {
    // check if artist and customer have relationship
    const relationship = await this.relationshipModel.findOne({
      customerId,
      artistId,
    });

    if (!relationship) {
      throw new ForbiddenException(
        `Artist with id ${artistId} and customer with id ${customerId} have no relationship`,
      );
    }

    // check if artist offers selected services
    const artist = await this.userModel.findOne({ userId: artistId });

    if (!artist) {
      throw new NotFoundException(`artist with id ${artistId} not found`);
    }

    const artistServices = artist.services ?? [];

    const artistServiceIds = artistServices.map((service) => service.id);

    const servicesNotOffered = services.filter(
      (serviceId) => !artistServiceIds.includes(serviceId),
    );

    if (servicesNotOffered.length) {
      throw new BadRequestException(
        `artist does not offer these services- ${servicesNotOffered}`,
      );
    }

    if (appointmentDate < DateTime.now().minus({ day: 1 }).toJSDate()) {
      throw new BadRequestException(`Appointment can not be before today`);
    }

    // Starter: 5 appointments a month
    const limitSource = options?.limitSource ?? 'artist';
    const client =
      limitSource === 'artist'
        ? null
        : await this.customerModel
            .findOne({ id: customerId })
            .select('name email info.client_name')
            .lean<{
              name?: string;
              email?: string;
              info?: { client_name?: string };
            }>();
    await this.planLimits.assertCanAddAppointment(artist, appointmentDate, {
      source: limitSource,
      timeZone: options?.timeZone,
      clientName: client?.info?.client_name ?? client?.name,
      clientEmail: client?.email,
    });

    // removing duplicates from services array
    const servicesSet = new Set(services);
    const servicesForAppointment = Array.from(servicesSet);

    const appointment = await this.appointmentModel.create({
      date: appointmentDate,
      artistId,
      customerId,
      services: servicesForAppointment,
      id: randomUUID(),
      ...(options?.createdBy ? { createdBy: options.createdBy } : {}),
      ...(options?.timeZone && IANAZone.isValidZone(options.timeZone)
        ? { timeZone: options.timeZone }
        : {}),
      ...(options?.source
        ? {
            externalProvider: options.source.provider,
            externalBookingId: options.source.bookingId,
          }
        : {}),
    });

    const { forms } = await this.formsService.getFormTemplatesForAppointment(
      appointment.id,
    );

    // create filled forms for this appointment
    for (const i in forms) {
      const filledForm = new this.filledFormModel({
        id: randomUUID(),
        appointmentId: appointment.id,
        clientId: customerId,
        formTemplateId: forms[i].id,
        data: {},
        title: forms[i].title,
        status: FilledFormStatus.INCOMPLETE,
      });

      await filledForm.save();
    }

    appointment.formsToFillCount = forms.length;
    await appointment.save();

    void this.planLimits.afterAppointmentAdded(
      artist,
      appointmentDate,
      options?.timeZone,
    );

    if (options?.notifyCustomer) {
      this.notifyCustomerOfAppointment(appointment).catch((error) =>
        this.logger.error(
          ':: Unable to notify customer of appointemnt ::',
          JSON.stringify({ error }),
        ),
      );
    }

    return appointment;
  }

  private async notifyCustomerOfAppointment(
    appointmentDoc: AppointmentDocument,
  ) {
    await appointmentDoc.populate('artist');
    await appointmentDoc.populate('customer');
    await appointmentDoc.populate('serviceDetails');

    const [firstName] = appointmentDoc.customer.name.split(' ');

    const DOMAIN = this.config.get('CLIENT_BASE_URL');

    // https://business.pmuforms.com/#/taolak-llc/customer/appointments/7d1c9b49-e3a6-4c91-93bf-5f5d8650ecee
    const appointmentUrl = `${DOMAIN}/#/${appointmentDoc.artist.businessUri}/customer/appointments/${appointmentDoc.id}`;

    const customerName = `${firstName || ''}`;

    let servicesList = '';
    for (const service of appointmentDoc.serviceDetails) {
      servicesList += ` <li>${service.service}</li>`;
    }

    if (!appointmentDoc.customer.email) {
      return;
    }

    // no-login link (24 hours) as the main button; logging in still works
    // after it expires. If the link can't be made, fall back to logging in.
    const formLink = await this.formLinkIssuer
      .issue({
        appointmentId: appointmentDoc.id,
        artistId: appointmentDoc.artistId,
        customerId: appointmentDoc.customerId,
      })
      .catch((error) => {
        this.logger.error(
          ':: Unable to create form link for appointment email ::',
          JSON.stringify({ error }),
        );
        return null;
      });

    const callToAction = formLink
      ? `<p style="margin:20px 0 22px 0;font-size:16px;line-height:1.5;color:#111;">
                To help us prepare and give you the best experience, we need you to complete a few quick forms before your appointment. No login needed, just tap the button below.
              </p>

              <p style="text-align:left;margin:0 0 12px 0;">
                <!-- Button -->
                <a href="${formLink.url}" target="_blank" rel="noopener" style="display:inline-block;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:600;background:linear-gradient(180deg,#8e2d8e,#a654cd);color:#ffffff;box-shadow:0 6px 14px rgba(92,46,198,0.18);">
                  👉 Fill Out My Forms
                </a>
              </p>

              <p style="margin:0 0 26px 0;font-size:13px;line-height:1.5;color:#6b7280;">
                This button works for 24 hours. After that, you can <a href="${appointmentUrl}" target="_blank" rel="noopener" style="color:#8e2d8e;">log in to your PMU Forms account</a> to fill out your forms, or ask your artist for a new link.
              </p>`
      : `<p style="margin:20px 0 22px 0;font-size:16px;line-height:1.5;color:#111;">
                To help us prepare and give you the best experience, we need you to complete a few quick forms. Please log in to your PMU Forms dashboard to fill them out before your appointment.
              </p>

              <p style="text-align:left;margin:0 0 26px 0;">
                <!-- Button -->
                <a href="${appointmentUrl}" target="_blank" rel="noopener" style="display:inline-block;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:600;background:linear-gradient(180deg,#8e2d8e,#a654cd);color:#ffffff;box-shadow:0 6px 14px rgba(92,46,198,0.18);">
                  👉 Login to Complete Forms
                </a>
              </p>`;

    const subject = 'Complete Your Appointment Forms for your next PMU Service';
    const html = `<body>
        <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:600px;margin:32px auto;background:#ffffff;border-radius:8px;box-shadow:0 6px 18px rgba(17,24,39,0.08);overflow:hidden;">
          <tr>
            <td style="padding:24px 28px;">
              <!-- Greeting -->
              <p style="margin:0 0 16px 0;font-size:16px;line-height:1.5;">
                Hi <strong>${customerName}</strong>,
              </p>

              <!-- Intro -->
              <p style="margin:0 0 18px 0;font-size:16px;line-height:1.5;">
                Your appointment has been scheduled! 🎉
              </p>

              <!-- Details card -->
              <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #eef2ff;border-radius:6px;padding:12px;background:#fbfcff;">
                <tr>
                  <td style="padding:6px 10px;">
                    <p style="margin:0 0 8px 0;font-size:14px;color:#374151;"><strong>Date:</strong> <span style="color:#111;">${appointmentDoc.date.toDateString()}</span></p>
                    <p style="margin:0;font-size:14px;color:#374151;"><strong>Services:</strong> <span style="color:#111;"></span></p>
                    <ul> ${servicesList}</ul>
                  </td>
                </tr>
              </table>

              <!-- Call to action -->
              ${callToAction}

              <!-- Closing -->
              <p style="margin:0 0 6px 0;font-size:15px;color:#111;">
                Thank you, and we can’t wait to see you soon!
              </p>

              <p style="margin:0;font-size:15px;color:#6b7280;">
                Warmly,<br />
                <strong>The PMU Forms Team</strong>
              </p>
            </td>
          </tr>
        </table>
      </body>`;

    await this.utilsService.sendEmailOrThrow({
      to: appointmentDoc.customer.email,
      subject,
      message: html,
    });

    // the client's notes keep a record of every email sent to them
    await this.notesLog.logEmail({
      artistId: appointmentDoc.artistId,
      customerId: appointmentDoc.customerId,
      appointmentId: appointmentDoc.id,
      to: appointmentDoc.customer.email,
      subject,
      html,
      messageType: 'booking',
    });
  }

  async getCustomersAppointments(
    artistId: string,
    customerId: string,
    options: PaginationParamsDto,
  ) {
    const queryObject: RootFilterQuery<AppointmentDocument> = {
      artistId,
      customerId,
      deleted: false,
    };
    const { page = 1, limit = 10 } = options;
    const skip = (page - 1) * limit;

    const docCount = await this.appointmentModel.countDocuments(queryObject);

    const metadata = paginationMetaGenerator(docCount, page, limit);
    const appointments = await this.appointmentModel
      .find(queryObject)
      .populate('serviceDetails', 'id service')
      .sort({ date: 'desc' })
      .skip(skip)
      .limit(limit);

    return { metadata, appointments };
  }

  async deleteAppointment(userId: string, appointmentId: string) {
    const appointment = await this.appointmentModel.findOne({
      id: appointmentId,
      deleted: false,
    });

    if (!appointment) {
      throw new NotFoundException(
        `appointment with id ${appointmentId} not found`,
      );
    }

    this.checkAppointmentAuthorization(userId, appointment);

    if (appointment.signed) {
      throw new BadRequestException(`Appointment has already been signed`);
    }

    // products used on the client are part of their treatment record
    const hasProducts = await this.productUsageModel.exists({
      appointmentId,
      status: {
        $in: [ProductUsageStatus.ACTIVE, ProductUsageStatus.PENDING],
      },
    });
    if (hasProducts) {
      throw new BadRequestException(
        'This appointment has products recorded. Remove them before deleting the appointment.',
      );
    }

    // a collected payment (even one refunded later) is a financial record
    const hasPayment = await this.paymentRequestModel.exists({
      appointmentId,
      status: {
        $in: [PaymentRequestStatus.PAID, PaymentRequestStatus.REFUNDED],
      },
    });
    if (hasPayment) {
      throw new BadRequestException(
        "This appointment has a payment collected, so it can't be deleted.",
      );
    }

    // an open link could still be paid after the appointment is gone
    const hasOpenLink = await this.paymentRequestModel.exists({
      appointmentId,
      status: {
        $in: [PaymentRequestStatus.PENDING, PaymentRequestStatus.CREATING],
      },
    });
    if (hasOpenLink) {
      throw new BadRequestException(
        'This appointment has a payment link waiting to be paid. Cancel the link before deleting the appointment.',
      );
    }

    appointment.deleted = true;

    await appointment.save();

    return appointment;
  }

  async getAppointment(userId: string, appointmentId: string) {
    const appointment = await this.appointmentModel
      .findOne({
        id: appointmentId,
      })
      .populate('filledForms', 'id status')
      .populate('serviceDetails', 'id service');

    this.checkAppointmentAuthorization(userId, appointment);

    return appointment;
  }

  /** an appointment of this artist's, or a 404/403 */
  private async ownAppointment(artistId: string, appointmentId: string) {
    const appointment = await this.appointmentModel.findOne({
      id: appointmentId,
      deleted: { $ne: true },
    });
    if (!appointment) {
      throw new NotFoundException(
        `appointment with id ${appointmentId} not found`,
      );
    }
    if (artistId !== appointment.artistId) {
      throw new ForbiddenException(
        'You are not allowed to perform this action',
      );
    }
    return appointment;
  }

  /** that the artist looked at the client's ID; replaces an earlier check */
  async recordIdCheck(
    artistId: string,
    appointmentId: string,
    check: { idType: IdCheckType; over18: boolean },
    checkedBy?: ActorRef,
  ) {
    const appointment = await this.ownAppointment(artistId, appointmentId);
    appointment.idCheck = {
      idType: check.idType,
      over18: check.over18,
      checkedAt: new Date(),
      ...(checkedBy ? { checkedBy } : {}),
    };
    appointment.markModified('idCheck');
    await appointment.save();
    return appointment;
  }

  async clearIdCheck(artistId: string, appointmentId: string) {
    const appointment = await this.ownAppointment(artistId, appointmentId);
    appointment.idCheck = undefined;
    await appointment.save();
    return appointment;
  }

  async signAppointment(
    artistId: string,
    appointmentId: string,
    signatureUrl: string,
    // the artist doing the work; the signature stays the owner's
    performedBy?: ActorRef,
  ) {
    const appointment = await this.appointmentModel.findOne({
      id: appointmentId,
    });

    if (!appointment) {
      throw new NotFoundException(
        `appointment with id ${appointmentId}  not found`,
      );
    }

    if (artistId !== appointment.artistId) {
      throw new ForbiddenException(
        `You are not allowed to perfrom this acction`,
      );
    }

    if (appointment.signed) {
      throw new BadRequestException(`Appointment has already been signed`);
    }

    if (!appointment.allFormsCompleted) {
      throw new BadRequestException(
        `All forms for this appointment have not been flilled`,
      );
    }

    const filledFormsForAppointment = await this.filledFormModel.find({
      appointmentId,
    });

    for (const i in filledFormsForAppointment) {
      filledFormsForAppointment[i].status = FilledFormStatus.SIGNED;
      await filledFormsForAppointment[i].save();
    }

    appointment.signed = true;
    appointment.signature_url = signatureUrl;
    if (performedBy) appointment.performedBy = performedBy;

    await appointment.save();

    return appointment;
  }

  async editAppointment(
    userId: string,
    appointmentId: string,
    dto: EditAppointmentDto,
  ) {
    const { appointmentDate, services } = dto;
    const appointment = await this.appointmentModel.findOne({
      id: appointmentId,
    });

    if (!appointment) {
      throw new NotFoundException(
        `appointment with id ${appointmentId} not found `,
      );
    }

    this.checkAppointmentAuthorization(userId, appointment);

    if (appointment.signed) {
      throw new BadRequestException(`This appointment has already been signed`);
    }

    if (appointmentDate < new Date()) {
      throw new BadRequestException(`Appointment date must be after today`);
    }

    const artist = await this.userModel.findOne({
      userId: appointment.artistId,
    });

    const artistServices = artist.services ?? [];

    const artistServiceIds = artistServices.map((service) => service.id);

    const servicesNotOffered = services.filter(
      (serviceId) => !artistServiceIds.includes(serviceId),
    );

    if (servicesNotOffered.length) {
      throw new BadRequestException(
        `artist does not offer these services- ${servicesNotOffered}`,
      );
    }

    appointment.date = appointmentDate;
    appointment.services = services;

    await appointment.save();

    return appointment;
  }
}
