import { SetMetadata } from '@nestjs/common';

export const SUBSCRIPTION_KEY = 'SUBCRIPTION_KEY';
export const SubscriptionBlock = () => SetMetadata(SUBSCRIPTION_KEY, true);

export const ARTIST_SUBSCRIPTION_KEY = 'ARTIST_SUBSCRIPTION_KEY';
export const ARTIST_SUBSCRIPTION_MESSAGE =
  'This is part of a PMU Forms subscription. Subscribe to use it.';
/**
 * The signed-in artist needs an active subscription. (SubscriptionBlock only
 * checks the artist behind a client's request.)
 */
export const ArtistSubscriptionRequired = () =>
  SetMetadata(ARTIST_SUBSCRIPTION_KEY, true);
