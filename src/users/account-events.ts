/**
 * Sent (and awaited) before an account's records are deleted, so other parts
 * of the app can let go of outside services, e.g. revoking Square access.
 */
export const ACCOUNT_DELETING_EVENT = 'account.deleting';
export type AccountDeletingPayload = { artistId: string };
