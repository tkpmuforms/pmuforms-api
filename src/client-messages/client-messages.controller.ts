import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { GetUser, Public, Roles } from 'src/auth/decorator';
import { UserDocument } from 'src/database/schema';
import { UserRole } from 'src/enums';
import { SubscriptionBlock } from 'src/subscription/decorators';
import { ClientMessagesService } from './client-messages.service';
import {
  MAX_IMAGE_BYTES,
  UploadedImage,
} from 'src/form-links/form-links.service';
import {
  CareKindQueryDto,
  CompleteAppointmentDto,
  DraftCheckInDto,
  ScheduleCheckInDto,
  SendCareMessageDto,
} from './dto';

@SubscriptionBlock()
@Roles(UserRole.ARTIST)
@Controller('api/appointments')
export class ClientMessagesController {
  constructor(private readonly clientMessages: ClientMessagesService) {}

  @Post('/:appointmentId/complete')
  async completeAppointment(
    @GetUser() artist: UserDocument,
    @Param('appointmentId') appointmentId: string,
    @Body() dto: CompleteAppointmentDto,
  ) {
    return this.clientMessages.completeAppointment(
      artist.userId,
      appointmentId,
      {
        sendAftercare: dto.sendAftercare,
        aftercare: dto.aftercare,
        checkIn: dto.checkIn,
      },
    );
  }

  @Get('/:appointmentId/client-messages')
  async listMessages(
    @GetUser() artist: UserDocument,
    @Param('appointmentId') appointmentId: string,
  ) {
    const messages = await this.clientMessages.listForAppointment(
      artist.userId,
      appointmentId,
    );
    return { messages };
  }

  @Get('/:appointmentId/client-messages/preview')
  async previewMessage(
    @GetUser() artist: UserDocument,
    @Param('appointmentId') appointmentId: string,
    @Query() query: CareKindQueryDto,
  ) {
    return this.clientMessages.previewCare(
      artist.userId,
      appointmentId,
      query.type,
      // undefined: the default for the kind (AI for aftercare, form for pre-care)
      { useAi: query.ai },
    );
  }

  @Post('/:appointmentId/client-messages')
  async sendMessage(
    @GetUser() artist: UserDocument,
    @Param('appointmentId') appointmentId: string,
    @Body() dto: SendCareMessageDto,
  ) {
    const message = await this.clientMessages.sendCareNow(
      artist.userId,
      appointmentId,
      dto.type,
      dto.content,
    );
    message.html = undefined;
    return { message };
  }

  @Post('/:appointmentId/healing-check-ins/draft')
  async draftCheckIn(
    @GetUser() artist: UserDocument,
    @Param('appointmentId') appointmentId: string,
    @Body() dto: DraftCheckInDto,
  ) {
    return this.clientMessages.draftCheckIn(artist.userId, appointmentId, dto);
  }

  @Post('/:appointmentId/healing-check-ins')
  async scheduleCheckIn(
    @GetUser() artist: UserDocument,
    @Param('appointmentId') appointmentId: string,
    @Body() dto: ScheduleCheckInDto,
  ) {
    const message = await this.clientMessages.scheduleCheckIn(
      artist.userId,
      appointmentId,
      dto,
    );
    return { message };
  }

  // cancels a scheduled check-in
  @Delete('/:appointmentId/client-messages/:messageId')
  async cancelScheduled(
    @GetUser() artist: UserDocument,
    @Param('appointmentId') appointmentId: string,
    @Param('messageId') messageId: string,
  ) {
    const message = await this.clientMessages.cancelScheduled(
      artist.userId,
      appointmentId,
      messageId,
    );
    return { message };
  }
}

/**
 * The client's no-login page for sending healing photos, from the link in a
 * healing check-in. Authorised by the token alone, for that one check-in.
 */
@Controller('api/healing-photos')
export class HealingPhotosController {
  constructor(private readonly clientMessages: ClientMessagesService) {}

  @Public()
  @Get('/:token')
  async getSession(@Param('token') token: string) {
    return this.clientMessages.getPhotoSession(token);
  }

  @Public()
  @Post('/:token')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_IMAGE_BYTES } }),
  )
  async uploadPhoto(
    @Param('token') token: string,
    @UploadedFile() file?: UploadedImage,
  ) {
    return this.clientMessages.uploadCheckInPhoto(token, file);
  }
}
