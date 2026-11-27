import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { IANAZone } from 'luxon';
import { Model } from 'mongoose';
import { AppConfigService } from 'src/config/config.service';
import {
  AppointmentDocument,
  RelationshipDocument,
  UserDocument,
} from 'src/database/schema';
import { UtilsService } from 'src/utils/utils.service';
import {
  renderBookingBlockedEmail,
  renderLimitReachedEmail,
  renderLimitWarningEmail,
} from './plan-limit-emails';
import {
  limitMessage,
  monthOf,
  NotTakingBookingsException,
  PlanArtist,
  planFor,
  PlanLimitException,
  PlanLimitKind,
  PlanTier,
  STARTER_LIMITS,
  STARTER_WARN_AT,
} from './plan-limits';

/** who is adding the client or appointment */
export type AddSource =
  /** the artist (owner or team member) in the app: told on screen */
  | 'artist'
  /** imported from a Square booking: skipped, artist emailed */
  | 'square'
  /** the client booking through the form link: politely stopped, artist emailed */
  | 'online';

export interface BookingContext {
  source: AddSource;
  clientName?: string | null;
  clientEmail?: string | null;
}

/** most artists are in the US; used when nothing better is known */
const FALLBACK_ZONE = 'America/Chicago';
/** notices remembered per artist, newest last */
const NOTICE_MEMORY = 50;

type LimitArtist = PlanArtist &
  Pick<UserDocument, '_id' | 'userId' | 'email' | 'businessName'>;

/**
 * The Starter plan's two limits: 10 clients in the account, 5 appointments a
 * month. Every way a client or appointment gets added asks here first.
 */
@Injectable()
export class PlanLimitsService {
  private readonly logger = new Logger(PlanLimitsService.name);

  constructor(
    @InjectModel('users') private readonly users: Model<UserDocument>,
    @InjectModel('relationships')
    private readonly relationships: Model<RelationshipDocument>,
    @InjectModel('appointments')
    private readonly appointments: Model<AppointmentDocument>,
    private readonly config: AppConfigService,
    private readonly utils: UtilsService,
  ) {}

  starterPriceId(): string | undefined {
    return this.config.get('STRIPE_STARTER_PRICE_ID') || undefined;
  }

  planFor(artist: PlanArtist): PlanTier {
    return planFor(artist, this.starterPriceId());
  }

  // ------------------------------------------------------------ usage

  countClients(artistId: string) {
    return this.relationships.countDocuments({ artistId });
  }

  /**
   * The zone a month is counted in: the booking's own, else the zone of the
   * artist's latest appointment that has one.
   */
  async zoneFor(artistId: string, timeZone?: string | null) {
    if (timeZone && IANAZone.isValidZone(timeZone)) return timeZone;
    const last = await this.appointments
      .findOne({ artistId, timeZone: { $exists: true, $ne: null } })
      .sort({ createdAt: -1 })
      .select('timeZone')
      .lean<{ timeZone?: string }>();
    return last?.timeZone && IANAZone.isValidZone(last.timeZone)
      ? last.timeZone
      : FALLBACK_ZONE;
  }

  async countAppointmentsInMonth(artistId: string, date: Date, zone: string) {
    const month = monthOf(date, zone);
    const count = await this.appointments.countDocuments({
      artistId,
      deleted: { $ne: true },
      date: { $gte: month.start, $lt: month.end },
    });
    return { count, month };
  }

  /** For the apps: the plan, its limits and how much is used this month. */
  async summary(artist: LimitArtist, timeZone?: string | null) {
    const plan = this.planFor(artist);
    const zone = await this.zoneFor(artist.userId, timeZone);
    const [clients, { count, month }] = await Promise.all([
      this.countClients(artist.userId),
      this.countAppointmentsInMonth(artist.userId, new Date(), zone),
    ]);
    return {
      plan,
      limits:
        plan === 'starter'
          ? {
              clients: STARTER_LIMITS.clients,
              appointmentsPerMonth: STARTER_LIMITS.appointmentsPerMonth,
            }
          : null,
      usage: {
        clients,
        appointmentsThisMonth: count,
        month: month.key,
      },
    };
  }

  // ------------------------------------------------------------ checks

  /**
   * Before a new client joins the artist's account. Throws when Starter is
   * full: the artist sees why; a Square booking or a client booking online is
   * stopped and the artist gets an email about it.
   */
  async assertCanAddClient(
    artist: LimitArtist,
    ctx: BookingContext & { appointmentDate?: Date | null },
  ) {
    if (this.planFor(artist) !== 'starter') return;
    const clients = await this.countClients(artist.userId);
    if (clients < STARTER_LIMITS.clients) return;
    await this.refuse(artist, 'clients', ctx);
  }

  /** Before a new appointment. Same rules as assertCanAddClient. */
  async assertCanAddAppointment(
    artist: LimitArtist,
    date: Date,
    ctx: BookingContext & { timeZone?: string | null },
  ) {
    if (this.planFor(artist) !== 'starter') return;
    const zone = await this.zoneFor(artist.userId, ctx.timeZone);
    const { count, month } = await this.countAppointmentsInMonth(
      artist.userId,
      date,
      zone,
    );
    if (count < STARTER_LIMITS.appointmentsPerMonth) return;
    await this.refuse(artist, 'appointments', {
      ...ctx,
      appointmentDate: date,
      monthName: month.name,
      zone,
    });
  }

