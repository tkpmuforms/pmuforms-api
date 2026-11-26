import type { ActorRef } from 'src/database/schema';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { AppConfigService } from 'src/config/config.service';
import { FormLinkDocument } from 'src/database/schema';

export const FORM_LINK_TTL_MS = 24 * 60 * 60 * 1000;

export const hashFormLinkToken = (token: string) =>
  createHash('sha256').update(token).digest('hex');

/**
 * Creates form links and nothing else, so places like the booking email can
 * issue one without depending on the rest of the form-link code. Callers are
 * responsible for checking the appointment belongs to the artist.
 */
@Injectable()
export class FormLinkIssuer {
  constructor(
    @InjectModel('form-links')
    private formLinkModel: Model<FormLinkDocument>,
    private config: AppConfigService,
  ) {}

  /**
   * Every link lives for 24 hours from when it was generated; generating
   * another does not shorten earlier ones. Only the token's hash is stored.
   */
  async issue(params: {
    appointmentId: string;
    artistId: string;
    customerId: string;
    // who sent it: the owner or a team member
    createdBy?: ActorRef;
  }) {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + FORM_LINK_TTL_MS);

    await this.formLinkModel.create({
      id: randomUUID(),
      tokenHash: hashFormLinkToken(token),
      appointmentId: params.appointmentId,
      artistId: params.artistId,
      customerId: params.customerId,
      expiresAt,
      ...(params.createdBy ? { createdBy: params.createdBy } : {}),
    });

    // CLIENT_BASE_URL is the customer app, which uses hash routing
    const base = this.config.get('CLIENT_BASE_URL').replace(/\/+$/, '');
    return { url: `${base}/#/form-link/${token}`, expiresAt };
  }
}
