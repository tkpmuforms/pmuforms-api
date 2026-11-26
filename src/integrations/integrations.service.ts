import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { OnEvent } from '@nestjs/event-emitter';
import {
  ACCOUNT_DELETING_EVENT,
  AccountDeletingPayload,
} from 'src/users/account-events';
import { JwtService } from '@nestjs/jwt';
import { Model } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { AppConfigService } from 'src/config/config.service';
import {
  IntegrationDocument,
  ServiceMapping,
  UserDocument,
} from 'src/database/schema';
import { IntegrationProvider, IntegrationStatus } from 'src/enums';
import {
  SQUARE_RETURN_TARGETS,
  SquareOAuthCallbackQueryDto,
  SquareReturnTarget,
  SquareServiceMappingDto,
} from './dto';
import { flattenSquareServices } from './square/square.mapper';
import {
  SQUARE_OAUTH_SCOPES,
  SQUARE_PAYMENT_SCOPES,
  SquareApiError,
  SquareService,
} from './square/square.service';
import { SquareTokenResponse } from './square/square.types';
import { TokenCipher } from './token-cipher';

const SQUARE_STATE_PURPOSE = 'square-oauth';
const SQUARE_STATE_TTL = '10m';
const TOKEN_REFRESH_WINDOW_MS = 24 * 60 * 60 * 1000;
const AVAILABLE_PROVIDERS = [IntegrationProvider.SQUARE];
// the artist mobile app's URL scheme (registered in its Info.plist and
// AndroidManifest); fixed here, not configurable per request
export const MOBILE_APP_SCHEME = 'pmuforms';

@Injectable()
export class IntegrationsService {
  private readonly logger = new Logger(IntegrationsService.name);

  constructor(
    @InjectModel('integrations')
    private integrationModel: Model<IntegrationDocument>,
    @InjectModel('users')
    private userModel: Model<UserDocument>,
    private jwtService: JwtService,
    private config: AppConfigService,
    private squareService: SquareService,
  ) {}

  private getCipher() {
    const key = this.config.get('INTEGRATIONS_ENCRYPTION_KEY');

    if (!key) {
      throw new ServiceUnavailableException('Integrations are not configured');
    }

    return new TokenCipher(key);
  }

  private toPublicIntegration(
    provider: IntegrationProvider,
    integration?: IntegrationDocument | null,
  ) {
    return {
      provider,
      available: AVAILABLE_PROVIDERS.includes(provider),
      status: integration?.status ?? IntegrationStatus.DISCONNECTED,
      externalAccountId: integration?.externalAccountId ?? null,
      externalAccountName: integration?.externalAccountName ?? null,
      connectedAt: integration?.connectedAt ?? null,
      lastError: integration?.lastError ?? null,
      // false for connections made before payments existed: reconnect to grant them
      paymentsEnabled: SQUARE_PAYMENT_SCOPES.every((scope) =>
        (integration?.scopes ?? []).includes(scope),
      ),
    };
  }

  private getArtistAppUrl() {
    const url = this.config.get('ARTIST_APP_URL');

    if (!url) {
      throw new ServiceUnavailableException('Integrations are not configured');
    }

    return url.replace(/\/+$/, '');
  }

  // the artist dashboard uses path-based routing, so no /#/ here
  private artistAppUrl(path: string, params: Record<string, string>) {
    const query = new URLSearchParams(params).toString();
    return `${this.getArtistAppUrl()}${path}?${query}`;
  }

  // pmuforms://integrations/square?status=...; only a status and a reason
  // code ever go in it, never tokens
  private mobileAppUrl(params: Record<string, string>) {
    const query = new URLSearchParams(params).toString();
    return `${MOBILE_APP_SCHEME}://integrations/square?${query}`;
  }

  private squareSuccessRedirect(target: SquareReturnTarget = 'web') {
    if (target === 'mobile') {
      return this.mobileAppUrl({ status: 'connected' });
    }
    return this.artistAppUrl('/integrations/square/mapping', {
      status: 'connected',
    });
  }

