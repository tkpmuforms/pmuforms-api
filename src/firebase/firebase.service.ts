import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import firebaseAdmin from 'firebase-admin';
import { randomUUID } from 'node:crypto';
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

  async sendPushNotification(params: {
    title: string;
    body: string;
    fcmToken?: string;
  }) {
    try {
      const { title, body, fcmToken } = params;
      if (!fcmToken) {
        return;
      }
      const message = {
        notification: { title, body },
        token: fcmToken,
      };
      await getMessaging().send(message);
    } catch {
      console.error('Failed to send push notification');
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
      console.log('here');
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
   * Uploads a file and returns the same kind of long-lived download URL the
   * client SDK's getDownloadURL() gives, so stored form data looks identical
   * whether the upload came from the browser or from the API.
   */
  async uploadFile(params: {
    path: string;
    data: Buffer;
    contentType: string;
  }) {
    const bucket = this.getBucket();
    const downloadToken = randomUUID();

    await bucket.file(params.path).save(params.data, {
      resumable: false,
      contentType: params.contentType,
      metadata: {
        metadata: { firebaseStorageDownloadTokens: downloadToken },
      },
    });

    return `https://firebasestorage.googleapis.com/v0/b/${
      bucket.name
    }/o/${encodeURIComponent(params.path)}?alt=media&token=${downloadToken}`;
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

  async deleteFileFromBucket(filePath: string) {
    try {
      await firebaseAdmin.storage().bucket().file(filePath).delete();
    } catch (error) {
      console.error({ error });
      throw new InternalServerErrorException('Something went wrong');
    }
  }
}
