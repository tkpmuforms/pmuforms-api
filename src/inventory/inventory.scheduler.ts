import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { UsageService } from './usage.service';

@Injectable()
export class InventoryScheduler {
  private readonly logger = new Logger(InventoryScheduler.name);
  private running = false;

  constructor(private readonly usage: UsageService) {}

  // settles product saves interrupted mid-way; normally finds nothing
  @Cron(CronExpression.EVERY_5_MINUTES)
  async reconcileUsages() {
    if (this.running) return;
    this.running = true;
    try {
      const result = await this.usage.reconcile();
      if (result.pending || result.reversing) {
        this.logger.log(
          `Settled ${result.pending} pending and ${result.reversing} reversing usages`,
        );
      }
    } catch (error) {
      this.logger.error(`Usage reconcile failed: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }
}