  private squareErrorRedirect(
    reason: string,
    target: SquareReturnTarget = 'web',
  ) {
    if (target === 'mobile') {
      return this.mobileAppUrl({
        status: 'error',
        // Square's error codes are short snake_case; keep anything else out
        reason: /^[a-z0-9_]{1,64}$/i.test(reason) ? reason : 'unknown',
      });
    }
    return this.artistAppUrl('/integrations', {
      provider: IntegrationProvider.SQUARE,
      status: 'error',
      reason,
    });
  }

  async listIntegrations(artistId: string) {
    const integrations = await this.integrationModel.find({ artistId });

    return Object.values(IntegrationProvider).map((provider) =>
      this.toPublicIntegration(
        provider,
        integrations.find((integration) => integration.provider === provider),
      ),
    );
  }

  async getSquareConnectUrl(artistId: string, returnTo?: SquareReturnTarget) {
    // the controller validates this too; services can be called directly
    if (
      returnTo !== undefined &&
      !SQUARE_RETURN_TARGETS.includes(returnTo as SquareReturnTarget)
    ) {
      throw new BadRequestException('returnTo must be "web" or "mobile"');
    }
    this.squareService.assertConfigured();
    this.getCipher();
    // fail before sending the artist to Square if we can't send them back
    // (a bad state always falls back to the web app, even from mobile)
    this.getArtistAppUrl();

    const state = await this.jwtService.signAsync(
      {
        sub: artistId,
        purpose: SQUARE_STATE_PURPOSE,
        nonce: randomUUID(),
        // inside the signed state, so it can't be changed on the way back
        ...(returnTo === 'mobile' ? { returnTo: 'mobile' } : {}),
      },
      {
        secret: this.config.get('JWT_SECRET'),
        expiresIn: SQUARE_STATE_TTL,
      },
    );

    return { url: this.squareService.buildAuthorizeUrl(state) };
  }

  /**
   * Handles the redirect back from Square and returns the client URL
   * the browser should be sent to next.
   */
  async handleSquareCallback(query: SquareOAuthCallbackQueryDto) {
    let artistId: string;
    let target: SquareReturnTarget = 'web';

    try {
      const payload = await this.jwtService.verifyAsync(query.state ?? '', {
        secret: this.config.get('JWT_SECRET'),
      });

      if (payload?.purpose !== SQUARE_STATE_PURPOSE || !payload?.sub) {
        throw new Error('invalid state');
      }

      artistId = payload.sub;
      // only from the verified state; anything else means the web app
      if (payload.returnTo === 'mobile') target = 'mobile';
    } catch {
      return this.squareErrorRedirect('invalid_state');
    }

    if (query.error || !query.code) {
      return this.squareErrorRedirect(query.error ?? 'missing_code', target);
    }

    try {
      const token = await this.squareService.exchangeCode(query.code);

      let externalAccountName: string | undefined;
      try {
        const merchant = await this.squareService.getMerchant(
          token.access_token,
          token.merchant_id,
        );
        externalAccountName = merchant?.business_name;
      } catch (error: any) {
        this.logger.warn(
          `Unable to fetch Square merchant ${token.merchant_id}: ${error?.message}`,
        );
      }

      await this.saveSquareConnection(artistId, token, externalAccountName);

      return this.squareSuccessRedirect(target);
    } catch (error: any) {
      console.log(error);
      this.logger.error(
        `Square connection failed for artist ${artistId}: ${error?.message}`,
      );
      return this.squareErrorRedirect('connection_failed', target);
    }
  }

