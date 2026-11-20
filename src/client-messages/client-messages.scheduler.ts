import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AppConfigService } from 'src/config/config.service';
import { ClientMessagesService } from './client-messages.service';

@Injectable()
export class ClientMessagesScheduler {
  private readonly logger = new Logger(ClientMessagesScheduler.name);
  private running = false;

  constructor(
    private readonly clientMessages: ClientMessagesService,
    private readonly config: AppConfigService,
  ) {}

  @Cron(CronExpression.EVERY_10_MINUTES)
  async tick() {
    if (!this.config.get('CLIENT_MESSAGES_AUTOSEND') || this.running) return;

    this.running = true;
    try {
      const sent = await this.clientMessages.runAutomaticMessages();
      if (sent.length)
        this.logger.log(`Sent ${sent.length} automatic client emails`);
    } catch (error) {
      this.logger.error(
        `Automatic client emails failed: ${(error as Error).message}`,
      );
    } finally {
      this.running = false;
    }
  }
}
