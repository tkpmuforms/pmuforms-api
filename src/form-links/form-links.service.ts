import type { ActorRef } from 'src/database/schema';
import {
  BadRequestException,
  ForbiddenException,
  GoneException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { randomUUID } from 'node:crypto';
import {
  AppointmentDocument,
  CustomerDocument,
  FilledFormDocument,
  FormLinkDocument,
  UserDocument,
} from 'src/database/schema';
import { FilledFormStatus } from 'src/enums';
import { FilledFormsService } from 'src/filled-forms/filled-forms.service';
import { FirebaseService } from 'src/firebase/firebase.service';
import { FormsService } from 'src/forms/forms.service';
import { FormLinkIssuer, hashFormLinkToken } from './form-link-issuer.service';

export {
  FORM_LINK_TTL_MS,
  hashFormLinkToken,
} from './form-link-issuer.service';

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

// client details the customer app pre-fills into "client information" sections
const AUTOFILL_INFO_KEYS = [
  'client_name',
  'date_of_birth',
  'home_address',
  'emergency_contact_name',
  'emergency_contact_phone',
  'cell_phone',
] as const;

const DONE_STATUSES = [FilledFormStatus.COMPLETED, FilledFormStatus.SIGNED];

export interface UploadedImage {
  buffer: Buffer;
  mimetype: string;
  size: number;
  originalname?: string;
}

@Injectable()
export class FormLinksService {
  constructor(
    @InjectModel('form-links')
    private formLinkModel: Model<FormLinkDocument>,
    @InjectModel('appointments')
    private appointmentModel: Model<AppointmentDocument>,
    @InjectModel('users') private userModel: Model<UserDocument>,
    @InjectModel('customers') private customerModel: Model<CustomerDocument>,
    @InjectModel('filled-forms')
    private filledFormModel: Model<FilledFormDocument>,
    private formsService: FormsService,
    private filledFormsService: FilledFormsService,
    private firebaseService: FirebaseService,
    private formLinkIssuer: FormLinkIssuer,
  ) {}

  private isSubscribed(artist: UserDocument) {
    return !!(artist.appStorePurchaseActive || artist.stripeSubscriptionActive);
  }

  /** Creates a new 24-hour link for one of the artist's appointments. */
  async createLink(
    artist: UserDocument,
    appointmentId: string,
    createdBy?: ActorRef,
  ) {
    const appointment = await this.appointmentModel.findOne({
      id: appointmentId,
      artistId: artist.userId,
      deleted: { $ne: true },
    });

    if (!appointment) {
      throw new NotFoundException(
        `appointment with id ${appointmentId} not found`,
      );
    }

    if (appointment.signed) {
      throw new BadRequestException(
        'This appointment has already been signed, so its forms can no longer be changed',
      );
    }

    if (!this.isSubscribed(artist)) {
      throw new ForbiddenException(
        'Artist Subscription Inactive. Please Subscribe',
      );
    }

    return this.formLinkIssuer.issue({
      appointmentId: appointment.id,
      artistId: artist.userId,
      customerId: appointment.customerId,
      createdBy,
    });
  }

  /** Everything a link grants access to, or a client-friendly error. */
  private async resolve(token: string) {
    const link = token
      ? await this.formLinkModel.findOne({
          tokenHash: hashFormLinkToken(token),
        })
      : null;

    if (!link) {
      throw new NotFoundException(
        'This form link is not valid. Please ask your artist for a new one.',
      );
    }

    if (link.expiresAt.getTime() <= Date.now()) {
      throw new GoneException(
        'This form link has expired. Please ask your artist for a new one.',
      );
    }

    const appointment = await this.appointmentModel.findOne({
      id: link.appointmentId,
    });

    if (
      !appointment ||
      appointment.deleted ||
      appointment.customerId !== link.customerId
    ) {
      throw new GoneException('This appointment is no longer available.');
    }

    const artist = await this.userModel.findOne({ userId: link.artistId });

    if (!artist) {
      throw new GoneException('This appointment is no longer available.');
    }

    if (!this.isSubscribed(artist)) {
      throw new ForbiddenException(
        "This studio's PMU Forms account is inactive. Please let your artist know.",
      );
    }

    return { link, appointment, artist };
  }

  private async getAppointmentForms(appointmentId: string) {
    const { forms } =
      await this.formsService.getFormTemplatesForAppointment(appointmentId);
    return forms;
  }

  private async getDoneFormIds(appointmentId: string, customerId: string) {
    const filledForms = await this.filledFormModel
      .find({ appointmentId, clientId: customerId })
      .select('formTemplateId status');

    return filledForms
      .filter((form) => DONE_STATUSES.includes(form.status))
      .map((form) => form.formTemplateId);
  }

  /**
   * What the customer app needs to render the forms. Answers the client has
   * already submitted are never sent back, so a link left open on a shared
   * device only reveals which forms are done, not what was written in them.
   */
  async getSession(token: string) {
    const { link, appointment, artist } = await this.resolve(token);

    const [customer, forms, completedFormIds] = await Promise.all([
      this.customerModel.findOne({ id: link.customerId }),
      this.getAppointmentForms(appointment.id),
      this.getDoneFormIds(appointment.id, link.customerId),
    ]);
    await appointment.populate('serviceDetails');

    link.lastUsedAt = new Date();
    await link.save();

    const info: Record<string, unknown> = {};
    for (const key of AUTOFILL_INFO_KEYS) {
      if (customer?.info?.[key]) {
        info[key] = customer.info[key];
      }
    }

    return {
      expiresAt: link.expiresAt,
      business: {
        name: artist.businessName,
      },
      client: { name: customer?.name ?? '', info },
      appointment: {
        id: appointment.id,
        date: appointment.date,
        services: (appointment.serviceDetails ?? []).map(
          (service) => service.service,
        ),
        signed: !!appointment.signed,
      },
      forms,
      completedFormIds,
    };
  }

  async submitForm(
    token: string,
    formTemplateId: string,
    data: Record<string, unknown>,
  ) {
    const { link, appointment } = await this.resolve(token);

    const forms = await this.getAppointmentForms(appointment.id);
    if (!forms.some((form) => form.id === formTemplateId)) {
      throw new NotFoundException('This form is not part of the appointment.');
    }

    // a link must not be able to overwrite answers that are already complete
    const done = await this.getDoneFormIds(appointment.id, link.customerId);
    if (done.includes(formTemplateId)) {
      throw new BadRequestException('This form has already been completed.');
    }

    const filledForm = await this.filledFormsService.submitForm(
      appointment.id,
      link.customerId,
      formTemplateId,
      data,
      { formLinkId: link.id },
    );

    link.lastUsedAt = new Date();
    await link.save();

    return {
      formTemplateId,
      completed: DONE_STATUSES.includes(filledForm.status),
    };
  }

  async uploadImage(token: string, file?: UploadedImage) {
    const { link } = await this.resolve(token);

    if (!file?.buffer?.length) {
      throw new BadRequestException('No image was uploaded.');
    }

    if (!file.mimetype?.startsWith('image/')) {
      throw new BadRequestException('Only image files can be uploaded.');
    }

    if (file.size > MAX_IMAGE_BYTES) {
      throw new BadRequestException('Images must be 5 MB or smaller.');
    }

    const extension = file.mimetype.split('/')[1]?.replace(/[^a-z0-9]/gi, '');
    const url = await this.firebaseService.uploadFile({
      path: `images/${link.customerId}/${randomUUID()}${
        extension ? `.${extension}` : ''
      }`,
      data: file.buffer,
      contentType: file.mimetype,
    });

    return { url };
  }
}
