import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Model } from 'mongoose';
import { AppConfigService } from 'src/config/config.service';
import { FirebaseService } from 'src/firebase/firebase.service';
import { collectStorageUrls } from 'src/firebase/storage-urls';
import { StripeService } from 'src/stripe/stripe.service';
import {
  ACCOUNT_DELETING_EVENT,
  AccountDeletingPayload,
} from './account-events';

/**
 * Every collection whose documents belong to one account, and the field
 * naming the owner. Clients are handled separately: a client can belong to
 * several artists. Built-in services and categories have no owner, so they
 * never match.
 */
export const ACCOUNT_OWNED: { model: string; field: string }[] = [
  { model: 'appointments', field: 'artistId' },
  { model: 'filled-forms', field: 'artistId' },
  { model: 'form-templates', field: 'artistId' },
  { model: 'form-links', field: 'artistId' },
  { model: 'services', field: 'artistId' },
  { model: 'reminders', field: 'artistId' },
  { model: 'client-messages', field: 'artistId' },
  { model: 'payment-requests', field: 'artistId' },
  { model: 'integrations', field: 'artistId' },
  { model: 'product-categories', field: 'artistId' },
  { model: 'manufacturers', field: 'artistId' },
  { model: 'suppliers', field: 'artistId' },
  { model: 'products', field: 'artistId' },
  { model: 'inventory-batches', field: 'artistId' },
  { model: 'product-usages', field: 'artistId' },
  { model: 'inventory-settings', field: 'artistId' },
  { model: 'compliance-documents', field: 'artistId' },
  { model: 'team-members', field: 'ownerId' },
];

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '[::1]']);

/**
 * A local API shares Firebase and Stripe with production, so deleting an
 * account there would delete real logins, files and subscriptions.
 */
export const isLocalApi = (apiUrl: string | undefined) => {
  try {
    const host = new URL(apiUrl ?? '').hostname.toLowerCase();
    return LOCAL_HOSTS.has(host) || host.endsWith('.local');
  } catch {
    return true; // unknown: treat as local, never delete
  }
};

export const LOCAL_DELETE_REFUSED =
  'Deleting an account is turned off on a local server, because it shares logins, files and billing with production.';

const UUID =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** private storage paths kept as `{ path, name, contentType, size }` */
const collectStoredPaths = (value: unknown, out: Set<string>) => {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((v) => collectStoredPaths(v, out));
    return;
  }
  const v = value as Record<string, unknown>;
  if (typeof v.path === 'string' && typeof v.contentType === 'string') {
    out.add(v.path);
  }
  Object.values(v).forEach((child) => collectStoredPaths(child, out));
};

