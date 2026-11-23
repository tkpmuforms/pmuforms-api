export enum UserRole {
  ARTIST,
  CUSTOMER,
}

export enum FilledFormStatus {
  COMPLETED = 'completed',
  INCOMPLETE = 'incomplete',
  SIGNED = 'signed',
}

export enum ReminderType {
  CHECK_IN = 'check-in',
  FOLLOW_UP = 'follow-up',
}

// form-templates.type values
export enum FormTemplateType {
  CONSENT = 'consent',
  CARE = 'care',
  // instructions sent to the client before the appointment; never filled out
  PRE_CARE = 'pre-care',
}

// emails sent to a client about one appointment
export enum ClientMessageType {
  FORM_NUDGE_48H = 'form-nudge-48h',
  FORM_NUDGE_24H = 'form-nudge-24h',
  PRE_CARE = 'pre-care',
  AFTERCARE = 'aftercare',
  // the artist writes it and picks when it goes out
  HEALING_CHECK_IN = 'healing-check-in',
}

export enum ClientMessageStatus {
  // waiting for its sendAt (healing check-ins)
  SCHEDULED = 'scheduled',
  CANCELLED = 'cancelled',
  SENDING = 'sending',
  SENT = 'sent',
  FAILED = 'failed',
  // due, but there was nothing to send (e.g. no pre-care form for the services)
  SKIPPED = 'skipped',
}

export enum ClientMessageTrigger {
  AUTO = 'auto',
  MANUAL = 'manual',
}

// what a customer note is; anything but NOTE is a record the app wrote and
// can't be edited or deleted, so it stands as evidence
export enum NoteKind {
  NOTE = 'note',
  EMAIL = 'email',
  CLIENT_PHOTO = 'client-photo',
  // an email waiting to go out; replaced by an EMAIL note once it's sent
  SCHEDULED_EMAIL = 'scheduled-email',
}

export enum SubscriptionPlan {
  MONTHLY_FULL_ACCESS = 'monthly_full_access',
  YEARLY_FULL_ACCESS = 'yearly_full_access',
  WEEKLY_FULL_ACCESS = 'weekly_full_access',
  NONE = 'none',
}

export enum IntegrationProvider {
  SQUARE = 'square',
  SQUARESPACE = 'squarespace',
  CALENDLY = 'calendly',
  CAL_COM = 'cal.com',
}

export enum IntegrationStatus {
  CONNECTED = 'connected',
  DISCONNECTED = 'disconnected',
  ERROR = 'error',
}

// ------------------------------------------------------------- inventory

// only trackable products have batches and stock
export enum InventoryType {
  TRACKABLE = 'trackable',
  NON_STOCK = 'non-stock',
}

export enum ProductStatus {
  ACTIVE = 'active',
  ARCHIVED = 'archived',
}

// every change to a batch is one of these, kept forever in its ledger
export enum InventoryTxnType {
  RECEIVED = 'received',
  // opening balance brought in by an import
  IMPORTED = 'imported',
  USED_ON_CLIENT = 'used-on-client',
  // a usage taken back (removed or corrected); returns the quantity
  USAGE_REVERSED = 'usage-reversed',
  ADJUSTMENT = 'adjustment',
  WASTED = 'wasted',
  RETURNED_TO_SUPPLIER = 'returned-to-supplier',
  CORRECTION = 'correction',
  QUARANTINED = 'quarantined',
  RELEASED = 'released',
  RECALLED = 'recalled',
}

// set by hand; everything else about a batch's status is worked out
export enum BatchHold {
  QUARANTINED = 'quarantined',
  RECALLED = 'recalled',
}

export enum BatchStatus {
  AVAILABLE = 'available',
  EXPIRING_SOON = 'expiring-soon',
  EXPIRED = 'expired',
  DEPLETED = 'depleted',
  QUARANTINED = 'quarantined',
  RECALLED = 'recalled',
}

export enum BatchSource {
  RECEIVED = 'received',
  IMPORTED = 'imported',
}

export enum ProductUsageStatus {
  // being saved; only shown once its stock deduction has landed
  PENDING = 'pending',
  ACTIVE = 'active',
  REVERSED = 'reversed',
  // the deduction was refused (e.g. not enough stock)
  FAILED = 'failed',
}

// ---------------------------------------------------------- payment requests

export enum PaymentRequestKind {
  DEPOSIT = 'deposit',
  PAYMENT = 'payment',
}

export enum PaymentRequestStatus {
  /** link is being created with Square; never shown to artists */
  CREATING = 'creating',
  /** link sent, waiting for the client to pay */
  PENDING = 'pending',
  PAID = 'paid',
  /** paid, then refunded in full from Square */
  REFUNDED = 'refunded',
  CANCELED = 'canceled',
}
