import {
  BadRequestException,
  ForbiddenException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { DateTime } from 'luxon';
import { Model } from 'mongoose';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { AppConfigService } from 'src/config/config.service';
import {
  AppointmentDocument,
  ClientMessageDocument,
} from 'src/database/schema';
import {
  ClientMessageStatus,
  ClientMessageTrigger,
  ClientMessageType,
  FormTemplateType,
} from 'src/enums';
import { FormLinkIssuer } from 'src/form-links/form-link-issuer.service';
import { FirebaseService } from 'src/firebase/firebase.service';
import {
  MAX_IMAGE_BYTES,
  UploadedImage,
} from 'src/form-links/form-links.service';
import { FormsService } from 'src/forms/forms.service';
import { UtilsService } from 'src/utils/utils.service';
import {
  AiComposerService,
  CareKind,
  checkInDraftSchema,
} from './ai-composer.service';
import { ClientNotesLogService } from './client-notes-log.service';
import {
  CareContent,
  careContentSchema,
  formTemplatesToSections,
  sectionsToPlainText,
} from './care-content';
import {
  renderCareEmail,
  renderCheckInEmail,
  renderFormNudgeEmail,
} from './email';

export type ContentSource = 'ai' | 'template' | 'artist';

export interface CareDraft {
  content: CareContent | null;
  source: ContentSource | null;
  // whether the artist has a pre-care / care form for these services
  hasForm: boolean;
  // titles of the forms the instructions came from, so the artist can see
  // exactly which form a service is linked to
  formTitles: string[];
  // AI was asked for but failed, so this is the form as written
  aiFailed: boolean;
  aiAvailable: boolean;
  to: string | null;
}

export type DelayUnit = 'days' | 'weeks' | 'months';

// how far ahead a healing check-in can be scheduled
export const CHECK_IN_DELAY_LIMITS: Record<DelayUnit, number> = {
  days: 90,
  weeks: 26,
  months: 12,
};

const PHOTO_LINK_TTL_DAYS = 30;
export const MAX_PHOTOS_PER_CHECK_IN = 5;

const hashToken = (token: string) =>
  createHash('sha256').update(token).digest('hex');

export interface CheckInRequest {
  amount: number;
  unit: DelayUnit;
  requestPhoto: boolean;
  subject: string;
  message: string;
}

export interface CheckInDraft {
  subject: string;
  message: string;
  source: 'ai' | 'template';
  aiAvailable: boolean;
  // AI was asked for but failed, so this is the standard message
  aiFailed: boolean;
  to: string | null;
  // when it would go out for this delay
  sendAt: Date;
}

const CARE_MESSAGE_TYPE: Record<CareKind, ClientMessageType> = {
  'pre-care': ClientMessageType.PRE_CARE,
  aftercare: ClientMessageType.AFTERCARE,
};

const CARE_FORM_TYPE: Record<CareKind, FormTemplateType> = {
  'pre-care': FormTemplateType.PRE_CARE,
  aftercare: FormTemplateType.CARE,
};

@Injectable()
export class ClientMessagesService {
  private readonly logger = new Logger(ClientMessagesService.name);

  constructor(
    @InjectModel('appointments')
    private appointmentModel: Model<AppointmentDocument>,
    @InjectModel('client-messages')
    private clientMessageModel: Model<ClientMessageDocument>,
    private readonly formsService: FormsService,
    private readonly formLinkIssuer: FormLinkIssuer,
    private readonly utilsService: UtilsService,
    private readonly ai: AiComposerService,
    private readonly config: AppConfigService,
    private readonly notesLog: ClientNotesLogService,
    private readonly firebaseService: FirebaseService,
  ) {}

  // ---------------------------------------------------------------- artist

  async listForAppointment(artistId: string, appointmentId: string) {
    await this.getArtistAppointment(artistId, appointmentId);

    const messages = await this.clientMessageModel
      .find({ appointmentId })
      .select('-html -photoTokenHash')
      .sort({ createdAt: -1 });

    return messages;
  }

  /**
   * What would be sent, for the artist to review and edit. Pre-care defaults
   * to the form as written; aftercare (and pre-care with useAi) is written by
   * AI from the form, falling back to the form text.
   */
  async previewCare(
    artistId: string,
    appointmentId: string,
    kind: CareKind,
    options?: { useAi?: boolean },
  ): Promise<CareDraft> {
    const appointment = await this.getArtistAppointment(
      artistId,
      appointmentId,
    );
    await this.populate(appointment);

    const useAi = options?.useAi ?? kind === 'aftercare';
    const draft = await this.buildCareContent(appointment, kind, { useAi });

    return {
      ...draft,
      aiAvailable: this.ai.enabled,
      to: appointment.customer?.email ?? null,
    };
  }

  /** Sends pre-care or aftercare now. `content` is the artist's edited copy. */
  async sendCareNow(
    artistId: string,
    appointmentId: string,
    kind: CareKind,
    content?: unknown,
  ) {
    const appointment = await this.getArtistAppointment(
      artistId,
      appointmentId,
    );
    await this.populate(appointment);

    let body: CareContent;
    let source: ContentSource;

    if (content) {
      body = this.parseArtistContent(content);
      source = 'artist';
    } else {
      const draft = await this.buildCareContent(appointment, kind, {
        useAi: kind === 'aftercare',
      });
      if (!draft.content) {
        throw new BadRequestException(
          `There is no ${kind} form for these services yet. Write the instructions before sending.`,
        );
      }
      body = draft.content;
      source = draft.source;
    }

    return this.deliverCare(appointment, kind, body, source, {
      trigger: ClientMessageTrigger.MANUAL,
    });
  }

  /**
   * The step after signing: the procedure is done. Optionally emails
   * aftercare right away (the artist's edited copy, or composed now).
   */
  /**
   * Ends the appointment, and optionally emails aftercare now and schedules
   * a healing check-in, in one step. The check-in is checked before anything
   * happens, so a mistake in it can't leave the appointment half done.
   */
  async completeAppointment(
    artistId: string,
    appointmentId: string,
    options: {
      sendAftercare: boolean;
      aftercare?: unknown;
      checkIn?: CheckInRequest;
    },
  ) {
    const appointment = await this.getArtistAppointment(
      artistId,
      appointmentId,
    );

    if (appointment.completedAt) {
      throw new BadRequestException('This appointment is already complete');
    }
    // the procedure comes after the client's forms are signed
    if (!appointment.signed) {
      throw new BadRequestException(
        'Sign the forms before marking the appointment complete',
      );
    }

    const checkIn = options.checkIn
      ? await this.prepareCheckIn(appointment, options.checkIn)
      : null;

    // claim completion first so a double tap can't send aftercare twice
    const claimed = await this.appointmentModel.findOneAndUpdate(
      { id: appointmentId, completedAt: null, signed: true },
      { $set: { completedAt: new Date() } },
      { new: true },
    );
    if (!claimed) {
      throw new BadRequestException('This appointment is already complete');
    }

    // the procedure is done either way; anything that didn't go through is
    // reported so the artist can retry it from the appointment
    let aftercare: ClientMessageDocument | null = null;
    let aftercareError: string | null = null;
    if (options.sendAftercare) {
      try {
        aftercare = await this.sendCareNow(
          artistId,
          appointmentId,
          'aftercare',
          options.aftercare,
        );
      } catch (error) {
        aftercareError = (error as Error).message;
      }
    }

    let scheduled: ReturnType<ClientMessagesService['withoutSecrets']> | null =
      null;
    let checkInError: string | null = null;
    if (checkIn) {
      try {
        scheduled = await this.createCheckIn(appointment, checkIn);
      } catch (error) {
        checkInError = (error as Error).message;
      }
    }

    return {
      appointment: claimed,
      aftercare,
      aftercareError,
      checkIn: scheduled,
      checkInError,
    };
  }

  // ------------------------------------------------------ healing check-in

  /**
   * A check-in message for the artist to edit: AI-written for the stage of
   * healing at send time when available, otherwise a standard message.
   */
  async draftCheckIn(
    artistId: string,
    appointmentId: string,
    options: {
      amount: number;
      unit: DelayUnit;
      requestPhoto: boolean;
      useAi?: boolean;
    },
  ): Promise<CheckInDraft> {
    const appointment = await this.getArtistAppointment(
      artistId,
      appointmentId,
    );
    await this.populate(appointment);

    const zone = await this.zoneFor(appointment, new Map());
    const sendAt = this.checkInSendAt(new Date(), options, zone);
    const services = (appointment.serviceDetails ?? []).map((s) => s.service);
    const firstName = this.firstName(appointment);
    const useAi = options.useAi ?? true;

    const base = {
      aiAvailable: this.ai.enabled,
      to: appointment.customer?.email ?? null,
      sendAt,
    };

    if (useAi) {
      const procedureAt =
        appointment.completedAt ??
        (appointment.date <= new Date() ? appointment.date : null);
      const composed = await this.ai.composeCheckIn({
        services,
        daysSinceProcedure: procedureAt
          ? Math.max(
              0,
              Math.round(
                (sendAt.getTime() - procedureAt.getTime()) / 86_400_000,
              ),
            )
          : null,
        requestPhoto: options.requestPhoto,
        clientFirstName: firstName,
        businessName: this.signOff(appointment),
      });
      if (composed) {
        return {
          subject: composed.subject,
          message: composed.message,
          source: 'ai',
          aiFailed: false,
          ...base,
        };
      }
    }

    const service = services.join(' & ') || 'new brows';
    return {
      subject: `How is your ${service} healing?`,
      message: [
        `Hi ${firstName},`,
        `Just checking in to see how your ${service} is healing. Remember not to pick or scratch, and keep the area clean and dry while it settles.`,
        options.requestPhoto
          ? "I'd love to see how it's coming along. Use the button below to send me a quick photo."
          : '',
        'If you have any questions at all, just reply to this email.',
      ]
        .filter(Boolean)
        .join('\n\n'),
      source: 'template',
      aiFailed: useAi && this.ai.enabled,
      ...base,
    };
  }

  /** Schedules the artist's check-in to go out after the chosen delay. */
  async scheduleCheckIn(
    artistId: string,
    appointmentId: string,
    options: CheckInRequest,
  ) {
    const appointment = await this.getArtistAppointment(
      artistId,
      appointmentId,
    );
    const prepared = await this.prepareCheckIn(appointment, options);
    return this.createCheckIn(appointment, prepared);
  }

  /** Checks a check-in request and works out when it goes out. */
  private async prepareCheckIn(
    appointment: AppointmentDocument,
    options: CheckInRequest,
  ) {
    await this.populate(appointment);
    const to = appointment.customer?.email;
    if (!to) {
      throw new BadRequestException('This client has no email address');
    }

    const parsed = checkInDraftSchema.safeParse({
      subject: options.subject,
      message: options.message,
    });
    if (!parsed.success) {
      throw new BadRequestException('Add a subject and a message');
    }

    const zone = await this.zoneFor(appointment, new Map());
    return {
      to,
      subject: parsed.data.subject,
      message: parsed.data.message,
      requestPhoto: options.requestPhoto,
      sendAt: this.checkInSendAt(new Date(), options, zone),
    };
  }

  private async createCheckIn(
    appointment: AppointmentDocument,
    prepared: Awaited<ReturnType<ClientMessagesService['prepareCheckIn']>>,
  ) {
    const record = await this.clientMessageModel.create({
      id: randomUUID(),
      appointmentId: appointment.id,
      artistId: appointment.artistId,
      customerId: appointment.customerId,
      type: ClientMessageType.HEALING_CHECK_IN,
      trigger: ClientMessageTrigger.MANUAL,
      status: ClientMessageStatus.SCHEDULED,
      sendAt: prepared.sendAt,
      to: prepared.to,
      subject: prepared.subject,
      checkIn: {
        message: prepared.message,
        requestPhoto: prepared.requestPhoto,
      },
      contentSource: 'artist',
    });

    await this.notesLog.logScheduled({
      artistId: appointment.artistId,
      customerId: appointment.customerId,
      appointmentId: appointment.id,
      messageId: record.id,
      to: prepared.to,
      subject: prepared.subject,
      text: prepared.requestPhoto
        ? `${prepared.message}\n\n[Button: Share a Healing Photo]`
        : prepared.message,
      messageType: ClientMessageType.HEALING_CHECK_IN,
      sendAt: record.sendAt,
    });

    return this.withoutSecrets(record);
  }

  /** Cancels a check-in that hasn't gone out yet. */
  async cancelScheduled(
    artistId: string,
    appointmentId: string,
    messageId: string,
  ) {
    await this.getArtistAppointment(artistId, appointmentId);

    const cancelled = await this.clientMessageModel.findOneAndUpdate(
      { id: messageId, appointmentId, status: ClientMessageStatus.SCHEDULED },
      { $set: { status: ClientMessageStatus.CANCELLED } },
      { new: true },
    );
    if (!cancelled) {
      throw new BadRequestException(
        'This check-in has already been sent or cancelled',
      );
    }
    await this.notesLog.removeScheduled(cancelled.customerId, cancelled.id);
    return this.withoutSecrets(cancelled);
  }

  /** What the client's no-login photo page shows. */
  async getPhotoSession(token: string) {
    const { message, appointment } = await this.resolvePhotoToken(token);
    await this.populate(appointment);

    return {
      business: {
        name: this.signOff(appointment),
      },
      clientFirstName: this.firstName(appointment),
      services: (appointment.serviceDetails ?? []).map((s) => s.service),
      photosUploaded: message.photoUrls?.length ?? 0,
      maxPhotos: MAX_PHOTOS_PER_CHECK_IN,
      expiresAt: message.photoLinkExpiresAt,
    };
  }

  /**
   * A healing photo from the client: stored, added to their notes against
   * the appointment, and the artist is told.
   */
  async uploadCheckInPhoto(token: string, file?: UploadedImage) {
    const { message, appointment } = await this.resolvePhotoToken(token);

    if (!file?.buffer?.length) {
      throw new BadRequestException('No photo was uploaded.');
    }
    if (!file.mimetype?.startsWith('image/')) {
      throw new BadRequestException('Only photos can be uploaded.');
    }
    if (file.size > MAX_IMAGE_BYTES) {
      throw new BadRequestException('Photos must be 5 MB or smaller.');
    }
    if ((message.photoUrls?.length ?? 0) >= MAX_PHOTOS_PER_CHECK_IN) {
      throw new BadRequestException(
        `You can send up to ${MAX_PHOTOS_PER_CHECK_IN} photos. Thank you!`,
      );
    }

    const extension = file.mimetype.split('/')[1]?.replace(/[^a-z0-9]/gi, '');
    const url = await this.firebaseService.uploadFile({
      path: `healing-photos/${message.customerId}/${randomUUID()}${
        extension ? `.${extension}` : ''
      }`,
      data: file.buffer,
      contentType: file.mimetype,
    });

    // only push while under the limit, so parallel uploads can't exceed it
    const updated = await this.clientMessageModel.findOneAndUpdate(
      {
        id: message.id,
        [`photoUrls.${MAX_PHOTOS_PER_CHECK_IN - 1}`]: { $exists: false },
      },
      { $push: { photoUrls: url } },
      { new: true },
    );
    if (!updated) {
      throw new BadRequestException(
        `You can send up to ${MAX_PHOTOS_PER_CHECK_IN} photos. Thank you!`,
      );
    }

    await this.populate(appointment);
    const clientName = appointment.customer?.name?.trim() || 'Your client';
    await this.notesLog.logClientPhoto({
      artistId: appointment.artistId,
      customerId: appointment.customerId,
      appointmentId: appointment.id,
      imageUrl: url,
      clientName,
    });
    this.notifyArtistOfPhoto(appointment, clientName).catch((error) =>
      this.logger.error(
        `Could not notify artist of healing photo: ${(error as Error).message}`,
      ),
    );

    return { url, photosUploaded: updated.photoUrls.length };
  }

  /** Sends scheduled check-ins whose time has come. */
  private async sendDueCheckIns(now: Date) {
    const sent: string[] = [];
    const due = await this.clientMessageModel
      .find({ status: ClientMessageStatus.SCHEDULED, sendAt: { $lte: now } })
      .sort({ sendAt: 1 })
      .limit(200);

    for (const candidate of due) {
      // claim it, so no other instance sends it too
      const record = await this.clientMessageModel.findOneAndUpdate(
        { id: candidate.id, status: ClientMessageStatus.SCHEDULED },
        { $set: { status: ClientMessageStatus.SENDING } },
        { new: true },
      );
      if (!record) continue;

      try {
        const appointment = await this.appointmentModel.findOne({
          id: record.appointmentId,
        });
        if (!appointment || appointment.deleted) {
          record.set({
            status: ClientMessageStatus.CANCELLED,
            error: 'appointment deleted',
          });
          await record.save();
          continue;
        }
        await this.populate(appointment);
        const to = appointment.customer?.email;
        if (!to) {
          record.set({
            status: ClientMessageStatus.SKIPPED,
            error: 'client has no email',
          });
          await record.save();
          continue;
        }

        let photoUrl: string | null = null;
        if (record.checkIn?.requestPhoto) {
          const token = randomBytes(32).toString('base64url');
          const base = this.config.get('CLIENT_BASE_URL').replace(/\/+$/, '');
          photoUrl = `${base}/#/healing-photo/${token}`;
          record.set({
            photoTokenHash: hashToken(token),
            photoLinkExpiresAt: DateTime.fromJSDate(now)
              .plus({ days: PHOTO_LINK_TTL_DAYS })
              .toJSDate(),
          });
        }

        await this.deliver(appointment, record, {
          to,
          subject: record.subject,
          html: renderCheckInEmail({
            message: record.checkIn?.message ?? '',
            signOff: this.signOff(appointment),
            photoUrl,
          }),
        });
        sent.push(record.id);
      } catch (error) {
        this.logger.error(
          `Healing check-in ${record.id} failed: ${(error as Error).message}`,
        );
        record.set({
          status: ClientMessageStatus.FAILED,
          error: (error as Error).message,
        });
        await record.save();
      } finally {
        // sent (now an email note), cancelled, skipped or failed: either way
        // it is no longer waiting to go out
        await this.notesLog.removeScheduled(record.customerId, record.id);
      }
    }

    return sent;
  }

  private async resolvePhotoToken(token: string) {
    const message = token
      ? await this.clientMessageModel.findOne({
          photoTokenHash: hashToken(token),
        })
      : null;
    if (!message) {
      throw new NotFoundException(
        'This photo link is not valid. Please ask your artist for a new one.',
      );
    }
    if (
      !message.photoLinkExpiresAt ||
      message.photoLinkExpiresAt.getTime() <= Date.now()
    ) {
      throw new GoneException(
        "This photo link has expired. Please reply to your artist's email instead.",
      );
    }

    const appointment = await this.appointmentModel.findOne({
      id: message.appointmentId,
    });
    if (!appointment || appointment.deleted) {
      throw new GoneException('This appointment is no longer available.');
    }

    return { message, appointment };
  }

  private async notifyArtistOfPhoto(
    appointment: AppointmentDocument,
    clientName: string,
  ) {
    const artist = appointment.artist;
    if (!artist) return;
    const appUrl = this.config.get('ARTIST_APP_URL')?.replace(/\/+$/, '');
    const notesUrl = appUrl
      ? `${appUrl}/clients/${encodeURIComponent(appointment.customerId)}/notes`
      : '';

    // the email doesn't wait on the push
    void this.utilsService
      .sendPushNotification({
        artist,
        title: 'New healing photo',
        body: `${clientName} sent a photo of how their healing is going.`,
        data: {
          type: 'healing_photo',
          customerId: String(appointment.customerId ?? ''),
        },
      })
      .catch(() => undefined);

    await this.utilsService.sendEmail({
      to: artist.email,
      subject: `${clientName} sent a healing photo`,
      // a link to the app, not the photo: a client's health photo shouldn't
      // sit in an inbox at a link that never expires
      message: `<p>${clientName.replace(/[<>&]/g, '')} sent a photo of how their healing is going. It's saved in their notes in PMU Forms.</p>${
        notesUrl
          ? `<p><a href="${notesUrl}" style="display:inline-block;padding:10px 18px;border-radius:999px;background:#8e2d8e;color:#ffffff;text-decoration:none;font-weight:600;">View the photo</a></p>`
          : ''
      }`,
    });
  }

  /** `amount unit` from now, moved into 9am-8pm in the client's zone. */
  private checkInSendAt(
    from: Date,
    delay: { amount: number; unit: DelayUnit },
    zone: string | null,
  ) {
    const limit = CHECK_IN_DELAY_LIMITS[delay.unit];
    if (
      !limit ||
      !Number.isInteger(delay.amount) ||
      delay.amount < 1 ||
      delay.amount > limit
    ) {
      throw new BadRequestException(
        `Choose between 1 and ${limit ?? ''} ${delay.unit}`,
      );
    }

    const at = DateTime.fromJSDate(from).plus({ [delay.unit]: delay.amount });
    const local = zone ? at.setZone(zone) : at;
    if (!local.isValid) return at.toJSDate();
    if (local.hour < 9) return local.set({ hour: 9, minute: 0 }).toJSDate();
    if (local.hour >= 20) {
      return local.plus({ days: 1 }).set({ hour: 9, minute: 0 }).toJSDate();
    }
    return local.toJSDate();
  }

  private withoutSecrets(record: ClientMessageDocument) {
    const plain = record.toObject();
    delete plain.html;
    delete plain.photoTokenHash;
    return plain;
  }

  // ------------------------------------------------------------- automatic

  /**
   * One pass of the automatic emails: form-not-done nudges 48h and 24h
   * before, and pre-care about 3 days before. Safe to run on several
   * instances at once; each message is claimed through its dedupeKey.
   */
  async runAutomaticMessages(now = new Date()) {
    const zoneFallback = new Map<string, string | null>();
    const sent: string[] = await this.sendDueCheckIns(now);

    // send times are clamped into the day, which can move them up to ~7h
    // earlier, so look a little further ahead than the offsets themselves
    const horizon = (hours: number) =>
      DateTime.fromJSDate(now)
        .plus({ hours: hours + 8 })
        .toJSDate();

    const nudgeCandidates = await this.appointmentModel.find({
      deleted: false,
      signed: false,
      allFormsCompleted: false,
      completedAt: null,
      formsToFillCount: { $gt: 0 },
      date: { $gt: now, $lte: horizon(48) },
    });

    for (const appointment of nudgeCandidates) {
      const zone = await this.zoneFor(appointment, zoneFallback);
      if (this.isQuietHour(now, zone)) continue;

      // booked recently: the booking email with the form link just went out
      if (now.getTime() - appointment.createdAt.getTime() < 12 * 3600_000) {
        continue;
      }

      const at24 = this.sendTimeBefore(appointment.date, 24, zone);
      const at48 = this.sendTimeBefore(appointment.date, 48, zone);
      const type =
        now >= at24
          ? ClientMessageType.FORM_NUDGE_24H
          : now >= at48
            ? ClientMessageType.FORM_NUDGE_48H
            : null;
      if (!type) continue;

      const id = await this.runOnce(appointment, type, () =>
        this.sendFormNudge(appointment, type),
      );
      if (id) sent.push(id);
    }

    const preCareCandidates = await this.appointmentModel.find({
      deleted: false,
      completedAt: null,
      date: {
        $gt: DateTime.fromJSDate(now).plus({ hours: 2 }).toJSDate(),
        $lte: horizon(72),
      },
    });

    for (const appointment of preCareCandidates) {
      const zone = await this.zoneFor(appointment, zoneFallback);
      if (this.isQuietHour(now, zone)) continue;
      if (now < this.sendTimeBefore(appointment.date, 72, zone)) continue;

      const id = await this.runOnce(
        appointment,
        ClientMessageType.PRE_CARE,
        async () => {
          await this.populate(appointment);
          // automatic pre-care sends the artist's form as written, no AI
          const draft = await this.buildCareContent(appointment, 'pre-care', {
            useAi: false,
          });
          if (!draft.content) return { skipped: 'no pre-care form' };
          return this.renderCare(
            appointment,
            'pre-care',
            draft.content,
            'template',
          );
        },
      );
      if (id) sent.push(id);
    }

    return sent;
  }

  // -------------------------------------------------------------- internals

  private async getArtistAppointment(artistId: string, appointmentId: string) {
    const appointment = await this.appointmentModel.findOne({
      id: appointmentId,
      deleted: false,
    });

    if (!appointment) {
      throw new NotFoundException(
        `appointment with id ${appointmentId} not found`,
      );
    }
    if (appointment.artistId !== artistId) {
      throw new ForbiddenException(
        'You are not allowed to perform this action',
      );
    }

    return appointment;
  }

  private async populate(appointment: AppointmentDocument) {
    await appointment.populate(['artist', 'customer', 'serviceDetails']);
  }

  private parseArtistContent(content: unknown): CareContent {
    const parsed = careContentSchema.safeParse(content);
    if (!parsed.success) {
      throw new BadRequestException(
        `Invalid message content: ${parsed.error.issues[0]?.message ?? 'unknown error'}`,
      );
    }
    if (!parsed.data.sections.some((s) => s.items.length)) {
      throw new BadRequestException('Add at least one instruction');
    }
    return parsed.data;
  }

  private async buildCareContent(
    appointment: AppointmentDocument,
    kind: CareKind,
    options: { useAi: boolean },
  ): Promise<Omit<CareDraft, 'aiAvailable' | 'to'>> {
    const forms = await this.formsService.getFormTemplatesForServices(
      appointment.artistId,
      appointment.services,
      { types: [CARE_FORM_TYPE[kind]] },
    );
    const usedForms = forms.filter(
      (form) => formTemplatesToSections([form]).length > 0,
    );
    const sections = formTemplatesToSections(usedForms);
    const hasForm = sections.length > 0;
    const formTitles = usedForms.map((form) => form.title);

    const services = (appointment.serviceDetails ?? []).map((s) => s.service);
    const firstName = this.firstName(appointment);
    const businessName = this.signOff(appointment);

    if (options.useAi) {
      const composed = await this.ai.composeCareEmail({
        kind,
        services,
        formText: sectionsToPlainText(sections),
        clientFirstName: firstName,
        businessName,
      });
      if (composed) {
        return {
          content: composed,
          source: 'ai',
          hasForm,
          formTitles,
          aiFailed: false,
        };
      }
    }
    const aiFailed = options.useAi && this.ai.enabled;

    if (!hasForm) {
      return { content: null, source: null, hasForm, formTitles, aiFailed };
    }

    const serviceLabel = services.join(' & ') || 'your appointment';
    const content: CareContent =
      kind === 'pre-care'
        ? {
            subject: `Getting ready for your ${serviceLabel}`,
            intro: `Hi ${firstName}, your ${serviceLabel} appointment is coming up. Please follow these instructions in the days before so we get the best result and don't have to reschedule.`,
            sections,
            closing:
              'If anything here applies to you or you have questions, just reply to this email.',
          }
        : {
            subject: `Aftercare for your ${serviceLabel}`,
            intro: `Hi ${firstName}, thank you for coming in! Here's exactly how to care for your ${serviceLabel} while it heals.`,
            sections,
            closing:
              'If you notice anything unusual or have questions while healing, just reply to this email.',
          };

    return { content, source: 'template', hasForm, formTitles, aiFailed };
  }

  private renderCare(
    appointment: AppointmentDocument,
    kind: CareKind,
    content: CareContent,
    source: ContentSource,
  ) {
    return {
      subject: content.subject,
      html: renderCareEmail(content, this.signOff(appointment)),
      contentSource: source,
      kind,
    };
  }

  private async deliverCare(
    appointment: AppointmentDocument,
    kind: CareKind,
    content: CareContent,
    source: ContentSource,
    options: { trigger: ClientMessageTrigger },
  ) {
    const to = appointment.customer?.email;
    if (!to) {
      throw new BadRequestException('This client has no email address');
    }

    const rendered = this.renderCare(appointment, kind, content, source);
    const record = await this.clientMessageModel.create({
      id: randomUUID(),
      appointmentId: appointment.id,
      artistId: appointment.artistId,
      customerId: appointment.customerId,
      type: CARE_MESSAGE_TYPE[kind],
      trigger: options.trigger,
      status: ClientMessageStatus.SENDING,
      to,
      subject: rendered.subject,
      html: rendered.html,
      contentSource: source,
    });

    try {
      await this.deliver(appointment, record, {
        to,
        subject: rendered.subject,
        html: rendered.html,
      });
      return record;
    } catch (error) {
      record.set({
        status: ClientMessageStatus.FAILED,
        error: (error as Error).message,
      });
      await record.save();
      throw new BadRequestException(
        'The email could not be sent. Please try again.',
      );
    }
  }

  /**
   * Claims (appointment, type, appointment date) by inserting its row, then
   * builds and sends the email. A reschedule changes the date and so lets the
   * message go out again for the new date. Returns the row id when sent.
   */
  private async runOnce(
    appointment: AppointmentDocument,
    type: ClientMessageType,
    build: () => Promise<
      | { subject: string; html: string; contentSource?: string }
      | { skipped: string }
    >,
  ): Promise<string | null> {
    const dedupeKey = `${type}:${appointment.id}:${appointment.date.toISOString()}`;
    if (await this.clientMessageModel.exists({ dedupeKey })) return null;

    let record: ClientMessageDocument;
    try {
      record = await this.clientMessageModel.create({
        id: randomUUID(),
        appointmentId: appointment.id,
        artistId: appointment.artistId,
        customerId: appointment.customerId,
        type,
        trigger: ClientMessageTrigger.AUTO,
        status: ClientMessageStatus.SENDING,
        dedupeKey,
      });
    } catch (error: any) {
      if (error?.code === 11000) return null; // another instance has it
      throw error;
    }

    try {
      await this.populate(appointment);
      const to = appointment.customer?.email;
      const built = to ? await build() : { skipped: 'client has no email' };

      if ('skipped' in built) {
        record.set({
          status: ClientMessageStatus.SKIPPED,
          error: built.skipped,
        });
        await record.save();
        return null;
      }

      record.set({ contentSource: built.contentSource });
      await this.deliver(appointment, record, {
        to,
        subject: built.subject,
        html: built.html,
      });
      return record.id;
    } catch (error) {
      this.logger.error(
        `Automatic ${type} for appointment ${appointment.id} failed: ${(error as Error).message}`,
      );
      record.set({
        status: ClientMessageStatus.FAILED,
        error: (error as Error).message,
      });
      await record.save();
      return null;
    }
  }

  /**
   * Sends the email, marks the row sent, and records it in the client's
   * notes against the appointment. Throws if the email can't be sent.
   */
  private async deliver(
    appointment: AppointmentDocument,
    record: ClientMessageDocument,
    email: { to: string; subject: string; html: string },
  ) {
    record.set({ to: email.to, subject: email.subject, html: email.html });
    await this.utilsService.sendEmailOrThrow({
      to: email.to,
      subject: email.subject,
      message: email.html,
      fromName: this.signOff(appointment),
      replyTo: this.replyTo(appointment),
    });

    const sentAt = new Date();
    record.set({ status: ClientMessageStatus.SENT, sentAt });
    await record.save();

    await this.notesLog.logEmail({
      artistId: appointment.artistId,
      customerId: appointment.customerId,
      appointmentId: appointment.id,
      to: email.to,
      subject: email.subject,
      html: email.html,
      messageType: record.type,
      sentAt,
    });
  }

  private async sendFormNudge(
    appointment: AppointmentDocument,
    type: ClientMessageType,
  ) {
    await this.populate(appointment);

    const formLink = await this.formLinkIssuer
      .issue({
        appointmentId: appointment.id,
        artistId: appointment.artistId,
        customerId: appointment.customerId,
      })
      .catch(() => null);

    const zone = appointment.timeZone ?? 'UTC';
    const date = DateTime.fromJSDate(appointment.date).setZone(zone);
    const domain = this.config.get('CLIENT_BASE_URL');
    const businessName = this.signOff(appointment);

    return {
      subject: `Reminder: please complete your forms before your appointment`,
      html: renderFormNudgeEmail({
        firstName: this.firstName(appointment),
        businessName,
        appointmentDate: date.toFormat('cccc, LLLL d'),
        hoursLabel:
          type === ClientMessageType.FORM_NUDGE_24H
            ? 'tomorrow'
            : 'coming up soon',
        formUrl: formLink?.url ?? null,
        loginUrl: `${domain}/#/${appointment.artist?.businessUri}/customer/appointments/${appointment.id}`,
      }),
      contentSource: 'template',
    };
  }

  private firstName(appointment: AppointmentDocument) {
    return appointment.customer?.name?.trim().split(/\s+/)[0] || 'there';
  }

  private signOff(appointment: AppointmentDocument) {
    const artist = appointment.artist;
    const name = [artist?.profile?.firstName, artist?.profile?.lastName]
      .filter(Boolean)
      .join(' ');
    return artist?.businessName?.trim() || name || 'Your PMU artist';
  }

  private replyTo(appointment: AppointmentDocument) {
    const artist = appointment.artist;
    return (
      (artist?.communicationEmailVerifiedDate && artist.communicationEmail) ||
      artist?.email
    );
  }

  /**
   * The appointment's zone, else the zone of the artist's latest appointment
   * that has one (Square imports and older bookings carry none).
   */
  private async zoneFor(
    appointment: AppointmentDocument,
    cache: Map<string, string | null>,
  ): Promise<string | null> {
    if (appointment.timeZone) return appointment.timeZone;
    if (!cache.has(appointment.artistId)) {
      const latest = await this.appointmentModel
        .findOne({
          artistId: appointment.artistId,
          timeZone: { $type: 'string' },
        })
        .sort({ createdAt: -1 })
        .select('timeZone');
      cache.set(appointment.artistId, latest?.timeZone ?? null);
    }
    return cache.get(appointment.artistId);
  }

  /** `hours` before the appointment, moved into 9am-8pm in its zone. */
  private sendTimeBefore(date: Date, hours: number, zone: string | null) {
    const at = DateTime.fromJSDate(date).minus({ hours });
    if (!zone) return at.toJSDate();

    const local = at.setZone(zone);
    if (!local.isValid) return at.toJSDate();
    if (local.hour < 9) return local.set({ hour: 9, minute: 0 }).toJSDate();
    if (local.hour >= 20) return local.set({ hour: 18, minute: 0 }).toJSDate();
    return local.toJSDate();
  }

  // don't email clients overnight; unknown zone means no restriction
  private isQuietHour(now: Date, zone: string | null) {
    if (!zone) return false;
    const local = DateTime.fromJSDate(now).setZone(zone);
    return local.isValid && (local.hour < 8 || local.hour >= 21);
  }
}
