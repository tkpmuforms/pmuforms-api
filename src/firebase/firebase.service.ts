import {
  DOWNLOAD_URLS_IN_JSON,
  rewriteStrings,
  storageObjectFromUrl,
  storedUrlFromSignedUrl,
} from './storage-urls';
import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import firebaseAdmin from 'firebase-admin';
import { getMessaging } from 'firebase-admin/messaging';
import { FirebaseAuthError, getAuth } from 'firebase-admin/auth';
import { AppConfigService } from 'src/config/config.service';

@Injectable()
export class FirebaseService {
  readonly logger = new Logger(FirebaseService.name);

  constructor(private config: AppConfigService) {
    try {
      if (!firebaseAdmin.apps.length) {
        // initialize firebase admin
        const firebaseSirverAccoutCred = this.config.get(
          'FIREBASE_SERVICE_ACCOUNT_JSON',
        );
        const serviceAccount = JSON.parse(firebaseSirverAccoutCred);
        firebaseAdmin.initializeApp({
          credential: firebaseAdmin.credential.cert(serviceAccount),
        });
      }
    } catch (error: any) {
      console.info('Failed to initialize firebase admin.');
      console.error({ error });
      throw error;
    }
  }

  async verifyIdToken(idToken: string) {
    try {
      const decodedToken = await getAuth().verifyIdToken(idToken);
      return decodedToken;
    } catch (error) {
      if (error.code === 'auth/id-token-expired') {
        throw new UnauthorizedException(error.message);
      }
      console.log(error);
      throw new UnauthorizedException('Cannot validate login');
    }
  }

  /**
   * Sends one push to each token. Returns the tokens Firebase says are dead
   * (app uninstalled, token rotated) so the caller can forget them.
   */
  async sendPushNotification(params: {
    tokens: string[];
    title: string;
    body: string;
    data?: Record<string, string>;
  }): Promise<string[]> {
    const { tokens, title, body, data } = params;
    if (!tokens.length) return [];
    try {
      const res = await getMessaging().sendEachForMulticast({
        tokens,
        notification: { title, body },
        data,
        apns: { payload: { aps: { sound: 'default' } } },
        android: { priority: 'high' },
      });
      const dead: string[] = [];
      res.responses.forEach((r, i) => {
        if (r.success) return;
        const code = r.error?.code;
        if (
          code === 'messaging/registration-token-not-registered' ||
          code === 'messaging/invalid-registration-token'
        ) {
          dead.push(tokens[i]);
        } else {
          console.error('Push notification failed', { code });
        }
      });
      return dead;
    } catch (error) {
      console.error('Failed to send push notification', {
        code: (error as { code?: string })?.code,
      });
      return [];
    }
  }

  async getUserById(uid: string) {
    try {
      const user = await firebaseAdmin.auth().getUser(uid);
      return user;
    } catch {
      throw new InternalServerErrorException('Something went wrong');
    }
  }

  async generateEmailVerificationLink(email: string) {
    try {
      const link = await firebaseAdmin
        .auth()
        .generateEmailVerificationLink(email);
      return link;
    } catch (error) {
      console.error({ error });
      throw new InternalServerErrorException('Something went wrong');
    }
  }

  async updateEmail(uid: string, email: string) {
    try {
      const user = await firebaseAdmin.auth().updateUser(uid, { email });
      return user;
    } catch (error: unknown) {
      if (error instanceof FirebaseAuthError) {
        if (error.code === 'auth/user-not-found') {
          return null;
        }
        if (error.code === 'auth/email-already-exists') {
          throw new BadRequestException('User with email already exists');
        }
      }
      console.error({ error });
      throw new InternalServerErrorException('Something went wrong');
    }
  }

  async createUser(params: {
    email: string;
    password?: string;
    displayName: string;
  }) {
    try {
      const { email, password, displayName } = params;
      const user = await firebaseAdmin.auth().createUser({
        email,
        password,
        displayName,
      });
      return user;
    } catch (error) {
      this.logger.error(
        `::: Failed to create user with ${params.email}, cause => ${error}`,
      );
      throw new InternalServerErrorException('Something went wrong');
    }
  }

