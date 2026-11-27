import { TeamService } from 'src/team/team.service';
import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import {
  CreateCustomerDto,
  CreateArtistDto,
  SwitchCustomerAuthContextDto,
  ChangePasswordDto,
} from './dto';
import { AuthService } from './auth.service';
import { Actor, GetActor, GetUser, Public, Roles } from './decorator';
import { CustomerDocument, UserDocument } from 'src/database/schema';
import { UserRole } from 'src/enums';

@Controller('api/auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly team: TeamService,
  ) {}

  @Get('/me')
  async getMe(
    @GetUser() user: UserDocument | CustomerDocument,
    @GetActor() actor?: Actor,
  ) {
    // who is signed in: the owner, or a team member in the owner's account
    const me = actor
      ? await this.team.describe(actor, user as UserDocument)
      : null;
    return { user, me };
  }

  @Public()
  @Post('/customer/create')
  async createCustomer(@Body() customerDto: CreateCustomerDto) {
    const customer = await this.authService.createCustomer(
      customerDto.accessToken,
      customerDto.artistId,
    );
    return customer;
  }

  @Public()
  // @UseGuards(AuthApiGuard)
  @Post('/artist/create')
  async createUser(@Body() userDto: CreateArtistDto) {
    const user = await this.authService.createUser(userDto.accessToken, {
      attribution: userDto.attribution,
      platform: userDto.platform,
      joinTeam: userDto.joinTeam,
    });
    return user;
  }

  @Public()
  // @UseGuards(AuthApiGuard)
  @Get('/send-email-verification/:uid')
  async sendEmailVerification(@Param('uid') uid: string) {
    const user = await this.authService.sendEmailVerification(uid);
    return user;
  }

  @Roles(UserRole.CUSTOMER)
  @Post('/customer/switch-context')
  async switchCustomerAuthContext(
    @GetUser() customer: CustomerDocument,
    @Body() dto: SwitchCustomerAuthContextDto,
  ) {
    return await this.authService.switchCustomerAuthContext(
      customer.id,
      dto.artistId,
    );
  }

  @Roles(UserRole.ARTIST)
  @Post('/artist/change-password')
  async changePassword(
    @GetActor() actor: Actor,
    @Body() dto: ChangePasswordDto,
  ) {
    // their own login, which for a team member isn't the owner's
    return await this.authService.changePassword(actor.uid, dto);
  }
}
