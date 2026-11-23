import { BadRequestException } from '@nestjs/common';
import { DateTime } from 'luxon';

/**
 * Quantities are stored as whole thousandths of their unit (0.5 ml is 500)
 * and money as whole cents, so all arithmetic is exact integer math.
 */
const QTY = /^\d{1,9}(\.\d{1,3})?$/;
const MONEY = /^\d{1,9}(\.\d{1,2})?$/;

const asText = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value)
    ? String(value)
    : typeof value === 'string'
      ? value.trim()
      : '';

/** "0.5" -> 500. Rejects negatives, more than 3 decimals, and junk. */
export function toMilli(value: unknown, field = 'Quantity'): number {
  const text = asText(value);
  if (!QTY.test(text)) {
    throw new BadRequestException(
      `${field} must be a number with up to 3 decimal places`,
    );
  }
  const [whole, fraction = ''] = text.split('.');
  return Number(whole) * 1000 + Number(fraction.padEnd(3, '0'));
}

/** A quantity that must be above zero. */
export function toPositiveMilli(value: unknown, field = 'Quantity') {
  const milli = toMilli(value, field);
  if (milli <= 0) throw new BadRequestException(`${field} must be above zero`);
  return milli;
}

/** 9500 -> "9.5" */
export function fromMilli(milli: number): string {
  const sign = milli < 0 ? '-' : '';
  const abs = Math.abs(milli);
  const whole = Math.floor(abs / 1000);
  const fraction = String(abs % 1000)
    .padStart(3, '0')
    .replace(/0+$/, '');
  return `${sign}${whole}${fraction ? `.${fraction}` : ''}`;
}

/** "12.5" -> 1250 */
export function toCents(value: unknown, field = 'Cost'): number {
  const text = asText(value);
  if (!MONEY.test(text)) {
    throw new BadRequestException(
      `${field} must be an amount with up to 2 decimal places`,
    );
  }
  const [whole, fraction = ''] = text.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

/** 1250 -> "12.50" */
export function fromCents(cents: number): string {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

/** Checks a 'YYYY-MM-DD' calendar date and returns it unchanged. */
export function toDateOnly(value: unknown, field = 'Date'): string {
  const text = asText(value);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(text) ||
    !DateTime.fromISO(text, { zone: 'utc' }).isValid
  ) {
    throw new BadRequestException(`${field} must be a date like 2028-06-30`);
  }
  return text;
}

/** Today's calendar date in the given zone, 'YYYY-MM-DD'. */
export function todayIn(zone: string | null | undefined, now = new Date()) {
  const local = DateTime.fromJSDate(now).setZone(zone || 'UTC');
  return (local.isValid ? local : DateTime.fromJSDate(now).toUTC()).toISODate();
}

/** 'YYYY-MM-DD' plus n days. */
export function addDays(date: string, days: number) {
  return DateTime.fromISO(date, { zone: 'utc' }).plus({ days }).toISODate();
}

/** Lot numbers and SKUs compared ignoring case and stray spaces. */
export const keyOf = (value: string) =>
  value.trim().replace(/\s+/g, ' ').toUpperCase();
