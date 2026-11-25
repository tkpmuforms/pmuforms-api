/**
 * One-time cleanup: deletes duplicate Stripe customers (same email) that
 * nothing uses. Dry run unless --apply is given.
 *
 *   npm run stripe:dedupe-customers              # shows the plan, changes nothing
 *   npm run stripe:dedupe-customers -- --apply   # deletes what the plan lists
 *
 * Run it with the PRODUCTION environment (MONGO_URI and STRIPE_SECRET_KEY),
 * so it can see which customer each artist's account points to.
 *
 * A customer is only deleted when, among customers sharing its email, it:
 * - isn't the stripeCustomerId of any artist in the database,
 * - has no subscriptions, invoices, charges or saved payment methods,
 * - has a zero balance (no referral credit),
 * and at least one customer with that email is kept. Customers without an
 * email are never touched. Stripe can't undo a deletion.
 */
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import Stripe from 'stripe';
import { AppConfigModule } from 'src/config/config.module';
import { AppConfigService } from 'src/config/config.service';
import { DatabaseModule } from 'src/database/database.module';
import { UserDocument } from 'src/database/schema';

@Module({ imports: [AppConfigModule, DatabaseModule] })
class DedupeModule {}

export interface CustomerFacts {
  id: string;
  email: string;
  created: number;
  userIdTag?: string;
  /** an artist's stripeCustomerId in our database */
  linked: boolean;
  /** subscriptions, invoices, charges, payment methods or a balance */
  history: string[];
}

export interface DedupePlan {
  email: string;
  keep: CustomerFacts[];
  remove: CustomerFacts[];
}

const inUse = (c: CustomerFacts) => c.linked || c.history.length > 0;

/** For each email with several customers: what to keep and what to delete. */
export function planDedupe(customers: CustomerFacts[]): DedupePlan[] {
  const byEmail = new Map<string, CustomerFacts[]>();
  for (const c of customers) {
    const email = c.email.trim().toLowerCase();
    if (!email) continue;
    byEmail.set(email, [...(byEmail.get(email) ?? []), c]);
  }

  const plans: DedupePlan[] = [];
  for (const [email, group] of byEmail) {
    if (group.length < 2) continue;
    const used = group.filter(inUse);
    let keep = used;
    if (keep.length === 0) {
      // nothing used: keep one, preferring one tagged with an artist, then the oldest
      const best = [...group].sort(
        (a, b) =>
          Number(!a.userIdTag) - Number(!b.userIdTag) || a.created - b.created,
      )[0];
      keep = [best];
    }
    const remove = group.filter((c) => !keep.includes(c));
    plans.push({ email, keep, remove });
  }
  return plans;
}

const maskEmail = (email: string) =>
  email.replace(/^(.{2})[^@]*@(.).*$/, '$1***@$2…');

const describe = (c: CustomerFacts) =>
  `${c.id}  ${new Date(c.created * 1000).toISOString().slice(0, 10)}  ${
    [c.linked ? 'linked to an artist' : '', ...c.history]
      .filter(Boolean)
      .join(', ') || 'unused'
  }`;

async function historyOf(stripe: Stripe, customer: Stripe.Customer) {
  const [subs, invoices, charges, methods] = await Promise.all([
    stripe.subscriptions.list({
      customer: customer.id,
      status: 'all',
      limit: 1,
    }),
    stripe.invoices.list({ customer: customer.id, limit: 1 }),
    stripe.charges.list({ customer: customer.id, limit: 1 }),
    stripe.customers.listPaymentMethods(customer.id, { limit: 1 }),
  ]);
  return [
    subs.data.length ? 'subscriptions' : '',
    invoices.data.length ? 'invoices' : '',
    charges.data.length ? 'charges' : '',
    methods.data.length ? 'payment methods' : '',
    customer.balance ? 'balance' : '',
  ].filter(Boolean);
}

async function main() {
  const apply = process.argv.includes('--apply');
  const app = await NestFactory.createApplicationContext(DedupeModule, {
    logger: ['error'],
  });
  try {
    const config = app.get(AppConfigService);
    const users = app.get<Model<UserDocument>>(getModelToken('users'));
    const stripe = new Stripe(config.get('STRIPE_SECRET_KEY'), {
      apiVersion: '2025-10-29.clover',
    });

    const all: Stripe.Customer[] = [];
    for await (const c of stripe.customers.list({ limit: 100 })) all.push(c);

    const linked = new Set(
      (
        await users
          .find({ stripeCustomerId: { $in: all.map((c) => c.id) } })
          .select('stripeCustomerId')
          .lean()
      ).map((u) => u.stripeCustomerId),
    );
    console.log(
      `Stripe: ${config.get('STRIPE_SECRET_KEY').includes('_live_') ? 'LIVE' : 'test'} account, ${all.length} customers; ${linked.size} linked to artists in this database.`,
    );
    // The production database links every paying customer. If some aren't
    // linked here, this is another database (e.g. a local copy), and it
    // could point at the wrong copy of a customer: stop.
    const paying = new Set<string>();
    for (const status of ['active', 'trialing', 'past_due'] as const) {
      for await (const s of stripe.subscriptions.list({ status, limit: 100 })) {
        paying.add(typeof s.customer === 'string' ? s.customer : s.customer.id);
      }
    }
    const unlinkedPaying = [...paying].filter((id) => !linked.has(id));
    if (linked.size === 0 || unlinkedPaying.length > 0) {
      console.log('unlinkedPaying', unlinkedPaying);
      console.log('paying', paying);
      console.log('linked', linked);
      console.log(
        `${unlinkedPaying.length} of ${paying.size} paying customers aren't linked to an artist in this database, so it isn't the production database. Run this with the production MONGO_URI. Nothing was changed.`,
      );
      return;
    }

    // only customers that share an email need a closer look
    const counts = new Map<string, number>();
    for (const c of all) {
      const email = (c.email ?? '').trim().toLowerCase();
      if (email) counts.set(email, (counts.get(email) ?? 0) + 1);
    }
    const facts: CustomerFacts[] = [];
    for (const c of all) {
      const email = (c.email ?? '').trim().toLowerCase();
      if (!email || (counts.get(email) ?? 0) < 2) continue;
      facts.push({
        id: c.id,
        email,
        created: c.created,
        userIdTag: c.metadata?.userId,
        linked: linked.has(c.id),
        history: await historyOf(stripe, c),
      });
    }

    const plans = planDedupe(facts);
    const toRemove = plans.flatMap((p) => p.remove);
    for (const plan of plans) {
      console.log(`\n${maskEmail(plan.email)}`);
      for (const c of plan.keep) console.log(`  keep    ${describe(c)}`);
      for (const c of plan.remove) console.log(`  delete  ${describe(c)}`);
    }
    console.log(
      `\n${plans.length} emails with duplicates; ${toRemove.length} customers to delete.`,
    );

    if (!apply) {
      console.log('Dry run: nothing was changed. Add --apply to delete them.');
      return;
    }

    let deleted = 0;
    for (const c of toRemove) {
      // check again right before deleting, in case it was used meanwhile
      const fresh = await stripe.customers.retrieve(c.id);
      if (fresh.deleted) continue;
      const nowLinked = await users.exists({ stripeCustomerId: c.id });
      const history = await historyOf(stripe, fresh as Stripe.Customer);
      if (nowLinked || history.length) {
        console.log(`  skipped ${c.id}: now in use`);
        continue;
      }
      await stripe.customers.del(c.id);
      deleted += 1;
      console.log(`  deleted ${c.id}`);
    }
    console.log(`\nDeleted ${deleted} of ${toRemove.length} customers.`);
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
