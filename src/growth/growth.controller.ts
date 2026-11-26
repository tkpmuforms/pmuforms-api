import { OwnerOnly } from 'src/auth/decorator/actor.decorator';
import { Controller, Get, Header, HttpCode, Post, Query } from '@nestjs/common';
import { GetUser, Public, Roles } from 'src/auth/decorator';
import { UserRole } from 'src/enums';
import { OnboardingService } from './onboarding.service';
import { ReferralsService } from './referrals.service';

const page = (title: string, body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title></head>
<body style="font-family:Arial,Helvetica,sans-serif;background:#f6f4f8;margin:0;padding:48px 16px;color:#111;">
<div style="max-width:480px;margin:0 auto;background:#fff;border-radius:10px;padding:28px;">
<h1 style="font-size:22px;margin:0 0 12px 0;color:#8e2d8e;">${title}</h1>
<p style="font-size:16px;line-height:1.5;margin:0;">${body}</p>
</div></body></html>`;

@Controller('api')
export class GrowthController {
  constructor(
    private readonly referrals: ReferralsService,
    private readonly onboarding: OnboardingService,
  ) {}

  /** The artist's referral link and how many friends signed up and paid. */
  @Roles(UserRole.ARTIST)
  @OwnerOnly()
  @Get('/referrals/me')
  referralSummary(@GetUser('userId') artistId: string) {
    return this.referrals.summary(artistId);
  }

  /**
   * The discount to offer on the payment step: a referral, the code they
   * signed up with, or the current signup code (e.g. the holiday code).
   */
  @Roles(UserRole.ARTIST)
  @OwnerOnly()
  @Get('/growth/offer')
  offer(@GetUser('userId') artistId: string) {
    return this.onboarding.offerForArtist(artistId);
  }

  /** Link in the footer of onboarding emails. */
  @Public()
  @Get('/growth/unsubscribe')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async unsubscribePage(
    @Query('u') userId: unknown,
    @Query('t') token: unknown,
  ) {
    const ok = await this.onboarding.unsubscribe(userId, token);
    return ok
      ? page(
          "You're unsubscribed",
          "You won't get PMU Forms tips and setup reminders any more. You'll still get emails about your account, like receipts and client form notifications.",
        )
      : page(
          'Link not valid',
          'This unsubscribe link is incomplete or has expired. Reply to any of our emails and we will take you off the list.',
        );
  }

  /** One-click unsubscribe from the mail app (List-Unsubscribe-Post). */
  @Public()
  @Post('/growth/unsubscribe')
  @HttpCode(200)
  async unsubscribeOneClick(
    @Query('u') userId: unknown,
    @Query('t') token: unknown,
  ) {
    const ok = await this.onboarding.unsubscribe(userId, token);
    return { unsubscribed: ok };
  }
}
