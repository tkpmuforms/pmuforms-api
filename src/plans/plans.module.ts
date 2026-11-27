import { Global, Module } from '@nestjs/common';
import { PlanLimitsService } from './plan-limits.service';
import { PlansController } from './plans.controller';

/** Starter and Pro: the Starter limits, checked wherever clients and appointments are added. */
@Global()
@Module({
  controllers: [PlansController],
  providers: [PlanLimitsService],
  exports: [PlanLimitsService],
})
export class PlansModule {}
