import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import axios, { AxiosRequestConfig } from 'axios';
import { AppConfigService } from 'src/config/config.service';
import {
  SquareBooking,
  SquareCatalogItem,
  SquareCustomer,
  SquareMerchant,
  SquareSearchCatalogItemsResponse,
  SquareTokenResponse,
} from './square.types';

export const SQUARE_OAUTH_SCOPES = [
  'MERCHANT_PROFILE_READ',
  'ITEMS_READ',
  'APPOINTMENTS_READ',
  'APPOINTMENTS_ALL_READ',
  'CUSTOMERS_READ',
];

const SQUARE_API_VERSION = '2025-01-23';
const CATALOG_PAGE_LIMIT = 100;
const CATALOG_MAX_PAGES = 50;

export class SquareApiError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'SquareApiError';
  }
}

@Injectable()
export class SquareService {
  private readonly logger = new Logger(SquareService.name);

  constructor(private config: AppConfigService) {}

  private getCredentials() {
    const applicationId = this.config.get('SQUARE_APPLICATION_ID');
    const applicationSecret = this.config.get('SQUARE_APPLICATION_SECRET');

    if (!applicationId || !applicationSecret) {
      throw new ServiceUnavailableException(
        'Square integration is not configured',
      );
    }

    return { applicationId, applicationSecret };
  }

  assertConfigured() {
    this.getCredentials();
  }

  private isProduction() {
    return this.config.get('SQUARE_ENVIRONMENT') === 'production';
  }

  private getBaseUrl() {
    return this.isProduction()
      ? 'https://connect.squareup.com'
      : 'https://connect.squareupsandbox.com';
  }

  getRedirectUri() {
    const apiUrl = this.config.get('API_URL').replace(/\/+$/, '');
    return `${apiUrl}/api/integrations/square/callback`;
  }

  /**
   * Must match the notification URL registered on the Square webhook
   * subscription exactly, since it is part of the signed payload.
   */
  getWebhookUrl() {
    const override = this.config.get('SQUARE_WEBHOOK_URL');
    if (override) {
      return override;
    }

    const apiUrl = this.config.get('API_URL').replace(/\/+$/, '');
    return `${apiUrl}/api/integrations/square/webhook`;
  }

  buildAuthorizeUrl(state: string) {
    const { applicationId } = this.getCredentials();

    const params = new URLSearchParams({
      client_id: applicationId,
      scope: SQUARE_OAUTH_SCOPES.join(' '),
      state,
      redirect_uri: this.getRedirectUri(),
    });

    if (this.isProduction()) {
      params.set('session', 'false');
    }

    return `${this.getBaseUrl()}/oauth2/authorize?${params.toString()}`;
  }

  private async request<T>(config: AxiosRequestConfig): Promise<T> {
    try {
      const res = await axios.request<T>({
        baseURL: this.getBaseUrl(),
        timeout: 15_000,
        ...config,
        headers: {
          'Square-Version': SQUARE_API_VERSION,
          'Content-Type': 'application/json',
          ...(config.headers ?? {}),
        },
      });
      return res.data;
    } catch (error: any) {
      const status: number | undefined = error?.response?.status;
      const squareError = error?.response?.data?.errors?.[0];
      const detail: string =
        squareError?.detail ??
        squareError?.code ??
        error?.response?.data?.message ??
        error?.message ??
        'Square request failed';

      this.logger.error(
        `Square request ${config.method ?? 'GET'} ${config.url} failed (${status ?? 'no response'}): ${detail}`,
      );
      throw new SquareApiError(detail, status);
    }
  }

  async exchangeCode(code: string) {
    const { applicationId, applicationSecret } = this.getCredentials();

    return this.request<SquareTokenResponse>({
      method: 'POST',
      url: '/oauth2/token',
      data: {
        client_id: applicationId,
        client_secret: applicationSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: this.getRedirectUri(),
      },
    });
  }

  async refreshAccessToken(refreshToken: string) {
    const { applicationId, applicationSecret } = this.getCredentials();

    return this.request<SquareTokenResponse>({
      method: 'POST',
      url: '/oauth2/token',
      data: {
        client_id: applicationId,
        client_secret: applicationSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      },
    });
  }

  async revokeAccessToken(accessToken: string) {
    const { applicationId, applicationSecret } = this.getCredentials();

    await this.request<{ success: boolean }>({
      method: 'POST',
      url: '/oauth2/revoke',
      headers: { Authorization: `Client ${applicationSecret}` },
      data: {
        client_id: applicationId,
        access_token: accessToken,
      },
    });
  }

  async getMerchant(accessToken: string, merchantId: string) {
    const res = await this.request<{ merchant: SquareMerchant }>({
      method: 'GET',
      url: `/v2/merchants/${encodeURIComponent(merchantId)}`,
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    return res.merchant;
  }

  async listAppointmentServices(accessToken: string) {
    const items: SquareCatalogItem[] = [];
    let cursor: string | undefined;

    for (let page = 0; page < CATALOG_MAX_PAGES; page++) {
      const res = await this.request<SquareSearchCatalogItemsResponse>({
        method: 'POST',
        url: '/v2/catalog/search-catalog-items',
        headers: { Authorization: `Bearer ${accessToken}` },
        data: {
          product_types: ['APPOINTMENTS_SERVICE'],
          limit: CATALOG_PAGE_LIMIT,
          ...(cursor ? { cursor } : {}),
        },
      });

      items.push(...(res.items ?? []));
      cursor = res.cursor;

      if (!cursor) {
        break;
      }
    }

    return items;
  }

  async retrieveBooking(accessToken: string, bookingId: string) {
    const res = await this.request<{ booking: SquareBooking }>({
      method: 'GET',
      url: `/v2/bookings/${encodeURIComponent(bookingId)}`,
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    return res.booking;
  }

  async retrieveCustomer(accessToken: string, customerId: string) {
    const res = await this.request<{ customer: SquareCustomer }>({
      method: 'GET',
      url: `/v2/customers/${encodeURIComponent(customerId)}`,
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    return res.customer;
  }
}
