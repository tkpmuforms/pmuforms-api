import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { from, mergeMap } from 'rxjs';
import { FirebaseService } from './firebase.service';

/**
 * Client photos, form photos and signatures are stored by their long-lived
 * download link, which opens for anyone who has it. Every response swaps
 * those for one-hour signed links, so the long-lived ones never leave the
 * API. Who may see a record is still decided by the endpoint itself.
 */
@Injectable()
export class PrivateFileLinksInterceptor implements NestInterceptor {
  constructor(private readonly firebase: FirebaseService) {}

  intercept(context: ExecutionContext, next: CallHandler) {
    if (context.getType() !== 'http') return next.handle();
    return next
      .handle()
      .pipe(mergeMap((body) => from(this.firebase.signStoredLinks(body))));
  }
}
