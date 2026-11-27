import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Actor, personName } from 'src/auth/decorator';
import { AppConfigService } from 'src/config/config.service';
import {
  TeamMember,
  TeamMemberDocument,
  TeamMemberStatus,
  UserDocument,
} from 'src/database/schema';
import { UtilsService } from 'src/utils/utils.service';
import { renderTeamInviteEmail } from './team-invite-email';

/** The owner plus this many people. */
export const TEAM_SEAT_LIMIT = 5;
export const INVITE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

const hashToken = (token: string) =>
  createHash('sha256').update(token).digest('hex');

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const sameEmail = (email: string) =>
  new RegExp(`^${escapeRegex(email.trim())}$`, 'i');

export const normalizeEmail = (raw: unknown) =>
  typeof raw === 'string' ? raw.trim().toLowerCase() : '';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** What the owner's Team page shows for each person. */
const present = (m: TeamMember, now = new Date()) => ({
  id: m.id,
  email: m.email,
  firstName: m.firstName ?? '',
  lastName: m.lastName ?? '',
  status: m.status,
  invitedAt: m.invitedAt ?? null,
  joinedAt: m.joinedAt ?? null,
  lastActiveAt: m.lastActiveAt ?? null,
  inviteExpired:
    m.status === TeamMemberStatus.INVITED &&
    !!m.inviteExpiresAt &&
    m.inviteExpiresAt <= now,
});

@Injectable()
export class TeamService {
  private readonly logger = new Logger(TeamService.name);

  constructor(
    @InjectModel('team-members')
    private readonly members: Model<TeamMemberDocument>,
    @InjectModel('users') private readonly users: Model<UserDocument>,
    private readonly utils: UtilsService,
    private readonly config: AppConfigService,
  ) {}

  ownerName(owner: UserDocument) {
    return personName(owner.profile?.firstName, owner.profile?.lastName);
  }

  async list(ownerId: string) {
    const rows = await this.members
      .find({ ownerId, status: { $ne: TeamMemberStatus.REMOVED } })
      .sort({ createdAt: 1 })
      .lean<TeamMember[]>();
    return { members: rows.map((m) => present(m)), seatLimit: TEAM_SEAT_LIMIT };
  }

  async invite(owner: UserDocument, rawEmail: unknown) {
    const p = owner.profile;
    if (
      !p?.firstName?.trim() ||
      !p?.lastName?.trim() ||
      !p?.phoneNumber?.trim()
    ) {
      throw new BadRequestException(
        "Add your first name, last name and phone number in Owner's details before inviting your team.",
      );
    }
    const email = normalizeEmail(rawEmail);
    if (!EMAIL.test(email)) {
      throw new BadRequestException('Enter a valid email address.');
    }
    if (owner.email && owner.email.toLowerCase() === email) {
      throw new BadRequestException("That's your own email.");
    }
    if (await this.users.exists({ email: sameEmail(email) })) {
      throw new ConflictException(
        'This email already has its own PMU Forms account. Invite a different email.',
      );
    }

    const now = new Date();
    const existing = await this.members.findOne({
      email,
      $or: [
        { status: TeamMemberStatus.ACTIVE },
        { status: TeamMemberStatus.INVITED, inviteExpiresAt: { $gt: now } },
        { status: TeamMemberStatus.INVITED, ownerId: owner.userId },
      ],
    });
    if (existing && existing.ownerId !== owner.userId) {
      throw new ConflictException(
        "This email is already on another business's team.",
      );
    }
    if (existing?.status === TeamMemberStatus.ACTIVE) {
      throw new ConflictException('This person is already on your team.');
    }
    // already invited here: send a fresh invite instead of a second seat
    if (existing) return this.sendInvite(owner, existing);

    const taken = await this.members.countDocuments({
      ownerId: owner.userId,
      status: { $in: [TeamMemberStatus.INVITED, TeamMemberStatus.ACTIVE] },
    });
    if (taken >= TEAM_SEAT_LIMIT) {
      throw new BadRequestException(
        `Your team is full (${TEAM_SEAT_LIMIT} people). Remove someone to invite another.`,
      );
    }

    const member = await this.members.create({
      id: randomUUID(),
      ownerId: owner.userId,
      email,
      status: TeamMemberStatus.INVITED,
    });
    return this.sendInvite(owner, member);
  }

  async resend(owner: UserDocument, memberId: string) {
    const member = await this.members.findOne({
      id: memberId,
      ownerId: owner.userId,
      status: TeamMemberStatus.INVITED,
    });
    if (!member) throw new NotFoundException('Invite not found');
    return this.sendInvite(owner, member);
  }

  /** Cancels an invite, or takes someone off the team straight away. */
  async remove(ownerId: string, memberId: string) {
    const member = await this.members.findOneAndUpdate(
      { id: memberId, ownerId, status: { $ne: TeamMemberStatus.REMOVED } },
      {
        $set: { status: TeamMemberStatus.REMOVED, removedAt: new Date() },
        $unset: { inviteTokenHash: 1, inviteExpiresAt: 1 },
      },
      { new: true },
    );
    if (!member) throw new NotFoundException('Team member not found');
    return present(member);
  }

