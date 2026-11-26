import { Module } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { UrlService } from 'src/url/url.service';
import { FirebaseService } from 'src/firebase/firebase.service';
import { StripeModule } from 'src/stripe/stripe.module';
import { StripeService } from 'src/stripe/stripe.service';
import { AccountDeletionService } from './account-deletion.service';

@Module({
  imports: [StripeModule],
  controllers: [UsersController],
  providers: [
    UsersService,
    UrlService,
    FirebaseService,
    StripeService,
    AccountDeletionService,
  ],
})
export class UsersModule {}
