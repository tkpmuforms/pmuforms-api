import { TeamModule } from './team/team.module';
import { Module } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ScheduleModule } from '@nestjs/schedule';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import { HealthcheckModule } from './healthcheck/healthcheck.module';
import { AppConfigModule } from './config/config.module';
import { DatabaseModule } from './database/database.module';
import { ServicesModule } from './services/services.module';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { FirebaseService } from './firebase/firebase.service';
import { PrivateFileLinksInterceptor } from './firebase/private-file-links.interceptor';
import { AuthGuard } from './auth/auth.guard';
import { RolesGuard } from './auth/roles.guard';
import { AppointmentsModule } from './appointments/appointments.module';
import { CustomersModule } from './customers/customers.module';
import { UsersModule } from './users/users.module';
import { FormsModule } from './forms/forms.module';
import { FilledFormsModule } from './filled-forms/filled-forms.module';
import { MessagesModule } from './messages/messages.module';
import { ThrottlerModule } from '@nestjs/throttler';
import { THROTTLERS } from './config/throttle';
import { TurnstileModule } from './turnstile/turnstile.module';
import { UtilsModule } from './utils/utils.module';
import { SubscriptionModule } from './subscription/subscription.module';
import { SubscriptionGuard } from './subscription/subscription.guard';
import { RemindersModule } from './reminders/reminders.module';
import { StripeModule } from './stripe/stripe.module';
import { IntegrationsModule } from './integrations/integrations.module';
import { FormLinksModule } from './form-links/form-links.module';
import { ClientMessagesModule } from './client-messages/client-messages.module';
import { InventoryModule } from './inventory/inventory.module';
import { GrowthModule } from './growth/growth.module';

import { PlansModule } from './plans/plans.module';
@Module({
  imports: [
    TeamModule,
    ThrottlerModule.forRoot({ throttlers: THROTTLERS }),
    EventEmitterModule.forRoot(),
    ScheduleModule.forRoot(),
    AuthModule,
    HealthcheckModule,
    AppConfigModule,
    DatabaseModule,
    ServicesModule,
    AppointmentsModule,
    CustomersModule,
    UsersModule,
    FormsModule,
    FilledFormsModule,
    MessagesModule,
    UtilsModule,
    SubscriptionModule,
    RemindersModule,
    StripeModule,
    IntegrationsModule,
    FormLinksModule,
    ClientMessagesModule,
    InventoryModule,
    GrowthModule,
    PlansModule,
    TurnstileModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    FirebaseService,
    // stored-file links go out as short-lived signed links
    {
      provide: APP_INTERCEPTOR,
      useClass: PrivateFileLinksInterceptor,
    },
    {
      provide: APP_GUARD,
      useClass: AuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
    {
      provide: APP_GUARD,
      useClass: SubscriptionGuard,
    },
  ],
})
export class AppModule {}
