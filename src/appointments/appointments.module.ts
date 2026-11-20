import { Module } from '@nestjs/common';
import { AppointmentsController } from './appointments.controller';
import { AppointmentsService } from './appointments.service';
import { FormLinkIssuer } from 'src/form-links/form-link-issuer.service';
import { FormsService } from 'src/forms/forms.service';
import { ClientNotesLogService } from 'src/client-messages/client-notes-log.service';

@Module({
  controllers: [AppointmentsController],
  providers: [
    AppointmentsService,
    FormsService,
    FormLinkIssuer,
    ClientNotesLogService,
  ],
  exports: [AppointmentsService],
})
export class AppointmentsModule {}