  private async refuse(
    artist: LimitArtist,
    kind: PlanLimitKind,
    ctx: BookingContext & {
      appointmentDate?: Date | null;
      monthName?: string;
      zone?: string;
    },
  ): Promise<never> {
    if (ctx.source !== 'artist') {
      // the artist wasn't there to see it: tell them by email
      await this.emailBlockedBooking(artist, kind, ctx).catch((error) =>
        this.logger.error(
          `Couldn't email ${artist.userId} about a blocked booking: ${(error as Error).message}`,
        ),
      );
    }
    if (ctx.source === 'online') throw new NotTakingBookingsException(kind);
    throw new PlanLimitException(kind, limitMessage(kind, ctx.monthName));
  }

  // ------------------------------------------------------------ notices

  /** After a client was added: warn at 8, tell them at 10. Never throws. */
  async afterClientAdded(artist: LimitArtist) {
    try {
      if (this.planFor(artist) !== 'starter') return;
      const clients = await this.countClients(artist.userId);
      // deleting clients makes the notices due again next time
      const rearm = [
        ...(clients < STARTER_WARN_AT.clients ? ['clients-warn'] : []),
        ...(clients < STARTER_LIMITS.clients ? ['clients-full'] : []),
      ];
      if (rearm.length) {
        await this.users.updateOne(
          { _id: artist._id },
          { $pull: { planLimitNotices: { $in: rearm } } },
        );
      }
      if (clients >= STARTER_LIMITS.clients) {
        await this.noticeOnce(artist, 'clients-full', () =>
          renderLimitReachedEmail('clients', this.facts(artist)),
        );
      } else if (clients >= STARTER_WARN_AT.clients) {
        await this.noticeOnce(artist, 'clients-warn', () =>
          renderLimitWarningEmail('clients', clients, this.facts(artist)),
        );
      }
    } catch (error) {
      this.logger.error(
        `Client limit notice failed for ${artist.userId}: ${(error as Error).message}`,
      );
    }
  }

  /** After an appointment was added: warn at 4, tell them at 5. Never throws. */
  async afterAppointmentAdded(
    artist: LimitArtist,
    date: Date,
    timeZone?: string | null,
  ) {
    try {
      if (this.planFor(artist) !== 'starter') return;
      const zone = await this.zoneFor(artist.userId, timeZone);
      const { count, month } = await this.countAppointmentsInMonth(
        artist.userId,
        date,
        zone,
      );
      const facts = { ...this.facts(artist), monthName: month.name };
      if (count >= STARTER_LIMITS.appointmentsPerMonth) {
        await this.noticeOnce(artist, `appointments-full-${month.key}`, () =>
          renderLimitReachedEmail('appointments', facts),
        );
      } else if (count >= STARTER_WARN_AT.appointmentsPerMonth) {
        await this.noticeOnce(artist, `appointments-warn-${month.key}`, () =>
          renderLimitWarningEmail('appointments', count, facts),
        );
      }
    } catch (error) {
      this.logger.error(
        `Appointment limit notice failed for ${artist.userId}: ${(error as Error).message}`,
      );
    }
  }

  private upgradeUrl() {
    const app = (this.config.get('ARTIST_APP_URL') || '').replace(/\/+$/, '');
    return `${app}/profile/payment`;
  }

  private facts(artist: LimitArtist) {
    return { businessName: artist.businessName, upgradeUrl: this.upgradeUrl() };
  }

  /** Sends the email unless this notice was already sent. */
  private async noticeOnce(
    artist: LimitArtist,
    key: string,
    render: () => { subject: string; html: string },
  ) {
    if (!artist.email) return;
    // claimed atomically, so two bookings at once send one email
    const claimed = await this.users.updateOne(
      { _id: artist._id, planLimitNotices: { $ne: key } },
      {
        $push: {
          planLimitNotices: { $each: [key], $slice: -NOTICE_MEMORY },
        },
      },
    );
    if (!claimed.modifiedCount) return;
    const { subject, html } = render();
    await this.utils.sendEmail({ to: artist.email, subject, message: html });
  }

  private async emailBlockedBooking(
    artist: LimitArtist,
    kind: PlanLimitKind,
    ctx: BookingContext & {
      appointmentDate?: Date | null;
      monthName?: string;
      zone?: string;
    },
  ) {
    const day = new Date().toISOString().slice(0, 10);
    // a client retrying online gets one email a day, not one per try
    const key =
      ctx.source === 'online'
        ? `blocked-${kind}-${(ctx.clientEmail ?? ctx.clientName ?? '').toLowerCase()}-${day}`
        : null;
    const appointmentDate = ctx.appointmentDate
      ? ctx.appointmentDate.toLocaleDateString('en-US', {
          weekday: 'long',
          month: 'long',
          day: 'numeric',
          timeZone: ctx.zone ?? FALLBACK_ZONE,
        })
      : null;
    const render = () =>
      renderBookingBlockedEmail(kind, {
        ...this.facts(artist),
        source: ctx.source === 'square' ? 'square' : 'online',
        clientName: ctx.clientName,
        clientEmail: ctx.clientEmail,
        appointmentDate,
        monthName: ctx.monthName,
      });
    if (key) return this.noticeOnce(artist, key, render);
    if (!artist.email) return;
    const { subject, html } = render();
    await this.utils.sendEmail({ to: artist.email, subject, message: html });
  }
}