  async deleteUser(uid: string) {
    try {
      await firebaseAdmin.auth().deleteUser(uid);
    } catch (error) {
      console.error({ error });
      throw new InternalServerErrorException('Something went wrong');
    }
  }

  async updateUserPassword(uid: string, password: string) {
    try {
      await firebaseAdmin.auth().updateUser(uid, { password: password });
    } catch {
      throw new InternalServerErrorException('Something Went Wrong');
    }
  }

  async getUserByEmail(email: string) {
    try {
      const user = await firebaseAdmin.auth().getUserByEmail(email);
      return user;
    } catch (error: any) {
      if (error.code === 'auth/user-not-found') {
        return null;
      }
      throw new InternalServerErrorException('Something went wrong');
    }
  }

  async verifyUserEmail(uid: string) {
    try {
      await firebaseAdmin.auth().updateUser(uid, { emailVerified: true });
    } catch (error) {
      console.error({ error });
      throw new InternalServerErrorException('Something went wrong');
    }
  }

  private getBucket() {
    const configured = this.config.get('FIREBASE_STORAGE_BUCKET');
    if (configured) {
      return firebaseAdmin.storage().bucket(configured);
    }

    const { project_id: projectId } = JSON.parse(
      this.config.get('FIREBASE_SERVICE_ACCOUNT_JSON'),
    );
    if (!projectId) {
      throw new InternalServerErrorException('Storage is not configured');
    }
    return firebaseAdmin.storage().bucket(`${projectId}.appspot.com`);
  }

  /**
   * Uploads a file with no public download token and returns its stored
   * link (the same shape the apps' uploads have, minus the token). The link
   * opens for no one on its own: responses swap it for a short-lived signed
   * link (see PrivateFileLinksInterceptor).
   */
  async uploadFile(params: {
    path: string;
    data: Buffer;
    contentType: string;
  }) {
    const bucket = this.getBucket();

    await bucket.file(params.path).save(params.data, {
      resumable: false,
      contentType: params.contentType,
    });

    return `https://firebasestorage.googleapis.com/v0/b/${
      bucket.name
    }/o/${encodeURIComponent(params.path)}?alt=media`;
  }

  /**
   * Uploads a file with no download token, so the only way to open it is a
   * short-lived signed link from signedUrl(). For documents that shouldn't
   * be reachable by anyone who happens to hold a link.
   */
  async uploadPrivateFile(params: {
    path: string;
    data: Buffer;
    contentType: string;
  }) {
    await this.getBucket().file(params.path).save(params.data, {
      resumable: false,
      contentType: params.contentType,
    });
    return params.path;
  }

