import { GrowthModule } from 'src/growth/growth.module';
import { TeamModule } from 'src/team/team.module';
import { Module } from '@nestjs/common';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { JwtModule } from '@nestjs/jwt';
import { FirebaseService } from 'src/firebase/firebase.service';

@Module({
  imports: [
    GrowthModule,
    TeamModule,
    JwtModule.register({
      global: true,
    }),
  ],
  providers: [AuthService, FirebaseService],
  controllers: [AuthController],
})
export class AuthModule {}
