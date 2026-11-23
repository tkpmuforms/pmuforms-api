import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AppConfigService } from 'src/config/config.service';
import { OnboardingService } from './onboarding.service';

@Injectable()
export class OnboardingScheduler {
  private readonly logger = new Logger(OnboardingScheduler.name);
  private running = false;

  constructor(
    private readonly onboarding: OnboardingService,
    private readonly config: AppConfigService,
  ) {}

  @Cron(CronExpression.EVERY_30_MINUTES)
  async tick() {
    if (!this.config.get('ARTIST_ONBOARDING_EMAILS') || this.running) return;

    this.running = true;
    try {
      const sent = await this.onboarding.runDue();
      if (sent.length) this.logger.log(`Sent ${sent.length} onboarding emails`);
    } catch (error) {
      this.logger.error(
        `Onboarding emails failed: ${(error as Error).message}`,
      );
    } finally {
      this.running = false;
    }
  }
}
