import { Module } from '@nestjs/common';
import { FilledFormsService } from 'src/filled-forms/filled-forms.service';
import { FirebaseService } from 'src/firebase/firebase.service';
import { FormsService } from 'src/forms/forms.service';
import { FormLinkIssuer } from './form-link-issuer.service';
import { FormLinksController } from './form-links.controller';
import { FormLinksService } from './form-links.service';

@Module({
  controllers: [FormLinksController],
  providers: [
    FormLinksService,
    FormLinkIssuer,
    FormsService,
    FilledFormsService,
    FirebaseService,
  ],
})
export class FormLinksModule {}
