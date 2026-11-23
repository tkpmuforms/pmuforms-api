import { BatchHold, BatchStatus } from 'src/enums';
import { addDays } from './quantities';

interface StatusInput {
  currentQtyMilli: number;
  expirationDate: string;
  hold?: { status: BatchHold } | null;
}

/**
 * A batch's status, worked out from its hold, stock and expiration rather
 * than stored, so it can't go stale. `today` is the artist's local date.
 */
export function batchStatus(
  batch: StatusInput,
  today: string,
  warningDays: number,
): BatchStatus {
  if (batch.hold?.status === BatchHold.RECALLED) return BatchStatus.RECALLED;
  if (batch.hold?.status === BatchHold.QUARANTINED) {
    return BatchStatus.QUARANTINED;
  }
  if (batch.expirationDate < today) return BatchStatus.EXPIRED;
  if (batch.currentQtyMilli <= 0) return BatchStatus.DEPLETED;
  if (batch.expirationDate <= addDays(today, warningDays)) {
    return BatchStatus.EXPIRING_SOON;
  }
  return BatchStatus.AVAILABLE;
}

const BLOCKED: Partial<Record<BatchStatus, string>> = {
  [BatchStatus.RECALLED]: 'This batch has been recalled and cannot be used.',
  [BatchStatus.QUARANTINED]: 'This batch is quarantined and cannot be used.',
  [BatchStatus.EXPIRED]: 'This batch has expired and cannot be used.',
  [BatchStatus.DEPLETED]: 'This batch has no stock left.',
};

/** Why a batch can't be used on a client, or null when it can. */
export const unusableReason = (status: BatchStatus) => BLOCKED[status] ?? null;

/** Counts towards available stock (expiring soon still can be used). */
export const isUsable = (status: BatchStatus) => !BLOCKED[status];
