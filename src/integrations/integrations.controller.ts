import { OwnerOnly } from 'src/auth/decorator/actor.decorator';
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  ParseArrayPipe,
  Post,
  Put,
  Query,
  RawBodyRequest,
  Req,
  Res,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { GetUser, Public, Roles } from 'src/auth/decorator';
import { ArtistSubscriptionRequired } from 'src/subscription/decorators';
import { UserRole } from 'src/enums';
import {
  SquareConnectQueryDto,
  SquareOAuthCallbackQueryDto,
  SquareServiceMappingDto,
} from './dto';
import { IntegrationsService } from './integrations.service';
import { SquareWebhookService } from './square/square-webhook.service';

// Settings: the owner's connections (webhooks are public and skip this)
@OwnerOnly()
@Controller('api/integrations')
export class IntegrationsController {
  constructor(
    private readonly integrationsService: IntegrationsService,
    private readonly squareWebhookService: SquareWebhookService,
  ) {}

  @Public()
  @Post('/square/webhook')
  @HttpCode(200)
  async handleSquareWebhook(
    @Headers('x-square-hmacsha256-signature') signature: string,
    @Req() request: RawBodyRequest<Request>,
  ) {
    await this.squareWebhookService.handleWebhook(signature, request.rawBody);

    return { received: true };
  }

  @Roles(UserRole.ARTIST)
  @Get('/')
  async listIntegrations(@GetUser('userId') artistId: string) {
    const integrations =
      await this.integrationsService.listIntegrations(artistId);

    return { integrations };
  }

  @Roles(UserRole.ARTIST)
  @ArtistSubscriptionRequired()
  @Get('/square/connect')
  async getSquareConnectUrl(
    @GetUser('userId') artistId: string,
    @Query() query: SquareConnectQueryDto,
  ) {
    return await this.integrationsService.getSquareConnectUrl(
      artistId,
      query.returnTo,
    );
  }

  @Public()
  @Get('/square/callback')
  async handleSquareCallback(
    @Query() query: SquareOAuthCallbackQueryDto,
    @Res() res: Response,
  ) {
    const redirectUrl =
      await this.integrationsService.handleSquareCallback(query);

    return res.redirect(redirectUrl);
  }

  @Roles(UserRole.ARTIST)
  @ArtistSubscriptionRequired()
  @Get('/square/services')
  async getSquareServices(@GetUser('userId') artistId: string) {
    return await this.integrationsService.getSquareServices(artistId);
  }

  @Roles(UserRole.ARTIST)
  @ArtistSubscriptionRequired()
  @Get('/square/mappings')
  async getSquareMappings(@GetUser('userId') artistId: string) {
    const mappings = await this.integrationsService.getSquareMappings(artistId);

    return { mappings };
  }

  /**
   * Replaces the artist's full set of Square service mappings.
   * Body is the array itself; send [] to clear all mappings.
   */
  @Roles(UserRole.ARTIST)
  @ArtistSubscriptionRequired()
  @Put('/square/mappings')
  async saveSquareMappings(
    @GetUser('userId') artistId: string,
    @Body(
      new ParseArrayPipe({
        items: SquareServiceMappingDto,
        whitelist: true,
        forbidUnknownValues: true,
      }),
    )
    mappings: SquareServiceMappingDto[],
  ) {
    const saved = await this.integrationsService.saveSquareMappings(
      artistId,
      mappings,
    );

    return { message: 'Square service mappings saved', mappings: saved };
  }

  @Roles(UserRole.ARTIST)
  @Delete('/square')
  async disconnectSquare(@GetUser('userId') artistId: string) {
    const integration =
      await this.integrationsService.disconnectSquare(artistId);

    return { message: 'Square disconnected', integration };
  }
}
