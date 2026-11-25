import { CustomerFacts, planDedupe } from './dedupe-stripe-customers';

const c = (id: string, over: Partial<CustomerFacts> = {}): CustomerFacts => ({
  id,
  email: 'glow@example.com',
  created: 100,
  linked: false,
  history: [],
  ...over,
});

const ids = (list: CustomerFacts[]) => list.map((x) => x.id).sort();

describe('planning the duplicate customer cleanup', () => {
  it("keeps the customer an artist's account points to and deletes unused copies", () => {
    const [plan] = planDedupe([
      c('cus_a', { created: 100 }),
      c('cus_b', { created: 101, linked: true }),
    ]);
    expect(ids(plan.keep)).toEqual(['cus_b']);
    expect(ids(plan.remove)).toEqual(['cus_a']);
  });

  it('never deletes a customer with history, even if no artist points to it', () => {
    for (const history of [
      ['subscriptions'],
      ['invoices'],
      ['charges'],
      ['payment methods'],
      ['balance'],
    ]) {
      const [plan] = planDedupe([
        c('cus_linked', { linked: true }),
        c('cus_paid', { history }),
        c('cus_empty'),
      ]);
      expect(ids(plan.keep)).toEqual(['cus_linked', 'cus_paid']);
      expect(ids(plan.remove)).toEqual(['cus_empty']);
    }
  });

  it('keeps one when none is used: tagged with an artist first, then the oldest', () => {
    const [tagged] = planDedupe([
      c('cus_old', { created: 100 }),
      c('cus_tagged', { created: 300, userIdTag: 'artist-1' }),
    ]);
    expect(ids(tagged.keep)).toEqual(['cus_tagged']);

    const [oldest] = planDedupe([
      c('cus_new', { created: 300 }),
      c('cus_old', { created: 100 }),
    ]);
    expect(ids(oldest.keep)).toEqual(['cus_old']);
    expect(ids(oldest.remove)).toEqual(['cus_new']);
  });

  it('matches emails regardless of case and spaces', () => {
    const [plan] = planDedupe([
      c('cus_a', { email: 'Glow@Example.com', linked: true }),
      c('cus_b', { email: ' glow@example.com ' }),
    ]);
    expect(ids(plan.remove)).toEqual(['cus_b']);
  });

  it('leaves single customers and customers without an email alone', () => {
    expect(
      planDedupe([
        c('cus_only'),
        c('cus_x', { email: '' }),
        c('cus_y', { email: '' }),
      ]),
    ).toEqual([]);
  });
});
