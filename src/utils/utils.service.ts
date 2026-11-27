import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import nodemailer from 'nodemailer';
import { AppConfigService } from 'src/config/config.service';
import { UserDocument } from 'src/database/schema';
import { FirebaseService } from 'src/firebase/firebase.service';

type EmailOptions = {
  from?: string;
  // display name before the PMU Forms address, e.g. the artist's business
  fromName?: string;
  replyTo?: string;
  to: string;
  subject: string;
  message: string;
  /** extra headers, e.g. List-Unsubscribe on marketing emails */
  headers?: Record<string, string>;
  /**
   * 'contact': send from CONTACT_US_EMAIL with its own login, when
   * CONTACT_SMTP_PASSWORD is set; otherwise the usual address.
   */
  account?: 'contact';
};

@Injectable()
export class UtilsService {
  constructor(
    @InjectModel('users')
    private userModel: Model<UserDocument>,
    private config: AppConfigService,
    private firebaseService: FirebaseService,
  ) {}

  async generateBusinessUri(businessName: string, userId: string) {
    let businessUri = businessName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '-');

    // remove leading and trailing hyphens
    businessUri = businessUri.replace(/^-+|-+$/g, '');

    // remove multiple consecutive hyphens
    businessUri = businessUri.replace(/-+/g, '-');

    const businessUriExists = await this.userModel.findOne({
      userId: { $ne: userId },
      businessUri,
    });

    if (businessUriExists) {
      businessUri = `${businessUri}-${Date.now()}`;
    }

    return businessUri;
  }

  /** the mailbox an email goes out from, and its login */
  private mailAccount(account?: 'contact') {
    const contactPass = this.config.get('CONTACT_SMTP_PASSWORD');
    if (account === 'contact' && contactPass) {
      return { user: this.config.get('CONTACT_US_EMAIL'), pass: contactPass };
    }
    return {
      user: this.config.get('SMTP_USERNAME'),
      pass: this.config.get('SMTP_PASSWORD'),
    };
  }

  private createMailTransporter(account?: 'contact') {
    const { user, pass } = this.mailAccount(account);
    const host = this.config.get('SMTP_HOST');
    const port = this.config.get('SMTP_PORT');

    const transporter = nodemailer.createTransport({
      host,
      port,
      auth: {
        user,
        pass,
      },
    });
    return transporter;
  }

  async sendEmail(options: EmailOptions) {
    try {
      await this.sendEmailOrThrow(options);
    } catch (error: any) {
      console.error({ error });
    }
  }

  /** Like sendEmail, but rejects when the email could not be sent. */
  async sendEmailOrThrow(options: EmailOptions) {
    const transporter = this.createMailTransporter(options.account);
    const address = this.mailAccount(options.account).user;
    const name = (options.fromName ?? 'PMUForms').replace(/["<>\r\n]/g, '');

    await transporter.sendMail({
      from: options.from ?? `"${name}" <${address}>`,
      replyTo: options.replyTo,
      to: options.to,
      subject: options.subject,
      html: options.message,
      headers: options.headers,
    });
  }

  /** Push to every phone the artist (owner) is logged in on. */
  async sendPushNotification(params: {
    artist: UserDocument | null | undefined;
    title: string;
    body: string;
    /** read by the app to open the right screen when the push is tapped */
    data?: Record<string, string>;
  }) {
    const { artist, title, body, data } = params;
    if (!artist) return;
    const tokens = [
      ...new Set(
        [...(artist.fcmTokens ?? []), artist.fcmToken].filter(
          (t): t is string => !!t,
        ),
      ),
    ];
    if (!tokens.length) return;

    const dead = await this.firebaseService.sendPushNotification({
      tokens,
      title,
      body,
      data,
    });
    if (!dead.length) return;
    await this.userModel.updateOne(
      { _id: artist._id },
      {
        $pull: { fcmTokens: { $in: dead } },
        ...(artist.fcmToken && dead.includes(artist.fcmToken)
          ? { $unset: { fcmToken: 1 } }
          : {}),
      },
    );
  }
}
