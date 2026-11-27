import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ForbiddenException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { JwtService } from '@nestjs/jwt';
import { AppConfigService } from 'src/config/config.service';
import { FirebaseService } from 'src/firebase/firebase.service';
import {
  CustomerDocument,
  UserDocument,
  RelationshipDocument,
} from 'src/database/schema';
import { UserRole } from 'src/enums';
import { UtilsService } from 'src/utils/utils.service';
import { ChangePasswordDto } from './dto';
import { sanitizeAcquisition } from 'src/growth/attribution';
import { OnboardingService } from 'src/growth/onboarding.service';
import { ReferralsService } from 'src/growth/referrals.service';
import { TeamService } from 'src/team/team.service';
import { TeamMemberDocument } from 'src/database/schema';
import { PlanLimitsService } from 'src/plans/plan-limits.service';

@Injectable()
export class AuthService {
  constructor(
    @InjectModel('users') private userModel: Model<UserDocument>,
    @InjectModel('customers') private customerModel: Model<CustomerDocument>,
    @InjectModel('relationships')
    private relationshipModel: Model<RelationshipDocument>,
    private jwtService: JwtService,
    private configService: AppConfigService,
    private firebaseService: FirebaseService,
    private util: UtilsService,
    private referrals: ReferralsService,
    private onboarding: OnboardingService,
    private team: TeamService,
    // optional so tests can build the service without it
    @Optional() private planLimits?: PlanLimitsService,
  ) {}

  private async signToken(
    userId: string,
    role: UserRole,
    artistId?: string,
    actorId?: string,
  ) {
    const payload: {
      role: UserRole;
      sub: string;
      artistId?: string;
      actorId?: string;
    } = {
      role,
      sub: userId,
    };

    if (artistId) {
      payload.artistId = artistId;
    }
    // a team member: signed in to the owner's account (sub) as themselves
    if (actorId) {
      payload.actorId = actorId;
    }

    // 90 days for artists and 24hrs for customers
    const duration = role === UserRole.ARTIST ? '90d' : '1d';

    const token = await this.jwtService.signAsync(payload, {
      secret: this.configService.get('JWT_SECRET'),
      expiresIn: duration, // 3 months
    });

    return token;
  }

  /**
   * Signs the artist in, creating their account the first time. Called on
   * every login; `signup` (where they came from) is only used when the
   * account is created.
   */
  async createUser(
    accessToken: string,
    signup: {
      attribution?: unknown;
      platform?: unknown;
      /** from "Joining a team?": never create a business on this path */
      joinTeam?: boolean;
    } = {},
  ) {
    const auth = await this.firebaseService.verifyIdToken(accessToken);

    const { uid: artistId, email, name, email_verified } = auth;

    if (!email_verified) {
      throw new UnauthorizedException('Email not verified');
    }

    let userCreated = false;
    let artist = await this.userModel.findOne({ userId: artistId });

    // on someone's team (or invited to one): sign in to that account
    if (!artist) {
      const membership =
        (await this.team.activeMembershipFor(artistId)) ??
        (await this.team.claimInvite(artistId, email));
      if (membership) return this.signInMember(membership);

      // an invite that ran out: a new business here would be a mistake
      const expired = await this.team.expiredInviteFor(email);
      if (expired) {
        const team = expired.businessName
          ? `${expired.businessName}'s team`
          : 'the team';
        throw new ForbiddenException(
          `Your invite to ${team} has expired. Ask ${expired.ownerName || 'the account owner'} to send you a new one, then sign in again.`,
        );
      }
    }

    if (signup.joinTeam) {
      throw new ForbiddenException(
        artist
          ? `${email} already has its own PMU Forms account, so it can't join a team. Sign in with the email address your invite was sent to.`
          : `There's no team invite for ${email ?? 'this account'}. Sign in with the email address your invite was sent to.`,
      );
    }

    if (!artist) {
      userCreated = true;
      const acquisition = sanitizeAcquisition(
        signup.attribution,
        signup.platform,
      );
      artist = await this.userModel.create({
        userId: artistId,
        email,
        emailVerified: email_verified,
        businessName: name ?? 'New Business',
        businessUri: await this.util.generateBusinessUri(
          name ?? `New Business ${Date.now()}`,
          artistId,
        ),
        acquisition,
        onboardingEmailsStartedAt: new Date(),
      });

      if (acquisition.ref) {
        // a bad code or a lookup failure must not block signing up
        await this.referrals
          .attachReferrer(artist, acquisition.ref)
          .catch((err) =>
            console.error('Error saving referral:', (err as Error).message),
          );
      }
    }

    if (!email_verified) {
      throw new UnauthorizedException('Email not verified');
    }

    artist.emailVerified = email_verified;
    await artist.save();

    if (userCreated) {
      this.onboarding.sendWelcome(artist.userId).catch((err) => {
        console.error('Error sending welcome email:', err.message);
      });
    }

    const access_token = await this.signToken(artist.userId, UserRole.ARTIST);
    return { access_token, userCreated, artist };
  }

