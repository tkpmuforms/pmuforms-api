import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { CustomerDocument } from 'src/database/schema';
import { NoteKind } from 'src/enums';

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&nbsp;': ' ',
};

/** Readable text of an email body, for the client's notes. Links are dropped. */
export const htmlToText = (html: string) =>
  html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<\/(p|tr|h[1-6]|div|ul|table)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m] ?? m)
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/**
 * Writes the app's record of contact with a client into their notes, tied to
 * the appointment: every email sent to them, emails scheduled to go out, and
 * every photo they send back. These notes can't be edited or deleted by the
 * artist (a scheduled one goes away when its email is cancelled). Logging
 * never fails the send.
 */
@Injectable()
export class ClientNotesLogService {
  private readonly logger = new Logger(ClientNotesLogService.name);

  constructor(
    @InjectModel('customers')
    private customerModel: Model<CustomerDocument>,
  ) {}

  async logEmail(params: {
    artistId: string;
    customerId: string;
    appointmentId: string;
    to: string;
    subject: string;
    html: string;
    messageType: string;
    sentAt?: Date;
  }) {
    const body = htmlToText(params.html);
    await this.push(params.customerId, {
      kind: NoteKind.EMAIL,
      artistId: params.artistId,
      appointmentId: params.appointmentId,
      subject: params.subject,
      messageType: params.messageType,
      date: params.sentAt ?? new Date(),
      note: `Email sent to ${params.to}\nSubject: ${params.subject}\n\n${body}`,
    });
  }

  /** An email waiting to go out, which the artist can cancel from notes. */
  async logScheduled(params: {
    artistId: string;
    customerId: string;
    appointmentId: string;
    messageId: string;
    to: string;
    subject: string;
    text: string;
    messageType: string;
    sendAt: Date;
  }) {
    await this.push(params.customerId, {
      kind: NoteKind.SCHEDULED_EMAIL,
      artistId: params.artistId,
      appointmentId: params.appointmentId,
      messageId: params.messageId,
      subject: params.subject,
      messageType: params.messageType,
      sendAt: params.sendAt,
      date: new Date(),
      note: `Email to ${params.to}\nSubject: ${params.subject}\n\n${params.text}`,
    });
  }

  /** Removes a scheduled email's note: it was sent, cancelled or dropped. */
  async removeScheduled(customerId: string, messageId: string) {
    try {
      await this.customerModel.updateOne(
        { id: customerId },
        {
          $pull: {
            notes: { kind: NoteKind.SCHEDULED_EMAIL, messageId },
          },
        },
      );
    } catch (error) {
      this.logger.error(
        `Could not remove scheduled note ${messageId} for customer ${customerId}: ${(error as Error).message}`,
      );
    }
  }

  async logClientPhoto(params: {
    artistId: string;
    customerId: string;
    appointmentId: string;
    imageUrl: string;
    clientName: string;
  }) {
    await this.push(params.customerId, {
      kind: NoteKind.CLIENT_PHOTO,
      artistId: params.artistId,
      appointmentId: params.appointmentId,
      messageType: 'healing-photo',
      imageUrl: params.imageUrl,
      date: new Date(),
      note: `${params.clientName} sent a healing photo.`,
    });
  }

  private async push(customerId: string, note: Record<string, unknown>) {
    try {
      // $push, not load-and-save, so it can't overwrite a note the artist
      // is adding at the same moment
      await this.customerModel.updateOne(
        { id: customerId },
        {
          $push: {
            notes: { $each: [{ id: randomUUID(), ...note }], $position: 0 },
          },
        },
      );
    } catch (error) {
      this.logger.error(
        `Could not add ${note.kind} note for customer ${customerId}: ${(error as Error).message}`,
      );
    }
  }
}
