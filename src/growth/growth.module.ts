import { Module } from '@nestjs/common';
import { StripeModule } from 'src/stripe/stripe.module';
import { StripeService } from 'src/stripe/stripe.service';
import { GrowthController } from './growth.controller';
import { OnboardingScheduler } from './onboarding.scheduler';
import { OnboardingService } from './onboarding.service';
import { ReferralsService } from './referrals.service';

/** Signup sources, referrals and onboarding emails. */
@Module({
  imports: [StripeModule],
  controllers: [GrowthController],
  providers: [
    StripeService,
    ReferralsService,
    OnboardingService,
    OnboardingScheduler,
  ],
  exports: [ReferralsService, OnboardingService],
})
export class GrowthModule {}
