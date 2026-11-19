import { Module } from '@nestjs/common';
import { AppointmentsModule } from 'src/appointments/appointments.module';
import { CustomersModule } from 'src/customers/customers.module';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { SquareService } from './square/square.service';
import { SquareWebhookService } from './square/square-webhook.service';

@Module({
  imports: [AppointmentsModule, CustomersModule],
  controllers: [IntegrationsController],
  providers: [IntegrationsService, SquareService, SquareWebhookService],
})
export class IntegrationsModule {}
