import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  Actor,
  GetActor,
  GetUser,
  OwnerOnly,
  Public,
  Roles,
} from 'src/auth/decorator';
import { UserDocument } from 'src/database/schema';
import { UserRole } from 'src/enums';
import { TeamService } from './team.service';

@Controller('api/team')
export class TeamController {
  constructor(private readonly team: TeamService) {}

  // ---- the owner's Team page

  @Roles(UserRole.ARTIST)
  @OwnerOnly()
  @Get('/')
  list(@GetUser('userId') ownerId: string) {
    return this.team.list(ownerId);
  }

  @Roles(UserRole.ARTIST)
  @OwnerOnly()
  @Post('/invites')
  async invite(
    @GetUser() owner: UserDocument,
    @Body() body: { email?: unknown },
  ) {
    return { member: await this.team.invite(owner, body?.email) };
  }

  @Roles(UserRole.ARTIST)
  @OwnerOnly()
  @Post('/invites/:id/resend')
  async resend(@GetUser() owner: UserDocument, @Param('id') id: string) {
    return { member: await this.team.resend(owner, id) };
  }

  @Roles(UserRole.ARTIST)
  @OwnerOnly()
  @Delete('/members/:id')
  async remove(@GetUser('userId') ownerId: string, @Param('id') id: string) {
    return { member: await this.team.remove(ownerId, id) };
  }

  // ---- anyone in the account

  /** Names for "Added by" and "Performed by", removed people included. */
  @Roles(UserRole.ARTIST)
  @Get('/people')
  async people(@GetUser() owner: UserDocument) {
    return { people: await this.team.people(owner) };
  }

  /** A team member adds or changes their own name. */
  @Roles(UserRole.ARTIST)
  @Patch('/me')
  async updateMe(
    @GetActor() actor: Actor,
    @Body() body: { firstName?: unknown; lastName?: unknown },
  ) {
    return { me: await this.team.updateMyName(actor, body ?? {}) };
  }

  // ---- the join page, before signing in

  @Public()
  @Get('/invites/:token')
  inviteInfo(@Param('token') token: string) {
    return this.team.inviteInfo(token);
  }
}