  private async saveSquareConnection(
    artistId: string,
    token: SquareTokenResponse,
    externalAccountName?: string,
  ) {
    const cipher = this.getCipher();

    // mappings point at catalog ids of one Square account, so they are
    // meaningless if the artist reconnects with a different account
    const existing = await this.integrationModel
      .findOne({ artistId, provider: IntegrationProvider.SQUARE })
      .select('externalAccountId');
    const accountChanged =
      !!existing?.externalAccountId &&
      existing.externalAccountId !== token.merchant_id;

    return this.integrationModel.findOneAndUpdate(
      { artistId, provider: IntegrationProvider.SQUARE },
      {
        $set: {
          ...(accountChanged ? { serviceMappings: [] } : {}),
          status: IntegrationStatus.CONNECTED,
          externalAccountId: token.merchant_id,
          externalAccountName: externalAccountName ?? null,
          accessToken: cipher.encrypt(token.access_token),
          refreshToken: token.refresh_token
            ? cipher.encrypt(token.refresh_token)
            : null,
          accessTokenExpiresAt: token.expires_at
            ? new Date(token.expires_at)
            : null,
          scopes: SQUARE_OAUTH_SCOPES,
          connectedAt: new Date(),
          disconnectedAt: null,
          lastError: null,
        },
        $setOnInsert: { id: randomUUID() },
      },
      { upsert: true, new: true },
    );
  }

  /** an account being deleted gives back its Square access first */
  @OnEvent(ACCOUNT_DELETING_EVENT)
  async releaseForDeletedAccount({ artistId }: AccountDeletingPayload) {
    try {
      await this.disconnectSquare(artistId);
    } catch {
      // not connected, or Square unreachable: the record is deleted anyway
    }
  }

  async disconnectSquare(artistId: string) {
    const integration = await this.integrationModel
      .findOne({ artistId, provider: IntegrationProvider.SQUARE })
      .select('+accessToken +refreshToken');

    if (!integration || integration.status === IntegrationStatus.DISCONNECTED) {
      throw new NotFoundException('Square is not connected');
    }

    if (integration.accessToken) {
      try {
        await this.squareService.revokeAccessToken(
          this.getCipher().decrypt(integration.accessToken),
        );
      } catch (error: any) {
        // the local connection is still removed so the artist is never stuck
        this.logger.warn(
          `Unable to revoke Square token for artist ${artistId}: ${error?.message}`,
        );
      }
    }

    integration.set({
      status: IntegrationStatus.DISCONNECTED,
      accessToken: undefined,
      refreshToken: undefined,
      accessTokenExpiresAt: undefined,
      disconnectedAt: new Date(),
      lastError: undefined,
    });
    await integration.save();

    return this.toPublicIntegration(IntegrationProvider.SQUARE, integration);
  }

  async getSquareServices(artistId: string) {
    const integration = await this.integrationModel
      .findOne({ artistId, provider: IntegrationProvider.SQUARE })
      .select('+accessToken +refreshToken');

    if (
      !integration ||
      integration.status !== IntegrationStatus.CONNECTED ||
      !integration.accessToken
    ) {
      throw new BadRequestException(
        'Square is not connected. Connect Square to continue.',
      );
    }

    const accessToken = await this.getValidSquareAccessToken(integration);

    try {
      const items =
        await this.squareService.listAppointmentServices(accessToken);

      return {
        integration: this.toPublicIntegration(
          IntegrationProvider.SQUARE,
          integration,
        ),
        services: flattenSquareServices(items),
      };
    } catch (error) {
      await this.handleSquareError(integration, error, [401]);
    }
  }

  private toPublicMapping(mapping: ServiceMapping) {
    return {
      pmuServiceId: mapping.pmuServiceId,
      squareServiceId: mapping.externalServiceId,
      squareVariationId: mapping.externalVariationId,
      enabled: mapping.enabled,
    };
  }

  async getSquareMappings(artistId: string) {
    const integration = await this.integrationModel.findOne({
      artistId,
      provider: IntegrationProvider.SQUARE,
    });

    return (integration?.serviceMappings ?? []).map((mapping) =>
      this.toPublicMapping(mapping),
    );
  }

