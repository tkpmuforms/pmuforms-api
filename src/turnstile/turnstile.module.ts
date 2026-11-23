import { Global, Module } from '@nestjs/common';
import { TurnstileService } from './turnstile.service';

/** Cloudflare Turnstile verification, available to any module. */
@Global()
@Module({
  providers: [TurnstileService],
  exports: [TurnstileService],
})
export class TurnstileModule {}
