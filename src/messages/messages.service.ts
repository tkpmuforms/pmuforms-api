import {
  BadRequestException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { MessageDocument, UserDocument } from 'src/database/schema';
import { CreateNewMessageDto } from './dto';
import { AppConfigService } from 'src/config/config.service';
import { UtilsService } from 'src/utils/utils.service';
import { TurnstileService } from 'src/turnstile/turnstile.service';
import { UserRole } from 'src/enums';
import { escapeHtml } from 'src/utils/html';

/** The `action` the contact form's Turnstile widget is rendered with. */
export const CONTACT_TURNSTILE_ACTION = 'contact';

export interface ContactRequestContext {
  /** client address as resolved by Express (see TRUST_PROXY) */
  ip?: string;
  /** the request's Authorization header, if any */
  authorization?: string;
}

const reject = (code: string, message: string) =>
  new BadRequestException({
    statusCode: HttpStatus.BAD_REQUEST,
    error: 'Bad Request',
    code,
    message,
  });

@Injectable()
export class MessagesService {
  private readonly logger = new Logger(MessagesService.name);

  constructor(
    @InjectModel('messages')
    private messageModel: Model<MessageDocument>,
    @InjectModel('users')
    private userModel: Model<UserDocument>,
    private config: AppConfigService,
    private utilsService: UtilsService,
    private turnstile: TurnstileService,
    private jwtService: JwtService,
  ) {
    if (!this.turnstile.isEnabled()) {
      this.logger.warn(
        'TURNSTILE_SECRET_KEY is not set: contact form submissions are not checked by Turnstile',
      );
    }
  }

  async createNewMessage(
    dto: CreateNewMessageDto,
    context: ContactRequestContext = {},
  ) {
    // Every check runs before anything is saved or emailed.
    await this.screen(dto, context);

    const { email, firstName, subject, message } = dto;

    const msg = await this.messageModel.create({
      email,
      firstName,
      subject,
      message,
    });

    const field = (text: string) =>
      escapeHtml(text).replace(/\r?\n/g, '<br />');

    const emailBody = `
      <p> Reply to: ${field(email)}</p>
      <p> First Name: ${field(firstName)}</p>
      <p> Subject: ${field(subject)}</p>
      <p> Message: ${field(message)}</p>
    `;

    this.utilsService.sendEmail({
      to: this.config.get('CONTACT_US_EMAIL'),
      replyTo: email,
      subject,
      message: emailBody,
    });
    return msg;
  }

  /** Throws unless the submission passes the spam checks. */
  private async screen(
    dto: CreateNewMessageDto,
    { ip, authorization }: ContactRequestContext,
  ) {
    if (dto.website?.trim()) {
      this.logger.warn(`Contact form honeypot filled (ip ${ip ?? 'unknown'})`);
      throw reject('rejected', 'Your message could not be sent.');
    }

    // Signed-in artists (artist web app, mobile app) are already
    // authenticated, so they aren't asked to solve a challenge.
    if (await this.isSignedInArtist(authorization)) return;

    if (!this.turnstile.isEnabled()) return;

    const token = dto.turnstileToken?.trim();
    if (!token && this.config.get('CONTACT_TURNSTILE_MODE') === 'monitor') {
      this.logger.warn(
        `Contact form submitted without a Turnstile token (ip ${ip ?? 'unknown'}); allowed in monitor mode`,
      );
      return;
    }

    const result = await this.turnstile.verify(token, {
      remoteIp: ip,
      expectedAction: CONTACT_TURNSTILE_ACTION,
    });
    if (result.success === true) return;

    this.logger.warn(
      `Contact form Turnstile check failed: ${result.reason} [${result.errorCodes}] (ip ${ip ?? 'unknown'})`,
    );
    switch (result.reason) {
      case 'missing':
        throw reject(
          'turnstile_required',
          'Please complete the verification check.',
        );
      case 'expired-or-used':
        throw reject(
          'turnstile_expired',
          'The verification check expired. Please complete it again.',
        );
      case 'unavailable':
        throw new ServiceUnavailableException({
          statusCode: HttpStatus.SERVICE_UNAVAILABLE,
          error: 'Service Unavailable',
          code: 'turnstile_unavailable',
          message:
            "We couldn't verify your message right now. Please try again shortly.",
        });
      default:
        throw reject(
          'turnstile_invalid',
          'The verification check failed. Please try again.',
        );
    }
  }

  private async isSignedInArtist(authorization?: string): Promise<boolean> {
    const [type, token] = authorization?.split(' ') ?? [];
    if (type !== 'Bearer' || !token) return false;
    try {
      const payload = await this.jwtService.verifyAsync(token, {
        secret: this.config.get('JWT_SECRET'),
      });
      if (payload?.role !== UserRole.ARTIST || !payload.sub) return false;
      return Boolean(await this.userModel.exists({ userId: payload.sub }));
    } catch {
      return false;
    }
  }
}
