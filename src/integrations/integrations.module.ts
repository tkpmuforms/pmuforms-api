import { Module } from '@nestjs/common';
import { AppointmentsModule } from 'src/appointments/appointments.module';
import { CustomersModule } from 'src/customers/customers.module';
import { ClientMessagesModule } from 'src/client-messages/client-messages.module';
import { PaymentRequestsController } from './payments/payment-requests.controller';
import { PaymentRequestsService } from './payments/payment-requests.service';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { SquareService } from './square/square.service';
import { SquareWebhookService } from './square/square-webhook.service';

@Module({
  imports: [AppointmentsModule, CustomersModule, ClientMessagesModule],
  controllers: [IntegrationsController, PaymentRequestsController],
  providers: [
    IntegrationsService,
    SquareService,
    SquareWebhookService,
    PaymentRequestsService,
  ],
})
export class IntegrationsModule {}
