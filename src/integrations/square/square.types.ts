export type SquareTokenResponse = {
  access_token: string;
  token_type: string;
  expires_at: string;
  merchant_id: string;
  refresh_token?: string;
  short_lived?: boolean;
};

export type SquareMerchant = {
  id: string;
  business_name?: string;
  country?: string;
  currency?: string;
  status?: string;
};

export type SquareMoney = {
  amount?: number;
  currency?: string;
};

export type SquareCatalogItemVariation = {
  id: string;
  is_deleted?: boolean;
  item_variation_data?: {
    name?: string;
    price_money?: SquareMoney;
    // milliseconds
    service_duration?: number;
    available_for_booking?: boolean;
  };
};

export type SquareCatalogItem = {
  id: string;
  type?: string;
  is_deleted?: boolean;
  item_data?: {
    name?: string;
    description?: string;
    description_plaintext?: string;
    product_type?: string;
    variations?: SquareCatalogItemVariation[];
  };
};

export type SquareSearchCatalogItemsResponse = {
  items?: SquareCatalogItem[];
  cursor?: string;
};

/**
 * One bookable row on the mapping screen. Square bookings reference the
 * variation id, so each variation is its own row.
 */
export type ExternalService = {
  // stable unique key for the row; same as externalVariationId
  id: string;
  externalServiceId: string;
  externalVariationId: string;
  name: string;
  serviceName: string;
  variationName: string | null;
  description: string | null;
  // amount is in the smallest currency unit (cents for USD), as Square returns it
  price: { amount: number; currency: string } | null;
  durationMinutes: number | null;
  availableForBooking: boolean;
};

export type SquareAppointmentSegment = {
  service_variation_id?: string;
  service_variation_version?: number;
  team_member_id?: string;
  duration_minutes?: number;
};

export type SquareBookingStatus =
  | 'PENDING'
  | 'ACCEPTED'
  | 'CANCELLED_BY_CUSTOMER'
  | 'CANCELLED_BY_SELLER'
  | 'DECLINED'
  | 'NO_SHOW';

export type SquareBooking = {
  id: string;
  version?: number;
  status?: SquareBookingStatus;
  start_at?: string;
  location_id?: string;
  customer_id?: string;
  appointment_segments?: SquareAppointmentSegment[];
};

export type SquareCustomer = {
  id: string;
  given_name?: string;
  family_name?: string;
  nickname?: string;
  email_address?: string;
  phone_number?: string;
};

export type SquareWebhookEvent = {
  merchant_id?: string;
  type?: string;
  event_id?: string;
  created_at?: string;
  data?: {
    type?: string;
    id?: string;
    object?: {
      booking?: SquareBooking;
      payment?: SquarePayment;
      refund?: SquareRefund;
      [key: string]: unknown;
    };
  };
};

export type SquareLocation = {
  id: string;
  name?: string;
  currency?: string;
  country?: string;
  status?: string;
};

export type SquarePaymentLink = {
  id: string;
  version?: number;
  url: string;
  long_url?: string;
  order_id: string;
  created_at?: string;
};

export type SquareOrder = {
  id: string;
  location_id?: string;
  state?: 'OPEN' | 'COMPLETED' | 'CANCELED' | 'DRAFT';
  total_money?: SquareMoney;
  net_amount_due_money?: SquareMoney;
  tenders?: { id?: string; payment_id?: string; amount_money?: SquareMoney }[];
};

export type SquarePayment = {
  id: string;
  status?: 'APPROVED' | 'PENDING' | 'COMPLETED' | 'CANCELED' | 'FAILED';
  order_id?: string;
  amount_money?: SquareMoney;
  total_money?: SquareMoney;
  refunded_money?: SquareMoney;
  refund_ids?: string[];
  receipt_url?: string;
  created_at?: string;
  updated_at?: string;
};

export type SquareRefund = {
  id: string;
  status?: 'PENDING' | 'COMPLETED' | 'REJECTED' | 'FAILED';
  payment_id?: string;
  order_id?: string;
  amount_money?: SquareMoney;
};
