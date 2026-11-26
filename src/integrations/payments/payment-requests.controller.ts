import { Actor, GetActor, actorRef } from 'src/auth/decorator/actor.decorator';
import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { GetUser, Roles } from 'src/auth/decorator';
import { ArtistSubscriptionRequired } from 'src/subscription/decorators';
import { UserRole } from 'src/enums';
import { CreatePaymentRequestDto, ListPaymentRequestsQueryDto } from './dto';
import { PaymentRequestsService } from './payment-requests.service';

/** Square payment links an artist sends to a client for an appointment. */
@Roles(UserRole.ARTIST)
@Controller('api/payment-requests')
export class PaymentRequestsController {
  constructor(private readonly payments: PaymentRequestsService) {}

  /** Whether payments are set up: connected, permissions granted, currency. */
  @Get('/square-status')
  squareStatus(@GetUser('userId') artistId: string) {
    return this.payments.squareStatus(artistId);
  }

  @Get('/')
  async list(
    @GetUser('userId') artistId: string,
    @Query() query: ListPaymentRequestsQueryDto,
  ) {
    const requests = await this.payments.listForAppointment(
      artistId,
      query.appointmentId,
    );
    return { requests };
  }

  /**
   * Creates the Square link and (unless sendEmail is false) emails it to the
   * client. Needs a subscription; without one an artist can still list, check
   * and cancel what they already sent.
   */
  @ArtistSubscriptionRequired()
  @Post('/')
  create(
    @GetUser('userId') artistId: string,
    @Body() dto: CreatePaymentRequestDto,
    @GetActor() actor?: Actor,
  ) {
    return this.payments.create(artistId, dto, actorRef(actor));
  }

  @ArtistSubscriptionRequired()
  @Post('/:id/send')
  resend(@GetUser('userId') artistId: string, @Param('id') id: string) {
    return this.payments.resend(artistId, id);
  }

  /** Checks Square for a payment (if a webhook was missed). */
  @Post('/:id/refresh')
  refresh(@GetUser('userId') artistId: string, @Param('id') id: string) {
    return this.payments.refresh(artistId, id);
  }

  /** Turns the link off so it can no longer be paid. */
  @Post('/:id/cancel')
  cancel(@GetUser('userId') artistId: string, @Param('id') id: string) {
    return this.payments.cancel(artistId, id);
  }
}
