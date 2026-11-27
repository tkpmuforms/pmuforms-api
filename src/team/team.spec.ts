import {
  BadRequestException,
  ConflictException,
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Model } from 'mongoose';
import { AuthGuard } from 'src/auth/auth.guard';
import { OWNER_ONLY_KEY } from 'src/auth/decorator';
import {
  CustomerDocument,
  CustomerSchema,
  TeamMemberDocument,
  TeamMemberSchema,
  TeamMemberStatus,
  UserDocument,
  UserSchema,
} from 'src/database/schema';
import { UserRole } from 'src/enums';
import { AuthService } from 'src/auth/auth.service';
import { TEAM_SEAT_LIMIT, TeamService } from './team.service';

jest.setTimeout(120_000);

const SECRET = 'test-secret';

describe('team members', () => {
  let mongod: MongoMemoryServer;
  let conn: mongoose.Connection;
  let users: Model<UserDocument>;
  let members: Model<TeamMemberDocument>;
  let customers: Model<CustomerDocument>;
  let team: TeamService;
  let sent: Array<{ to: string; subject: string; message: string }>;
  const jwt = new JwtService();
  const config = {
    get: (key: string) =>
      ({ JWT_SECRET: SECRET, ARTIST_APP_URL: 'https://artist.test' })[key],
  };
  let n = 0;

  const newOwner = async (profile = true) => {
    const id = `owner-${++n}`;
    return users.create({
      userId: id,
      email: `${id}@studio.com`,
      businessName: `Studio ${n}`,
      businessUri: `studio-${n}`,
      ...(profile
        ? {
            profile: {
              firstName: 'Tia',
              lastName: 'Kane',
              phoneNumber: '+15125550199',
            },
          }
        : {}),
    });
  };

  /** the token from the last invite email */
  const lastInviteToken = () =>
    /\/join\/([A-Za-z0-9_-]+)/.exec(sent[sent.length - 1].message)![1];

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    conn = await mongoose.createConnection(mongod.getUri()).asPromise();
    users = conn.model('users', UserSchema) as never;
    members = conn.model('team-members', TeamMemberSchema) as never;
    customers = conn.model('customers', CustomerSchema) as never;
    await members.syncIndexes();
    // users has unique Stripe indexes these tests don't need
    await users.init();
    await users.collection.dropIndexes();
  });

  beforeEach(() => {
    sent = [];
    team = new TeamService(
      members,
      users,
      {
        sendEmailOrThrow: async (e: {
          to: string;
          subject: string;
          message: string;
        }) => {
          sent.push(e);
        },
      } as never,
      config as never,
    );
  });

  afterAll(async () => {
    await conn?.close();
    await mongod?.stop();
  });

  // ------------------------------------------------------------ inviting

  it("won't invite until the owner has added their name and phone", async () => {
    const owner = await newOwner(false);
    await expect(team.invite(owner, 'sam@ink.com')).rejects.toThrow(
      /Owner's details/,
    );
    expect(sent).toHaveLength(0);
  });

  it('invites by email, with a link that shows whose team it is', async () => {
    const owner = await newOwner();
    const member = await team.invite(owner, '  Sam@Ink.com ');
    expect(member).toMatchObject({ email: 'sam@ink.com', status: 'invited' });
    expect(sent[0].to).toBe('sam@ink.com');
    expect(sent[0].subject).toBe(
      `Tia Kane invited you to ${owner.businessName} on PMU Forms`,
    );

    const info = await team.inviteInfo(lastInviteToken());
    expect(info).toEqual({
      businessName: owner.businessName,
      ownerName: 'Tia Kane',
      email: 'sam@ink.com',
      expired: false,
    });
    // inviting again sends a fresh link instead of taking a second seat
    await team.invite(owner, 'sam@ink.com');
    expect((await team.list(owner.userId)).members).toHaveLength(1);
    await expect(team.inviteInfo('not-a-token')).rejects.toThrow(
      /no longer valid/,
    );
  });

  it('refuses emails that already have an account, are their own, or are on another team', async () => {
    const owner = await newOwner();
    const other = await newOwner();
    await expect(team.invite(owner, other.email.toUpperCase())).rejects.toThrow(
      ConflictException,
    );
    await expect(team.invite(owner, owner.email)).rejects.toThrow(
      "That's your own email.",
    );
    await expect(team.invite(owner, 'not an email')).rejects.toThrow(
      BadRequestException,
    );

    await team.invite(other, 'shared@ink.com');
    await expect(team.invite(owner, 'shared@ink.com')).rejects.toThrow(
      "This email is already on another business's team.",
    );
  });

  it(`stops at ${TEAM_SEAT_LIMIT} people, counting invites, and frees a seat on removal`, async () => {
    const owner = await newOwner();
    const invited = [];
    for (let i = 0; i < TEAM_SEAT_LIMIT; i++) {
      invited.push(await team.invite(owner, `artist${i}@ink.com`));
    }
    await expect(team.invite(owner, 'one-more@ink.com')).rejects.toThrow(
      /team is full/,
    );
    await team.remove(owner.userId, invited[0].id);
    await expect(team.invite(owner, 'one-more@ink.com')).resolves.toMatchObject(
      {
        status: 'invited',
      },
    );
  });

  // ------------------------------------------------------------- joining

  it('joins the team when the invited email signs in, and only that email', async () => {
    const owner = await newOwner();
    await team.invite(owner, 'jo@ink.com');

    expect(await team.claimInvite('uid-other', 'someone@else.com')).toBeNull();
    const joined = await team.claimInvite('uid-jo', 'JO@ink.com');
    expect(joined).toMatchObject({
      status: TeamMemberStatus.ACTIVE,
      memberUid: 'uid-jo',
      ownerId: owner.userId,
    });
    expect(joined!.inviteTokenHash).toBeUndefined();
    expect((await team.activeMembershipFor('uid-jo'))?.id).toBe(joined!.id);
  });

  it("doesn't join from an expired invite", async () => {
    const owner = await newOwner();
    const invite = await team.invite(owner, 'late@ink.com');
    await members.updateOne(
      { id: invite.id },
      { $set: { inviteExpiresAt: new Date(Date.now() - 1000) } },
    );
    expect(await team.claimInvite('uid-late', 'late@ink.com')).toBeNull();
    expect((await team.list(owner.userId)).members[0].inviteExpired).toBe(true);
  });

  it('members add their own name, and every name stays for old records', async () => {
    const owner = await newOwner();
    const invite = await team.invite(owner, 'ray@ink.com');
    await team.claimInvite('uid-ray', 'ray@ink.com');
    const actor = {
      id: invite.id,
      uid: 'uid-ray',
      role: 'member' as const,
      name: 'ray@ink.com',
    };

    await expect(
      team.updateMyName(actor, { firstName: 'Ray', lastName: ' ' }),
    ).rejects.toThrow('Enter your first and last name.');
    await team.updateMyName(actor, { firstName: ' Ray ', lastName: 'Diaz' });
    await team.remove(owner.userId, invite.id);

    expect(await team.people(owner)).toEqual([
      { id: owner.userId, name: 'Tia Kane', role: 'owner' },
      { id: invite.id, name: 'Ray Diaz', role: 'member' },
    ]);
  });

  // ------------------------------------------------------ the login check

  describe('signing in', () => {
    const reflector = new Reflector();
    let ownerOnly = false;
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockImplementation((key) =>
        key === OWNER_ONLY_KEY ? ownerOnly : false,
      );

    const run = async (payload: Record<string, unknown>) => {
      const guard = new AuthGuard(
        jwt,
        users,
        customers,
        members,
        config as never,
        reflector,
      );
      const token = await jwt.signAsync(payload, { secret: SECRET });
      const request: Record<string, any> = {
        headers: { authorization: `Bearer ${token}` },
      };
      const context = {
        switchToHttp: () => ({ getRequest: () => request }),
        getHandler: () => null,
        getClass: () => null,
      } as unknown as ExecutionContext;
      await guard.canActivate(context);
      return request;
    };

    it("puts a member in the owner's account as themselves", async () => {
      ownerOnly = false;
      const owner = await newOwner();
      const invite = await team.invite(owner, 'lee@ink.com');
      await team.claimInvite('uid-lee', 'lee@ink.com');
      await members.updateOne(
        { id: invite.id },
        { $set: { firstName: 'Lee', lastName: 'Ng' } },
      );

      const request = await run({
        role: UserRole.ARTIST,
        sub: owner.userId,
        actorId: invite.id,
      });
      expect(request.user.userId).toBe(owner.userId);
      expect(request.actor).toEqual({
        id: invite.id,
        uid: 'uid-lee',
        role: 'member',
        name: 'Lee Ng',
      });

      const asOwner = await run({ role: UserRole.ARTIST, sub: owner.userId });
      expect(asOwner.actor).toMatchObject({
        id: owner.userId,
        role: 'owner',
        name: 'Tia Kane',
      });
    });

    it('keeps members out of Settings, but not the owner', async () => {
      ownerOnly = true;
      const owner = await newOwner();
      const invite = await team.invite(owner, 'max@ink.com');
      await team.claimInvite('uid-max', 'max@ink.com');

      await expect(
        run({ role: UserRole.ARTIST, sub: owner.userId, actorId: invite.id }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        run({ role: UserRole.ARTIST, sub: owner.userId }),
      ).resolves.toBeTruthy();
      ownerOnly = false;
    });

    it('signs a removed member out', async () => {
      ownerOnly = false;
      const owner = await newOwner();
      const invite = await team.invite(owner, 'gone@ink.com');
      await team.claimInvite('uid-gone', 'gone@ink.com');
      await team.remove(owner.userId, invite.id);

      await expect(
        run({ role: UserRole.ARTIST, sub: owner.userId, actorId: invite.id }),
      ).rejects.toThrow(UnauthorizedException);
      // and a member token can't be pointed at another owner's account
      const other = await newOwner();
      const invite2 = await team.invite(other, 'stay@ink.com');
      await team.claimInvite('uid-stay', 'stay@ink.com');
      await expect(
        run({ role: UserRole.ARTIST, sub: owner.userId, actorId: invite2.id }),
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  // ------------------------------------------------------------ sign-in

  it('signs an invited email in to the team, not to a business of its own', async () => {
    const owner = await newOwner();
    const invite = await team.invite(owner, 'kim@ink.com');
    let firebaseUser = {
      uid: 'uid-kim',
      email: 'kim@ink.com',
      email_verified: true,
    };
    const auth = new AuthService(
      users,
      customers,
      {} as never,
      jwt,
      config as never,
      { verifyIdToken: async () => firebaseUser } as never,
      { generateBusinessUri: async () => `biz-${Date.now()}` } as never,
      { attachReferrer: async () => undefined } as never,
      { sendWelcome: async () => undefined } as never,
      team,
    );

    const signedIn = await auth.createUser('firebase-token');
    expect(signedIn.userCreated).toBe(false);
    expect(signedIn.artist.userId).toBe(owner.userId);
    expect(
      await jwt.verifyAsync(signedIn.access_token, { secret: SECRET }),
    ).toMatchObject({
      sub: owner.userId,
      actorId: invite.id,
    });
    expect(await users.exists({ userId: 'uid-kim' })).toBeNull();

    // next time, the same: the membership is found by their login
    const again = await auth.createUser('firebase-token');
    expect(again.artist.userId).toBe(owner.userId);

    // anyone not invited still gets their own business
    firebaseUser = {
      uid: 'uid-new',
      email: 'new@ink.com',
      email_verified: true,
    };
    const fresh = await auth.createUser('firebase-token');
    expect(fresh.userCreated).toBe(true);
    expect(fresh.artist.userId).toBe('uid-new');
  });

  describe('signing in to join a team', () => {
    let firebaseUser: { uid: string; email: string; email_verified: boolean };
    const signInAs = (uid: string, email: string) => {
      firebaseUser = { uid, email, email_verified: true };
    };
    const makeAuth = () =>
      new AuthService(
        users,
        customers,
        {} as never,
        jwt,
        config as never,
        { verifyIdToken: async () => firebaseUser } as never,
        { generateBusinessUri: async () => `biz-${Date.now()}` } as never,
        { attachReferrer: async () => undefined } as never,
        { sendWelcome: async () => undefined } as never,
        team,
      );

    it('never starts a business for an email with no invite', async () => {
      signInAs('uid-wrong', 'wrong@gmail.com');
      await expect(
        makeAuth().createUser('firebase-token', { joinTeam: true }),
      ).rejects.toThrow(
        "There's no team invite for wrong@gmail.com. Sign in with the email address your invite was sent to.",
      );
      expect(await users.exists({ userId: 'uid-wrong' })).toBeNull();
    });

    it('turns away an email that has a business of its own', async () => {
      const owner = await newOwner();
      signInAs(owner.userId, owner.email);
      await expect(
        makeAuth().createUser('firebase-token', { joinTeam: true }),
      ).rejects.toThrow(/already has its own PMU Forms account/);
    });

    it('joins with the invited email', async () => {
      const owner = await newOwner();
      await team.invite(owner, 'joiner@ink.com');
      signInAs('uid-joiner', 'joiner@ink.com');
      const res = await makeAuth().createUser('firebase-token', {
        joinTeam: true,
      });
      expect(res.artist.userId).toBe(owner.userId);
      expect(res.userCreated).toBe(false);
    });

    it('says to ask for a new invite when it ran out, on any sign-in', async () => {
      const owner = await newOwner();
      const invite = await team.invite(owner, 'late@ink.com');
      await members.updateOne(
        { id: invite.id },
        { inviteExpiresAt: new Date(Date.now() - 1000) },
      );
      signInAs('uid-late', 'late@ink.com');

      for (const signup of [{ joinTeam: true }, {}]) {
        await expect(
          makeAuth().createUser('firebase-token', signup),
        ).rejects.toThrow(
          `Your invite to ${owner.businessName}'s team has expired. Ask Tia Kane to send you a new one, then sign in again.`,
        );
      }
      expect(await users.exists({ userId: 'uid-late' })).toBeNull();

      // a new invite works
      await team.resend(owner, invite.id);
      const res = await makeAuth().createUser('firebase-token');
      expect(res.artist.userId).toBe(owner.userId);
    });
  });
});
