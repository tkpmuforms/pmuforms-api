/** What the Clients list shows and filters on for each client. */
export interface ClientSummary {
  appointmentCount: number;
  /** the most recent appointment before now */
  lastVisit: Date | null;
  /** the soonest appointment from now on */
  nextAppointment: Date | null;
  /** an appointment whose forms aren't signed and that isn't done yet */
  formsPending: boolean;
  /** every service the client has booked with this artist */
  services: number[];
}

export const CLIENT_ACTIVITY = [
  'upcoming',
  'no-upcoming',
  'lapsed',
  'never',
  'new',
] as const;
export type ClientActivity = (typeof CLIENT_ACTIVITY)[number];

export const CLIENT_SORTS = ['name', 'recent', 'last-visit', 'next'] as const;
export type ClientSort = (typeof CLIENT_SORTS)[number];

/** no visit for this long, and nothing booked */
export const LAPSED_DAYS = 180;
/** added to the artist's clients within this many days */
export const NEW_CLIENT_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;

export interface AppointmentRow {
  customerId: string;
  date?: Date | string | null;
  services?: number[] | null;
  signed?: boolean | null;
  completedAt?: Date | string | null;
}

export interface ClientRow {
  customerId: string;
  sortName: string;
  addedAt?: Date | string | null;
}

export interface ClientFilterOptions {
  activity?: ClientActivity;
  service?: number;
  formsPending?: boolean;
  sort?: ClientSort;
}

export const emptySummary = (): ClientSummary => ({
  appointmentCount: 0,
  lastVisit: null,
  nextAppointment: null,
  formsPending: false,
  services: [],
});

export function summarizeAppointments(
  appointments: AppointmentRow[],
  now: Date,
): Map<string, ClientSummary> {
  const byClient = new Map<string, ClientSummary>();
  for (const appointment of appointments) {
    const summary =
      byClient.get(appointment.customerId) ??
      byClient
        .set(appointment.customerId, emptySummary())
        .get(appointment.customerId)!;
    summary.appointmentCount += 1;

    const date = appointment.date ? new Date(appointment.date) : null;
    if (date && !isNaN(date.getTime())) {
      if (date < now) {
        if (!summary.lastVisit || date > summary.lastVisit) {
          summary.lastVisit = date;
        }
      } else if (!summary.nextAppointment || date < summary.nextAppointment) {
        summary.nextAppointment = date;
      }
    }

    if (appointment.signed !== true && !appointment.completedAt) {
      summary.formsPending = true;
    }
    for (const service of appointment.services ?? []) {
      if (!summary.services.includes(Number(service))) {
        summary.services.push(Number(service));
      }
    }
  }
  return byClient;
}

/** whether a filter or sort needs every client's appointments */
export const needsAllAppointments = (options: ClientFilterOptions) =>
  !!(
    options.activity ||
    options.service !== undefined ||
    options.formsPending ||
    options.sort === 'last-visit' ||
    options.sort === 'next'
  );

const time = (date: Date | null) => date?.getTime() ?? null;

/** later dates first; clients without one go last */
const newestFirst = (a: number | null, b: number | null) =>
  a === b ? 0 : a === null ? 1 : b === null ? -1 : b - a;
/** sooner dates first; clients without one go last */
const soonestFirst = (a: number | null, b: number | null) =>
  a === b ? 0 : a === null ? 1 : b === null ? -1 : a - b;

export function filterAndSortClients<T extends ClientRow>(
  rows: T[],
  summaries: Map<string, ClientSummary>,
  options: ClientFilterOptions,
  now: Date,
): T[] {
  const summaryOf = (row: T) => summaries.get(row.customerId) ?? emptySummary();

  const kept = rows.filter((row) => {
    const s = summaryOf(row);
    switch (options.activity) {
      case 'upcoming':
        if (!s.nextAppointment) return false;
        break;
      case 'no-upcoming':
        if (s.nextAppointment) return false;
        break;
      case 'lapsed':
        if (
          s.nextAppointment ||
          !s.lastVisit ||
          now.getTime() - s.lastVisit.getTime() < LAPSED_DAYS * DAY
        ) {
          return false;
        }
        break;
      case 'never':
        if (s.appointmentCount > 0) return false;
        break;
      case 'new': {
        const added = row.addedAt ? new Date(row.addedAt).getTime() : NaN;
        if (isNaN(added) || now.getTime() - added > NEW_CLIENT_DAYS * DAY) {
          return false;
        }
        break;
      }
    }
    if (
      options.service !== undefined &&
      !s.services.includes(Number(options.service))
    ) {
      return false;
    }
    if (options.formsPending && !s.formsPending) return false;
    return true;
  });

  const byName = (a: T, b: T) => a.sortName.localeCompare(b.sortName);
  const compare: Record<ClientSort, (a: T, b: T) => number> = {
    name: byName,
    recent: (a, b) =>
      newestFirst(
        a.addedAt ? new Date(a.addedAt).getTime() : null,
        b.addedAt ? new Date(b.addedAt).getTime() : null,
      ) || byName(a, b),
    'last-visit': (a, b) =>
      newestFirst(time(summaryOf(a).lastVisit), time(summaryOf(b).lastVisit)) ||
      byName(a, b),
    next: (a, b) =>
      soonestFirst(
        time(summaryOf(a).nextAppointment),
        time(summaryOf(b).nextAppointment),
      ) || byName(a, b),
  };
  return kept.sort(compare[options.sort ?? 'name']);
}
