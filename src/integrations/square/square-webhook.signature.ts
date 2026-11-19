import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Square signs base64(HMAC-SHA256(signatureKey, notificationUrl + rawBody))
 * and sends it in the x-square-hmacsha256-signature header.
 */
export function isValidSquareSignature(params: {
  signatureKey: string;
  notificationUrl: string;
  rawBody: Buffer;
  signature: string | undefined;
}) {
  const { signatureKey, notificationUrl, rawBody, signature } = params;

  if (!signature) {
    return false;
  }

  const expected = createHmac('sha256', signatureKey)
    .update(notificationUrl)
    .update(rawBody)
    .digest();

  let received: Buffer;
  try {
    received = Buffer.from(signature, 'base64');
  } catch {
    return false;
  }

  return (
    received.length === expected.length && timingSafeEqual(received, expected)
  );
}
