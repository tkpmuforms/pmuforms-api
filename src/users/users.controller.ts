import { Actor, GetActor, OwnerOnly } from 'src/auth/decorator/actor.decorator';
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { UsersService } from './users.service';
import { AccountDeletionService } from './account-deletion.service';
import { GetUser, Roles } from 'src/auth/decorator';
import { UserRole } from 'src/enums';
import { CustomerDocument, UserDocument } from 'src/database/schema';
import {
  UpdateSignatureUrlDto,
  UpdateBusinessNameDto,
  UpdateFcmTokenDto,
  SearchMyArtistsQueryParamsDto,
  TestPushNotificationDto,
  UpdateProfileDto,
  UpdateBusinessInfoDto,
  UpdateHeardFromDto,
} from './dto';

@Controller('api/artists')
export class UsersController {
  constructor(
    private usersService: UsersService,
    private accountDeletion: AccountDeletionService,
  ) {}

  @Roles(UserRole.ARTIST)
  @OwnerOnly()
  @Patch('/update-business-name')
  async updateBusinessName(
    @GetUser() artist: UserDocument,
    @Body() dto: UpdateBusinessNameDto,
  ) {
    const artistDoc = await this.usersService.updateBusinessName(
      artist.userId,
      dto.businessName,
    );

    return { artist: artistDoc };
  }
  @Roles(UserRole.ARTIST)
  @OwnerOnly()
  @Patch('/update-business-info')
  async updateBusinessInfo(
    @GetUser() artist: UserDocument,
    @Body() dto: UpdateBusinessInfoDto,
  ) {
    const artistDoc = await this.usersService.updateBusinessInfo(
      artist.userId,
      dto,
    );

    return { artist: artistDoc };
  }

  // "How did you hear about PMU Forms?", asked once during onboarding
  @Roles(UserRole.ARTIST)
  @OwnerOnly()
  @Patch('/heard-from')
  async updateHeardFrom(
    @GetUser() artist: UserDocument,
    @Body() dto: UpdateHeardFromDto,
  ) {
    await this.usersService.updateHeardFrom(
      artist.userId,
      dto.heardFrom,
      dto.heardFromOther,
    );
    return { message: 'saved' };
  }

  @Roles(UserRole.ARTIST)
  @Patch('/update-fcm-token')
  async updateFcmtoken(
    @GetUser() artist: UserDocument,
    @Body() dto: UpdateFcmTokenDto,
    @GetActor() actor?: Actor,
  ) {
    // push notifications go to the owner's phones; a team member's phone
    // isn't added, and stops getting the pushes of whoever used it before
    if (actor?.role === 'member') {
      await this.usersService.forgetFcmToken(dto.fcmToken);
      return { artist };
    }
    const artistDoc = await this.usersService.updateFcmToken(
      artist.userId,
      dto.fcmToken,
    );

    return { artist: artistDoc };
  }

  /** On log out: this phone stops getting the account's pushes. */
  @Roles(UserRole.ARTIST)
  @Patch('/remove-fcm-token')
  async removeFcmToken(@Body() dto: UpdateFcmTokenDto) {
    await this.usersService.forgetFcmToken(dto.fcmToken);
    return { message: 'ok' };
  }

  @Get('/search')
  async searchArtistByName(@Query() query: SearchMyArtistsQueryParamsDto) {
    const { metadata, artists } =
      await this.usersService.searchArtistByName(query);

    return { metadata, artists };
  }

  /* FOR DEVELOPMENT PURPOSES ONLY */
  @Roles(UserRole.ARTIST)
  @Post('/test-push-notification')
  async testPushNotification(
    @GetUser() artist: UserDocument,
    @Body() dto: TestPushNotificationDto,
  ) {
    const res = await this.usersService.testPushNotification(artist, dto);
    return res;
  }

  @Roles(UserRole.ARTIST)
  @Get('/my-metrics')
  async getArtistMetrics(
    @GetUser() artist: UserDocument,
    @Query() q: { days: string },
  ) {
    const options = !isNaN(Number(q.days)) ? { days: Number(q.days) } : {};

    const metrics = await this.usersService.getArtistMetrics(
      artist.userId,
      options,
    );
    return { metrics };
  }

  @Roles(UserRole.ARTIST)
  @Get('/my-profile')
  async getArtistProfile(@GetUser('userId') artistId: string) {
    const profile = await this.usersService.getArtistProfile(artistId);
    return { profile };
  }

  @Get('/:artistId')
  async getAnArtist(@Param('artistId') artistId: string) {
    const artist = await this.usersService.getAnArtistById(artistId);

    return { artist };
  }

  @Get(':artistId/url')
  async getArtistUrls(@Param('artistId') artistId: string) {
    const urls = await this.usersService.getArtistShortUrl(artistId);

    return { urls };
  }

  @Roles(UserRole.ARTIST)
  @OwnerOnly()
  @Patch('/update-signature')
  async updateArtistSignature(
    @GetUser() artist: UserDocument,
    @Body() dto: UpdateSignatureUrlDto,
  ) {
    const artistDoc = await this.usersService.updateArtistSignatureUrl(
      artist.userId,
      dto.signature_url,
    );

    return { artist: artistDoc };
  }

  @Roles(UserRole.ARTIST)
  @OwnerOnly()
  @Patch('/my-profile/update')
  async updateProfile(
    @GetUser('userId') artistId: string,
    @Body() dto: UpdateProfileDto,
  ) {
    const profile = await this.usersService.updateProfile(artistId, dto);
    return { profile };
  }

  /** the signed-in owner's own account; nobody can delete someone else's */
  @Roles(UserRole.ARTIST)
  @OwnerOnly()
  @Delete('/delete-me')
  async deleteMyAccount(@GetUser('userId') artistId: string) {
    await this.accountDeletion.deleteAccount(artistId);

    return { message: 'Your account has been deleted' };
  }
}
