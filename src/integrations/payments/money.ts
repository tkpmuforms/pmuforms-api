/** Currencies Square sells in that have no minor unit. */
const ZERO_DECIMAL = new Set(['JPY']);

export const minorDigits = (currency: string) =>
  ZERO_DECIMAL.has(currency.toUpperCase()) ? 0 : 2;

/**
 * "49.99" -> 4999 (USD). Works on the text, so no floating point rounding.
 * Returns null when the amount has more decimals than the currency allows.
 */
export function toMinorUnits(amount: string, currency: string): number | null {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(amount.trim());
  if (!match) return null;
  const digits = minorDigits(currency);
  const fraction = match[2] ?? '';
  if (fraction.length > digits) return null;
  return Number(match[1] + fraction.padEnd(digits, '0'));
}

/** 4999 -> "49.99" */
export function fromMinorUnits(amount: number, currency: string): string {
  const digits = minorDigits(currency);
  if (digits === 0) return String(amount);
  const text = String(Math.abs(amount)).padStart(digits + 1, '0');
  const sign = amount < 0 ? '-' : '';
  return `${sign}${text.slice(0, -digits)}.${text.slice(-digits)}`;
}

/** 4999 -> "$49.99" */
export function formatMoney(amount: number, currency: string): string {
  const digits = minorDigits(currency);
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: digits,
    }).format(amount / 10 ** digits);
  } catch {
    return `${fromMinorUnits(amount, currency)} ${currency}`;
  }
}
