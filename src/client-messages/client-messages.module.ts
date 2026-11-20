import { Module } from '@nestjs/common';
import { FormLinkIssuer } from 'src/form-links/form-link-issuer.service';
import { FormsService } from 'src/forms/forms.service';
import { AiComposerService } from './ai-composer.service';
import {
  ClientMessagesController,
  HealingPhotosController,
} from './client-messages.controller';
import { ClientNotesLogService } from './client-notes-log.service';
import { FirebaseService } from 'src/firebase/firebase.service';
import { ClientMessagesScheduler } from './client-messages.scheduler';
import { ClientMessagesService } from './client-messages.service';

@Module({
  controllers: [ClientMessagesController, HealingPhotosController],
  providers: [
    ClientMessagesService,
    ClientMessagesScheduler,
    AiComposerService,
    FormsService,
    FormLinkIssuer,
    ClientNotesLogService,
    FirebaseService,
  ],
  exports: [AiComposerService, ClientNotesLogService],
})
export class ClientMessagesModule {}
