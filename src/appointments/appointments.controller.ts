import { Actor, GetActor, actorRef } from 'src/auth/decorator/actor.decorator';
import {
  Controller,
  Delete,
  Body,
  Post,
  Param,
  Get,
  Query,
  Patch,
  Put,
} from '@nestjs/common';
import { AppointmentsService } from './appointments.service';
import {
  BookAnApppointmentAsArtistDto,
  BookAnApppointmentAsCustomerDto,
  EditAppointmentDto,
  ArtistAppointmentsQueryDto,
  PaginationParamsDto,
  SignAppointmentDto,
  RecordIdCheckDto,
} from './dto';
import { GetCurrentUserRole, GetUser, Roles } from 'src/auth/decorator';
import { UserRole } from 'src/enums';
import { CustomerDocument, UserDocument } from 'src/database/schema';
import { GetCustomerAuthContext } from 'src/auth/decorator/artist-context.decorator';
import { SubscriptionBlock } from 'src/subscription/decorators';

@SubscriptionBlock()
@Controller('api/appointments')
export class AppointmentsController {
  constructor(private readonly appointmentsService: AppointmentsService) {}

  @Roles(UserRole.CUSTOMER)
  @Get('/customer')
  async getAllCustomerAppointmentsInAuthContext(
    @GetUser() customer: CustomerDocument,
    @GetCustomerAuthContext() artistId: string,
    @Query() options: PaginationParamsDto,
  ) {
    const { metadata, appointments } =
      await this.appointmentsService.getAllCustomerAppointmentsInAuthContext(
        customer.id,
        artistId,
        options,
      );

    return { metadata, appointments };
  }

  @Roles(UserRole.ARTIST, UserRole.CUSTOMER)
  @Get('/artist')
  async getAllArtistAppointments(
    @GetUser() user: UserDocument | CustomerDocument,
    @GetCurrentUserRole() userRole: UserRole,
    @Query() options: ArtistAppointmentsQueryDto,
  ) {
    // userId- pk in artist collection
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-expect-error
    const userId = UserRole.ARTIST === userRole ? user.userId : user.id;
    const { metadata, appointments } =
      await this.appointmentsService.getAllArtistAppointments(userId, options);

    return { metadata, appointments };
  }

  @Roles(UserRole.CUSTOMER)
  @Post('customer/book-appointment')
  async bookAppointmentAsCustomer(
    @Body() dto: BookAnApppointmentAsCustomerDto,
    @GetUser() customer: CustomerDocument,
  ) {
    const appointment = await this.appointmentsService.bookAppointment(
      dto.appointmentDate,
      dto.artistId,
      customer.id,
      dto.services,
      { timeZone: dto.timeZone, limitSource: 'online' },
    );

    return { appointment };
  }

  @Roles(UserRole.ARTIST)
  @Post('artist/book-appointment')
  async bookAppointmentAsArtist(
    @Body() dto: BookAnApppointmentAsArtistDto,
    @GetUser() artist: UserDocument,
    @Query('notify_customer') notifyCustomerQ: string,
    @GetActor() actor?: Actor,
  ) {
    const appointment = await this.appointmentsService.bookAppointment(
      dto.appointmentDate,
      artist.userId,
      dto.customerId,
      dto.services,
      {
        notifyCustomer: notifyCustomerQ === '1',
        timeZone: dto.timeZone,
        createdBy: actorRef(actor),
      },
    );

    return { appointment };
  }

  @Roles(UserRole.ARTIST)
  @Get('/artist/one-customer/:customerId')
  async getCustomersAppointments(
    @GetUser() artist: UserDocument,
    @Param('customerId') customerId: string,
    @Query() options: PaginationParamsDto,
  ) {
    const { metadata, appointments } =
      await this.appointmentsService.getCustomersAppointments(
        artist.userId,
        customerId,
        options,
      );

    return { metadata, appointments };
  }

  @Get('/:appointmentId')
  async getAppointment(
    @GetUser() user: CustomerDocument | UserDocument,
    @GetCurrentUserRole() userRole: UserRole,
    @Param('appointmentId') appointmentId: string,
  ) {
    // userId- pk in artist collection
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-expect-error
    const userId: string = UserRole.ARTIST === userRole ? user.userId : user.id;
    const appointment = await this.appointmentsService.getAppointment(
      userId,
      appointmentId,
    );

    return { appointment };
  }

  @Delete('/:appointmentId')
  async deleteAppointment(
    @GetUser() user: CustomerDocument | UserDocument,
    @GetCurrentUserRole() userRole: UserRole,
    @Param('appointmentId') appointmentId: string,
  ) {
    // userId- pk in artist collection
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-expect-error
    const userId: string = UserRole.ARTIST === userRole ? user.userId : user.id;
    const appointment = await this.appointmentsService.deleteAppointment(
      userId,
      appointmentId,
    );

    return { message: 'appointment deleted', appointment };
  }

  @Roles(UserRole.ARTIST)
  @Post('/:appointmentId/sign')
  async signAppointment(
    @GetUser() artist: UserDocument,
    @Param('appointmentId') appointmentId: string,
    @Body() dto: SignAppointmentDto,
    @GetActor() actor?: Actor,
  ) {
    const appointment = await this.appointmentsService.signAppointment(
      artist.userId,
      appointmentId,
      dto.signatureUrl,
      actorRef(actor),
    );

    return { appointment };
  }

  // that the artist checked the client's ID in person (type and 18+ only)
  @Roles(UserRole.ARTIST)
  @Put('/:appointmentId/id-check')
  async recordIdCheck(
    @GetUser() artist: UserDocument,
    @Param('appointmentId') appointmentId: string,
    @Body() dto: RecordIdCheckDto,
    @GetActor() actor?: Actor,
  ) {
    const appointment = await this.appointmentsService.recordIdCheck(
      artist.userId,
      appointmentId,
      dto,
      actorRef(actor),
    );
    return { appointment };
  }

  @Roles(UserRole.ARTIST)
  @Delete('/:appointmentId/id-check')
  async clearIdCheck(
    @GetUser() artist: UserDocument,
    @Param('appointmentId') appointmentId: string,
  ) {
    const appointment = await this.appointmentsService.clearIdCheck(
      artist.userId,
      appointmentId,
    );
    return { appointment };
  }

  @Patch('/:appointmentId')
  async editAppointment(
    @GetUser() user: CustomerDocument | UserDocument,
    @GetCurrentUserRole() userRole: UserRole,
    @Param('appointmentId') appointmentId: string,
    @Body() dto: EditAppointmentDto,
  ) {
    // userId- pk in artist collection
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-expect-error
    const userId: string = UserRole.ARTIST === userRole ? user.userId : user.id;

    const appointment = await this.appointmentsService.editAppointment(
      userId,
      appointmentId,
      dto,
    );

    return { appointment };
  }
}
