import { ExternalService, SquareCatalogItem } from './square.types';

export function flattenSquareServices(
  items: SquareCatalogItem[],
): ExternalService[] {
  const services: ExternalService[] = [];

  for (const item of items ?? []) {
    if (item.is_deleted) {
      continue;
    }

    const itemData = item.item_data ?? {};
    const serviceName = itemData.name ?? '';
    const variations = (itemData.variations ?? []).filter(
      (variation) => !variation.is_deleted,
    );

    for (const variation of variations) {
      const variationData = variation.item_variation_data ?? {};
      const variationName = variationData.name ?? null;
      const price = variationData.price_money;

      services.push({
        id: variation.id,
        externalServiceId: item.id,
        externalVariationId: variation.id,
        name:
          variations.length > 1 && variationName
            ? `${serviceName} - ${variationName}`
            : serviceName,
        serviceName,
        variationName,
        description:
          itemData.description_plaintext ?? itemData.description ?? null,
        price:
          typeof price?.amount === 'number'
            ? { amount: price.amount, currency: price.currency ?? 'USD' }
            : null,
        durationMinutes:
          typeof variationData.service_duration === 'number'
            ? Math.round(variationData.service_duration / 60_000)
            : null,
        availableForBooking: variationData.available_for_booking ?? true,
      });
    }
  }

  return services;
}
