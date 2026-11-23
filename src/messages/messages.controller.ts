import { Body, Controller, Headers, Ip, Post, UseGuards } from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { CreateNewMessageDto } from './dto';
import { MessagesService } from './messages.service';
import { Public } from 'src/auth/decorator';
import { CONTACT_FORM_THROTTLE } from 'src/config/throttle';

@Controller('api/messages')
export class MessagesController {
  constructor(private readonly messageService: MessagesService) {}

  /**
   * Contact form. Used signed out (customer app) and signed in (artist apps).
   * Rate limited per client IP; see TRUST_PROXY for running behind nginx.
   */
  @Public()
  @Post('/')
  @UseGuards(ThrottlerGuard)
  @Throttle(CONTACT_FORM_THROTTLE)
  async createNewMessage(
    @Body() dto: CreateNewMessageDto,
    @Ip() ip: string,
    @Headers('authorization') authorization?: string,
  ) {
    const message = await this.messageService.createNewMessage(dto, {
      ip,
      authorization,
    });

    return { message };
  }
}