  async saveSquareMappings(
    artistId: string,
    mappings: SquareServiceMappingDto[],
  ) {
    const seenVariations = new Set<string>();
    for (const mapping of mappings) {
      if (seenVariations.has(mapping.squareVariationId)) {
        throw new BadRequestException(
          `Square service variation ${mapping.squareVariationId} is mapped more than once`,
        );
      }
      seenVariations.add(mapping.squareVariationId);
    }

    const artist = await this.userModel.findOne({ userId: artistId });
    if (!artist) {
      throw new NotFoundException(`artist with id ${artistId} not found`);
    }

    const artistServiceIds = new Set(
      (artist.services ?? []).map((service) => service.id),
    );
    const unknownPmuServices = [
      ...new Set(
        mappings
          .map((mapping) => mapping.pmuServiceId)
          .filter((id) => !artistServiceIds.has(id)),
      ),
    ];
    if (unknownPmuServices.length) {
      throw new BadRequestException(
        `artist does not offer these services- ${unknownPmuServices.join(', ')}`,
      );
    }

    const integration = await this.integrationModel
      .findOne({ artistId, provider: IntegrationProvider.SQUARE })
      .select('+accessToken +refreshToken');

    if (
      !integration ||
      integration.status !== IntegrationStatus.CONNECTED ||
      !integration.accessToken
    ) {
      throw new BadRequestException(
        'Square is not connected. Connect Square to continue.',
      );
    }

    // only check against Square when there is something to check
    if (mappings.length) {
      const accessToken = await this.getValidSquareAccessToken(integration);

      let squareServices: ReturnType<typeof flattenSquareServices>;
      try {
        squareServices = flattenSquareServices(
          await this.squareService.listAppointmentServices(accessToken),
        );
      } catch (error) {
        await this.handleSquareError(integration, error, [401]);
      }

      const variationToService = new Map(
        squareServices.map((service) => [
          service.externalVariationId,
          service.externalServiceId,
        ]),
      );
      const invalid = mappings.filter(
        (mapping) =>
          variationToService.get(mapping.squareVariationId) !==
          mapping.squareServiceId,
      );
      if (invalid.length) {
        throw new BadRequestException(
          `These Square services were not found in the connected Square account- ${invalid
            .map((m) => `${m.squareServiceId}/${m.squareVariationId}`)
            .join(', ')}`,
        );
      }
    }

    integration.serviceMappings = mappings.map((mapping) => ({
      pmuServiceId: mapping.pmuServiceId,
      externalServiceId: mapping.squareServiceId,
      externalVariationId: mapping.squareVariationId,
      enabled: mapping.enabled,
    }));
    await integration.save();

    return integration.serviceMappings.map((mapping) =>
      this.toPublicMapping(mapping),
    );
  }

  // refreshes the token when close to expiry; marks the integration errored if Square rejects it
  async getValidSquareAccessToken(integration: IntegrationDocument) {
    const cipher = this.getCipher();
    const expiresAt = integration.accessTokenExpiresAt?.getTime();

    const needsRefresh =
      !!expiresAt &&
      expiresAt - Date.now() < TOKEN_REFRESH_WINDOW_MS &&
      !!integration.refreshToken;

    if (!needsRefresh) {
      return cipher.decrypt(integration.accessToken);
    }

    try {
      const token = await this.squareService.refreshAccessToken(
        cipher.decrypt(integration.refreshToken),
      );

      integration.accessToken = cipher.encrypt(token.access_token);
      if (token.refresh_token) {
        integration.refreshToken = cipher.encrypt(token.refresh_token);
      }
      integration.accessTokenExpiresAt = token.expires_at
        ? new Date(token.expires_at)
        : undefined;
      await integration.save();

      return token.access_token;
    } catch (error) {
      await this.handleSquareError(integration, error, [400, 401]);
    }
  }

  /**
   * Marks the connection as broken when Square rejects our credentials,
   * so the client can show the reconnect state.
   */
  async handleSquareError(
    integration: IntegrationDocument,
    error: unknown,
    authFailureStatuses: number[],
  ): Promise<never> {
    if (
      error instanceof SquareApiError &&
      authFailureStatuses.includes(error.status)
    ) {
      integration.status = IntegrationStatus.ERROR;
      integration.lastError = error.message;
      await integration.save();

      throw new BadRequestException(
        'Square connection is no longer valid. Reconnect Square to continue.',
      );
    }

    if (error instanceof SquareApiError) {
      throw new BadGatewayException('Unable to reach Square, try again');
    }

    throw error;
  }
}
