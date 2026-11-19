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
