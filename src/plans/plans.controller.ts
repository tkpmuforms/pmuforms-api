import { Controller, Get, Query } from '@nestjs/common';
import { GetUser, Roles } from 'src/auth/decorator';
import { UserDocument } from 'src/database/schema';
import { UserRole } from 'src/enums';
import { PlanLimitsService } from './plan-limits.service';

@Controller('api/plans')
export class PlansController {
  constructor(private readonly limits: PlanLimitsService) {}

  /**
   * The account's plan, its limits (Starter only) and what's used: shown on
   * the dashboard and before adding a client or appointment. Team members see
   * the owner's account.
   */
  @Roles(UserRole.ARTIST)
  @Get('/usage')
  usage(@GetUser() artist: UserDocument, @Query('tz') timeZone?: string) {
    return this.limits.summary(artist, timeZone);
  }
}
