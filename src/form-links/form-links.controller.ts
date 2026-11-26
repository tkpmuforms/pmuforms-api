import { Actor, GetActor, actorRef } from 'src/auth/decorator/actor.decorator';
import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { GetUser, Public, Roles } from 'src/auth/decorator';
import { UserDocument } from 'src/database/schema';
import { UserRole } from 'src/enums';
import { CreateFormLinkDto, SubmitFormLinkDto } from './dto';
import {
  FormLinksService,
  MAX_IMAGE_BYTES,
  UploadedImage,
} from './form-links.service';

/**
 * No-login links that let a client fill out one appointment's forms.
 * The public routes are authorised by the token in the path alone and only
 * ever reach that one appointment.
 */
@Controller('api/form-links')
export class FormLinksController {
  constructor(private formLinksService: FormLinksService) {}

  @Roles(UserRole.ARTIST)
  @Post('/')
  async createFormLink(
    @GetUser() artist: UserDocument,
    @Body() dto: CreateFormLinkDto,
    @GetActor() actor?: Actor,
  ) {
    return await this.formLinksService.createLink(
      artist,
      dto.appointmentId,
      actorRef(actor),
    );
  }

  @Public()
  @Get('/:token')
  async getSession(@Param('token') token: string) {
    return await this.formLinksService.getSession(token);
  }

  @Public()
  @Post('/:token/forms/:formTemplateId')
  async submitForm(
    @Param('token') token: string,
    @Param('formTemplateId') formTemplateId: string,
    @Body() dto: SubmitFormLinkDto,
  ) {
    return await this.formLinksService.submitForm(
      token,
      formTemplateId,
      dto.data,
    );
  }

  @Public()
  @Post('/:token/images')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_IMAGE_BYTES } }),
  )
  async uploadImage(
    @Param('token') token: string,
    @UploadedFile() file?: UploadedImage,
  ) {
    return await this.formLinksService.uploadImage(token, file);
  }
}