  private async sendInvite(owner: UserDocument, member: TeamMemberDocument) {
    const token = randomBytes(32).toString('base64url');
    member.inviteTokenHash = hashToken(token);
    member.inviteExpiresAt = new Date(Date.now() + INVITE_DAYS * DAY_MS);
    member.invitedAt = new Date();
    await member.save();

    const base = (
      this.config.get('ARTIST_APP_URL') ?? 'https://artist.pmuforms.com'
    ).replace(/\/+$/, '');
    const ownerName = this.ownerName(owner) || owner.businessName;
    const { subject, html } = renderTeamInviteEmail({
      ownerName,
      businessName: owner.businessName || ownerName,
      email: member.email,
      link: `${base}/join/${token}`,
      expiresInDays: INVITE_DAYS,
    });
    try {
      await this.utils.sendEmailOrThrow({
        to: member.email,
        subject,
        message: html,
        fromName: owner.businessName || 'PMU Forms',
        replyTo: owner.email,
      });
    } catch (error) {
      this.logger.error(
        `Team invite to ${member.id} failed: ${(error as Error).message}`,
      );
      throw new BadRequestException(
        "We couldn't send the invite email. Please try again.",
      );
    }
    return present(member);
  }

  /** For the join page: whose team, and which email to sign in with. */
  async inviteInfo(token: string) {
    const member = await this.members
      .findOne({ inviteTokenHash: hashToken(token) })
      .lean<TeamMember>();
    if (!member) {
      throw new NotFoundException(
        'This invite link is no longer valid. Ask for a new one.',
      );
    }
    const owner = await this.users
      .findOne({ userId: member.ownerId })
      .select('businessName profile')
      .lean<UserDocument>();
    return {
      businessName: owner?.businessName ?? '',
      ownerName: owner
        ? personName(owner.profile?.firstName, owner.profile?.lastName)
        : '',
      email: member.email,
      expired:
        member.status !== TeamMemberStatus.INVITED ||
        !member.inviteExpiresAt ||
        member.inviteExpiresAt <= new Date(),
    };
  }

  /**
   * The latest invite for this email that ran out before they signed in:
   * whose team it was, so they can ask for a new one.
   */
  async expiredInviteFor(rawEmail: unknown) {
    const email = normalizeEmail(rawEmail);
    if (!email) return null;
    const invite = await this.members
      .findOne({
        email,
        status: TeamMemberStatus.INVITED,
        inviteExpiresAt: { $lte: new Date() },
      })
      .sort({ invitedAt: -1 });
    if (!invite) return null;
    const owner = await this.users.findOne({ userId: invite.ownerId });
    if (!owner) return null;
    return {
      businessName: owner.businessName ?? '',
      ownerName: this.ownerName(owner) || owner.businessName || '',
    };
  }

  /** The team this person signs in to, if they're on one. */
  activeMembershipFor(uid: string) {
    return this.members.findOne({
      memberUid: uid,
      status: TeamMemberStatus.ACTIVE,
    });
  }

  /**
   * Someone signing in for the first time with an invited, verified email
   * joins that team instead of getting a business of their own.
   */
  claimInvite(uid: string, email: string) {
    return this.members.findOneAndUpdate(
      {
        email: normalizeEmail(email),
        status: TeamMemberStatus.INVITED,
        inviteExpiresAt: { $gt: new Date() },
      },
      {
        $set: {
          status: TeamMemberStatus.ACTIVE,
          memberUid: uid,
          joinedAt: new Date(),
        },
        $unset: { inviteTokenHash: 1, inviteExpiresAt: 1 },
      },
      { new: true, sort: { invitedAt: -1 } },
    );
  }

  async updateMyName(
    actor: Actor,
    raw: { firstName?: unknown; lastName?: unknown },
  ) {
    if (actor.role !== 'member') {
      throw new BadRequestException("Update your name in Owner's details.");
    }
    const clean = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const firstName = clean(raw.firstName);
    const lastName = clean(raw.lastName);
    if (!firstName || !lastName) {
      throw new BadRequestException('Enter your first and last name.');
    }
    if (firstName.length > 50 || lastName.length > 50) {
      throw new BadRequestException('Names can be up to 50 characters.');
    }
    const member = await this.members.findOneAndUpdate(
      { id: actor.id, status: TeamMemberStatus.ACTIVE },
      { $set: { firstName, lastName } },
      { new: true },
    );
    if (!member) throw new NotFoundException('Team member not found');
    return { firstName, lastName };
  }

  /** What the app needs to know about whoever is signed in. */
  async describe(actor: Actor | undefined, owner: UserDocument) {
    if (!actor) return null;
    if (actor.role === 'owner') {
      return { id: actor.id, role: 'owner' as const, name: actor.name };
    }
    const member = await this.members
      .findOne({ id: actor.id })
      .lean<TeamMember>();
    return {
      id: actor.id,
      role: 'member' as const,
      name: actor.name,
      firstName: member?.firstName ?? '',
      lastName: member?.lastName ?? '',
      email: member?.email ?? '',
      ownerName: this.ownerName(owner) || owner.businessName,
    };
  }

  /**
   * Everyone who has worked in the account, removed people included, so
   * older records can still say who did them.
   */
  async people(owner: UserDocument) {
    const members = await this.members
      .find({
        ownerId: owner.userId,
        status: { $ne: TeamMemberStatus.INVITED },
      })
      .select('id firstName lastName email')
      .lean<TeamMember[]>();
    return [
      {
        id: owner.userId,
        name: this.ownerName(owner) || owner.businessName || 'Owner',
        role: 'owner' as const,
      },
      ...members.map((m) => ({
        id: m.id,
        name: personName(m.firstName, m.lastName, m.email),
        role: 'member' as const,
      })),
    ];
  }
}