/** Permanently deletes an owner's account and everything it holds. */
@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger(AccountDeletionService.name);

  constructor(
    @InjectConnection() private connection: Connection,
    private firebase: FirebaseService,
    private stripe: StripeService,
    private events: EventEmitter2,
    private config: AppConfigService,
  ) {}

  private model(name: string): Model<any> {
    return this.connection.model(name);
  }

  async deleteAccount(artistId: string) {
    if (isLocalApi(this.config.get('API_URL'))) {
      throw new ForbiddenException(LOCAL_DELETE_REFUSED);
    }
    if (typeof artistId !== 'string' || !artistId.trim()) {
      throw new BadRequestException('Missing account');
    }
    const users = this.model('users');
    const artist = await users
      .findOne({ userId: artistId })
      .select('+stripeCustomerId +stripeSubscriptionId')
      .lean<Record<string, any>>();
    if (!artist) throw new NotFoundException('Account not found');

    // billing stops first: if Stripe can't be reached nothing is deleted, so
    // nobody is left paying for an account that no longer exists
    try {
      await this.stripe.cancelAllSubscriptionsNow({
        customerId: artist.stripeCustomerId,
        subscriptionId: artist.stripeSubscriptionId,
      });
    } catch (error) {
      this.logger.error(
        `Could not cancel Stripe billing for ${artistId}: ${(error as Error)?.message}`,
      );
      throw new BadRequestException(
        "We couldn't cancel your subscription, so your account wasn't deleted. Please try again, or contact support@pmuforms.com.",
      );
    }

    // outside services (Square) let go; best effort
    await this.events.emitAsync(ACCOUNT_DELETING_EVENT, {
      artistId,
    } satisfies AccountDeletingPayload);

    const files = new Set<string>();
    const paths = new Set<string>();
    collectStorageUrls(artist, files);

    const clientLogins = await this.deleteClients(artistId, files);

    const memberLogins = (
      await this.model('team-members')
        .find({ ownerId: artistId }, { memberUid: 1 })
        .lean<{ memberUid?: string }[]>()
    )
      .map((m) => m.memberUid)
      .filter((uid): uid is string => !!uid);

    for (const { model, field } of ACCOUNT_OWNED) {
      const m = this.model(model);
      const filter = { [field]: artistId };
      for await (const doc of m.find(filter).lean().cursor()) {
        collectStorageUrls(doc, files);
        collectStoredPaths(doc, paths);
      }
      await m.deleteMany(filter);
    }

    await users.deleteOne({ userId: artistId });

    // logins: the owner, their team, and clients nobody else has. A login
    // that is also someone's artist account, team seat or client stays.
    const others = [...new Set([...memberLogins, ...clientLogins])];
    const inUse = await this.loginsStillInUse(others);
    for (const uid of [artistId, ...others.filter((u) => !inUse.has(u))]) {
      await this.firebase.deleteUser(uid).catch((error) => {
        this.logger.warn(
          `Could not delete login ${uid}: ${(error as Error)?.message}`,
        );
      });
    }

    const deleted = await this.firebase.deleteFilesByUrl(files);
    for (const path of paths) {
      await this.firebase.deleteFileFromBucket(path).catch(() => undefined);
    }
    this.logger.log(
      `Deleted account ${artistId}: ${deleted + paths.size} stored file(s), ${memberLogins.length} team login(s), ${clientLogins.length} client login(s)`,
    );
  }

  private async loginsStillInUse(uids: string[]) {
    if (!uids.length) return new Set<string>();
    const [artists, members, clients] = await Promise.all([
      this.model('users')
        .find({ userId: { $in: uids } }, { userId: 1 })
        .lean<{ userId: string }[]>(),
      this.model('team-members')
        .find({ memberUid: { $in: uids } }, { memberUid: 1 })
        .lean<{ memberUid: string }[]>(),
      this.model('customers')
        .find({ id: { $in: uids } }, { id: 1 })
        .lean<{ id: string }[]>(),
    ]);
    return new Set([
      ...artists.map((a) => a.userId),
      ...members.map((m) => m.memberUid),
      ...clients.map((c) => c.id),
    ]);
  }

  /**
   * A client only this artist had goes completely; a client shared with
   * another artist keeps everything but this artist's notes. Returns the
   * logins of the clients that went.
   */
  private async deleteClients(artistId: string, files: Set<string>) {
    const relationships = this.model('relationships');
    const customers = this.model('customers');
    const logins: string[] = [];

    const ids = [
      ...new Set(
        (
          await relationships
            .find({ artistId }, { customerId: 1 })
            .lean<{ customerId: string }[]>()
        ).map((r) => r.customerId),
      ),
    ];
    await relationships.deleteMany({ artistId });

    for (const id of ids) {
      const customer = await customers.findOne({ id }).lean<any>();
      if (!customer) continue;
      if ((await relationships.countDocuments({ customerId: id })) > 0)
        continue;
      collectStorageUrls(customer, files);
      await customers.deleteOne({ id });
      if (!UUID.test(id)) logins.push(id);
    }

    // this artist's notes on clients other artists still have
    for await (const customer of customers
      .find({ 'notes.artistId': artistId }, { notes: 1 })
      .lean<any>()
      .cursor()) {
      (customer.notes ?? [])
        .filter((n: { artistId?: string }) => n.artistId === artistId)
        .forEach((n: unknown) => collectStorageUrls(n, files));
    }
    await customers.updateMany(
      { 'notes.artistId': artistId },
      { $pull: { notes: { artistId } } },
    );

    return logins;
  }
}
