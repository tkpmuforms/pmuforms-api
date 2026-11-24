import {
  ClientFilterOptions,
  filterAndSortClients,
  needsAllAppointments,
  summarizeAppointments,
} from './client-filters';

const now = new Date('2026-11-23T12:00:00.000Z');
const daysAgo = (n: number) => new Date(now.getTime() - n * 86400000);
const daysAhead = (n: number) => new Date(now.getTime() + n * 86400000);

const appointments = [
  // Ada: visited 10 days ago, booked again next week, forms not signed yet
  { customerId: 'ada', date: daysAgo(10), services: [1], signed: true },
  { customerId: 'ada', date: daysAhead(7), services: [1, 2], signed: false },
  // Bea: last came 200 days ago, nothing booked
  {
    customerId: 'bea',
    date: daysAgo(200),
    services: [2],
    signed: true,
    completedAt: daysAgo(200),
  },
  // Cy: only a visit 40 days ago, done
  {
    customerId: 'cy',
    date: daysAgo(40),
    services: [3],
    signed: false,
    completedAt: daysAgo(40),
  },
  // Dee: booked in 2 days
  { customerId: 'dee', date: daysAhead(2), services: [3], signed: true },
];

const clients = [
  { customerId: 'ada', sortName: 'ada obi', addedAt: daysAgo(300) },
  { customerId: 'bea', sortName: 'bea lee', addedAt: daysAgo(400) },
  { customerId: 'cy', sortName: 'cy ray', addedAt: daysAgo(60) },
  { customerId: 'dee', sortName: 'dee fox', addedAt: daysAgo(20) },
  // Eve: added last week, never booked
  { customerId: 'eve', sortName: 'eve gray', addedAt: daysAgo(5) },
];

const summaries = summarizeAppointments(appointments, now);
const ids = (options: ClientFilterOptions) =>
  filterAndSortClients(clients, summaries, options, now).map(
    (c) => c.customerId,
  );

describe('client filters', () => {
  it('sums up each client’s appointments', () => {
    expect(summaries.get('ada')).toEqual({
      appointmentCount: 2,
      lastVisit: daysAgo(10),
      nextAppointment: daysAhead(7),
      formsPending: true,
      services: [1, 2],
    });
    // finished appointments never count as forms pending
    expect(summaries.get('cy')?.formsPending).toBe(false);
    expect(summaries.has('eve')).toBe(false);
  });

  it('lists everyone by name by default', () => {
    expect(ids({})).toEqual(['ada', 'bea', 'cy', 'dee', 'eve']);
  });

  it('filters by activity', () => {
    expect(ids({ activity: 'upcoming' })).toEqual(['ada', 'dee']);
    expect(ids({ activity: 'no-upcoming' })).toEqual(['bea', 'cy', 'eve']);
    // no visit in 6 months and nothing booked
    expect(ids({ activity: 'lapsed' })).toEqual(['bea']);
    expect(ids({ activity: 'never' })).toEqual(['eve']);
    expect(ids({ activity: 'new' })).toEqual(['dee', 'eve']);
  });

  it('filters by service booked and by forms pending', () => {
    expect(ids({ service: 2 })).toEqual(['ada', 'bea']);
    expect(ids({ formsPending: true })).toEqual(['ada']);
    expect(ids({ service: 3, activity: 'upcoming' })).toEqual(['dee']);
  });

  it('sorts by last visit, next appointment and newest client', () => {
    expect(ids({ sort: 'last-visit' })).toEqual([
      'ada',
      'cy',
      'bea',
      'dee',
      'eve',
    ]);
    expect(ids({ sort: 'next' })).toEqual(['dee', 'ada', 'bea', 'cy', 'eve']);
    expect(ids({ sort: 'recent' })).toEqual(['eve', 'dee', 'cy', 'ada', 'bea']);
  });

  it('only loads every appointment when a filter or sort needs it', () => {
    expect(needsAllAppointments({})).toBe(false);
    expect(needsAllAppointments({ sort: 'recent' })).toBe(false);
    expect(needsAllAppointments({ activity: 'new' })).toBe(true);
    expect(needsAllAppointments({ sort: 'next' })).toBe(true);
    expect(needsAllAppointments({ service: 0 })).toBe(true);
  });
});
