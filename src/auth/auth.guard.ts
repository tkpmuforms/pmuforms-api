import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';
import { Reflector } from '@nestjs/core';
import { AppConfigService } from 'src/config/config.service';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  UserDocument,
  CustomerDocument,
  TeamMemberDocument,
  TeamMemberStatus,
} from 'src/database/schema';
import { UserRole } from 'src/enums';
import { Actor, IS_PUBLIC_KEY, OWNER_ONLY_KEY, personName } from './decorator';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private jwtService: JwtService,
    @InjectModel('users') private userModel: Model<UserDocument>,
    @InjectModel('customers') private customerModel: Model<CustomerDocument>,
    @InjectModel('team-members')
    private teamMemberModel: Model<TeamMemberDocument>,
    private configService: AppConfigService,
    private reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }
    const request = context.switchToHttp().getRequest();
    const token = this.extractTokenFromHeader(request);
    if (!token) {
      throw new UnauthorizedException('no token');
    }
    let actor: Actor | undefined;
    try {
      const payload = await this.jwtService.verifyAsync(token, {
        secret: this.configService.get('JWT_SECRET'),
      });

      // Get the user from the database
      let user: UserDocument | CustomerDocument;

      if (payload.role === UserRole.ARTIST) {
        user = await this.userModel.findOne({ userId: payload.sub });
      }
      if (payload.role === UserRole.CUSTOMER) {
        user = await this.customerModel.findOne({ id: payload.sub });
      }
      if (!user) {
        throw new UnauthorizedException();
      }

      if (payload.role === UserRole.ARTIST) {
        const artist = user as UserDocument;
        if (payload.actorId) {
          // a team member, working in the owner's account
          actor = await this.memberActor(payload.actorId, artist.userId);
        } else {
          actor = {
            id: artist.userId,
            uid: artist.userId,
            role: 'owner',
            name: personName(
              artist.profile?.firstName,
              artist.profile?.lastName,
              artist.businessName ?? '',
            ),
          };
          user.lastLoggedIn = new Date();
          await user.save();
        }
      } else {
        user.lastLoggedIn = new Date();
        await user.save();
      }

      request['user'] = user;
      request['userRole'] = payload.role;
      request['artistId'] = payload.artistId ?? null;
      request['actor'] = actor;
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      throw new UnauthorizedException();
    }

    const ownerOnly = this.reflector.getAllAndOverride<boolean>(
      OWNER_ONLY_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (ownerOnly && actor?.role === 'member') {
      throw new ForbiddenException(
        'Only the account owner can do this. Ask them to make the change.',
      );
    }
    return true;
  }

  /** null when they were removed from the team: they're signed out. */
  private async memberActor(memberId: string, ownerId: string): Promise<Actor> {
    const member = await this.teamMemberModel.findOneAndUpdate(
      { id: memberId, ownerId, status: TeamMemberStatus.ACTIVE },
      { $set: { lastActiveAt: new Date() } },
      { new: true },
    );
    if (!member?.memberUid) {
      throw new UnauthorizedException(
        "You're no longer on this account's team.",
      );
    }
    return {
      id: member.id,
      uid: member.memberUid,
      role: 'member',
      name: personName(member.firstName, member.lastName, member.email),
    };
  }

  private extractTokenFromHeader(request: Request): string | undefined {
    const [type, token] = request.headers.authorization?.split(' ') ?? [];
    return type === 'Bearer' ? token : undefined;
  }
}