  private async signInMember(member: TeamMemberDocument) {
    const owner = await this.userModel.findOne({ userId: member.ownerId });
    if (!owner) {
      throw new UnauthorizedException(
        "The account you were invited to doesn't exist any more.",
      );
    }
    const access_token = await this.signToken(
      owner.userId,
      UserRole.ARTIST,
      undefined,
      member.id,
    );
    return {
      access_token,
      userCreated: false,
      artist: owner,
      teamMember: {
        id: member.id,
        firstName: member.firstName ?? '',
        lastName: member.lastName ?? '',
      },
    };
  }

  async createCustomer(accessToken: string, artistId?: string) {
    const auth = await this.firebaseService.verifyIdToken(accessToken);
    let userCreated = false;
    const { uid: customerId, email, name, email_verified } = auth;

    let artist: UserDocument | null = null;

    if (artistId) {
      artist = await this.userModel.findOne({
        $or: [{ userId: artistId }, { businessUri: artistId }],
      });

      if (!artist) {
        throw new UnauthorizedException(
          `Invalid form link, request a new link from your artist.`,
        );
      }
    }

    let customer = await this.customerModel.findOne({ id: customerId });

    if (!customer) {
      userCreated = true;
      customer = await this.customerModel.create({
        id: customerId,
        email,
        name: name,
        info: { client_name: name },
        emailVerified: email_verified,
      });
    }

    if (!email_verified) {
      throw new UnauthorizedException('Email not verified');
    }

    if (artist) {
      // Starter: a new client past the 10th is politely turned away, and
      // the artist is emailed
      const isNewClient = !(await this.relationshipModel.exists({
        artistId: artist.userId,
        customerId,
      }));
      if (isNewClient) {
        await this.planLimits?.assertCanAddClient(artist, {
          source: 'online',
          clientName: name,
          clientEmail: email,
        });
      }
      //create relationship
      try {
        const rel = await this.relationshipModel.findOneAndUpdate(
          { artistId: artist.userId, customerId },
          { artistId: artist.userId, customerId },
          { upsert: true, new: true, setDefaultsOnInsert: true },
        );

        console.log('relationship upserted for customer:', rel.customerId);
        if (isNewClient) void this.planLimits?.afterClientAdded(artist);
      } catch (err) {
        console.error('relationship upsert error:', err);
        throw err;
      }
    }

    customer.emailVerified = email_verified;
    await customer.save();

    // check if customer has an artist account
    const customerArtistAccount = await this.userModel.findOne({
      userId: customerId,
    });

    if (customerArtistAccount) {
      customer.artistUri = customerArtistAccount.businessUri;
      await customer.save();
    }

    const access_token = await this.signToken(
      customer.id,
      UserRole.CUSTOMER,
      artist?.userId,
    );

    return { access_token, userCreated, customer };
  }

  async switchCustomerAuthContext(customerId: string, artistId: string) {
    const relationship = await this.relationshipModel.findOne({
      artistId,
      customerId,
    });

    if (!relationship) {
      await this.relationshipModel.updateOne({
        artistId,
        customerId,
      });
    }

    const artist = await this.userModel.findOne({ userId: artistId });

    if (!artist) {
      throw new UnauthorizedException(`No artist found with id ${artistId}`);
    }

    const customer = await this.customerModel.findOne({ id: customerId });

    const access_token = await this.signToken(
      customer.id,
      UserRole.CUSTOMER,
      artistId,
    );

    return { access_token, customer };
  }

  private async sendEmailVerificationLink(email: string, link: string) {
    const subject = 'Verify your email address for PMUForms';
    const message = `
    <h1>Welcome to PMUForms!</h1>
    <p>To complete your registration, please verify your email address by clicking the link below:</p>
    <p><a href="${link}">Verify Email</a></p>
    <p>If you did not request this, please ignore this email.</p>
    <p>&nbsp;</p>
    <p>The PMUForms Team</p>
  `;

    await this.util.sendEmail({
      to: email,
      subject,
      message,
    });
  }

  async sendEmailVerification(uid: string) {
    const firebaseUser = await this.firebaseService.getUserById(uid);

    if (!firebaseUser) {
      throw new NotFoundException('User not found');
    }

    const { email, emailVerified } = firebaseUser;

    if (emailVerified) {
      throw new BadRequestException('Email already verified');
    }

    const link =
      await this.firebaseService.generateEmailVerificationLink(email);

    await this.sendEmailVerificationLink(email, link);

    return { message: 'Email Sent' };
  }

  async changePassword(userId: string, dto: ChangePasswordDto) {
    const { uid } = await this.firebaseService.verifyIdToken(
      dto.firebaseIdToken,
    );

    if (uid !== userId) {
      throw new UnauthorizedException('Invalid Token');
    }

    await this.firebaseService.updateUserPassword(uid, dto.newPassword);

    return { message: 'Password updated successfully' };
  }
}
