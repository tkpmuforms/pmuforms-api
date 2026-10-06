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
} from './dto';

@Controller('api/artists')
export class UsersController {
  constructor(private usersService: UsersService) {}

  @Roles(UserRole.ARTIST)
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

  @Roles(UserRole.ARTIST)
  @Patch('/update-fcm-token')
  async updateFcmtoken(
    @GetUser() artist: UserDocument,
    @Body() dto: UpdateFcmTokenDto,
  ) {
    const artistDoc = await this.usersService.updateFcmToken(
      artist.userId,
      dto.fcmToken,
    );

    return { artist: artistDoc };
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
  @Patch('/my-profile/update')
  async updateProfile(
    @GetUser('userId') artistId: string,
    @Body() dto: UpdateProfileDto,
  ) {
    const profile = await this.usersService.updateProfile(artistId, dto);
    return { profile };
  }
  
  @Roles(UserRole.ARTIST)
  @Delete('/:artistId')

  async deleteArtist(
    @Param('artistId') artistId: string,
  ) {
    await this.usersService.deleteArtist(artistId);

    return { message: 'success' };
  }
}