  /** A link to a private file that stops working after `minutes`. */
  async signedUrl(
    path: string,
    options: { minutes?: number; fileName?: string; download?: boolean } = {},
  ) {
    const disposition = options.download ? 'attachment' : 'inline';
    const safeName = (options.fileName ?? 'document').replace(/["\\\r\n]/g, '');
    const [url] = await this.getBucket()
      .file(path)
      .getSignedUrl({
        version: 'v4',
        action: 'read',
        expires: Date.now() + (options.minutes ?? 10) * 60_000,
        responseDisposition: `${disposition}; filename="${safeName}"`,
      });
    return url;
  }

  private bucketNames?: Set<string>;
  // signed links by file, reused while they have a while left so a page's
  // images keep the same address (and stay cached) between requests
  private signedLinks = new Map<string, { url: string; expires: number }>();

  /**
   * A one-hour signed link for one of our stored files, so the long-lived
   * download link never leaves the API. Anything that isn't one of our
   * links, or can't be signed, is returned unchanged.
   */
  async signedLinkFor(storedUrl: string): Promise<string> {
    const target = storageObjectFromUrl(storedUrl, this.ourBuckets());
    if (!target) return storedUrl;
    const key = `${target.bucket}/${target.path}`;
    const now = Date.now();
    const cached = this.signedLinks.get(key);
    if (cached && cached.expires - now > 20 * 60_000) return cached.url;
    try {
      const expires = now + 60 * 60_000;
      const [url] = await firebaseAdmin
        .storage()
        .bucket(target.bucket)
        .file(target.path)
        .getSignedUrl({ version: 'v4', action: 'read', expires });
      if (this.signedLinks.size >= 5000) this.signedLinks.clear();
      this.signedLinks.set(key, { url, expires });
      return url;
    } catch (error) {
      console.error(`unable to sign a link for ${target.path}`, error);
      return storedUrl;
    }
  }

  /**
   * A response body with every stored-file link in it swapped for a signed
   * one. Bodies without any are returned as they are.
   */
  async signStoredLinks<T>(body: T): Promise<T> {
    if (body == null || typeof body !== 'object' || Buffer.isBuffer(body)) {
      return body;
    }
    let json: string | undefined;
    try {
      json = JSON.stringify(body);
    } catch {
      return body;
    }
    if (!json || !json.includes('firebasestorage.googleapis.com')) return body;
    const links = [...new Set(json.match(DOWNLOAD_URLS_IN_JSON) ?? [])];
    const signed = new Map<string, string>();
    await Promise.all(
      links.map(async (link) =>
        signed.set(link, await this.signedLinkFor(link)),
      ),
    );
    return JSON.parse(
      json.replace(DOWNLOAD_URLS_IN_JSON, (link) => signed.get(link) ?? link),
    );
  }

  /**
   * A request body with any of our signed links turned back into the stable
   * link we store, so a record never saves a link that expires.
   */
  unsignStoredLinks<T>(body: T): T {
    const buckets = this.ourBuckets();
    return rewriteStrings(body, (s) =>
      s.includes('X-Goog-Signature=')
        ? storedUrlFromSignedUrl(s, buckets)
        : null,
    ) as T;
  }

  /** the buckets our download links may point at */
  private ourBuckets(): Set<string> {
    if (this.bucketNames) return this.bucketNames;
    const buckets = new Set<string>();
    const configured = this.config.get('FIREBASE_STORAGE_BUCKET');
    if (configured) buckets.add(configured);
    try {
      const { project_id: projectId } = JSON.parse(
        this.config.get('FIREBASE_SERVICE_ACCOUNT_JSON'),
      );
      if (projectId) {
        buckets.add(`${projectId}.appspot.com`);
        buckets.add(`${projectId}.firebasestorage.app`);
      }
    } catch {
      // only the configured bucket then
    }
    this.bucketNames = buckets;
    return buckets;
  }

  /**
   * Deletes the files behind these download links, e.g. when a note, a
   * client or an account is deleted. Best effort: links that aren't ours
   * are skipped, and a file that's already gone or fails to delete is
   * logged, never thrown, so the record's own delete still goes through.
   * Returns how many files were deleted.
   */
  async deleteFilesByUrl(urls: Iterable<unknown>): Promise<number> {
    const buckets = this.ourBuckets();
    const targets = new Map<string, { bucket: string; path: string }>();
    for (const url of urls) {
      const target = storageObjectFromUrl(url, buckets);
      if (target) targets.set(`${target.bucket}/${target.path}`, target);
    }
    let deleted = 0;
    for (const { bucket, path } of targets.values()) {
      try {
        await firebaseAdmin
          .storage()
          .bucket(bucket)
          .file(path)
          .delete({ ignoreNotFound: true });
        deleted++;
      } catch (error) {
        console.error(`unable to delete stored file ${path}`, error);
      }
    }
    return deleted;
  }

  async deleteFileFromBucket(filePath: string) {
    try {
      await firebaseAdmin.storage().bucket().file(filePath).delete();
    } catch (error) {
      console.error({ error });
      throw new InternalServerErrorException('Something went wrong');
    }
  }
}
