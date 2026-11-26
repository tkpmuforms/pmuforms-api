/**
 * Signups and paying subscribers by where they came from, plus referral and
 * onboarding email numbers. Read-only.
 *
 *   npm run report:growth            # last 30 days
 *   npm run report:growth -- 7       # last 7 days
 */
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AppConfigModule } from 'src/config/config.module';
import { DatabaseModule } from 'src/database/database.module';
import { UserDocument } from 'src/database/schema';
import {
  acquisitionChannel,
  HEARD_FROM_LABELS,
  HeardFrom,
} from 'src/growth/attribution';

@Module({ imports: [AppConfigModule, DatabaseModule] })
class GrowthReportModule {}

const pct = (part: number, whole: number) =>
  whole ? `${Math.round((part / whole) * 100)}%` : '-';

const table = (rows: string[][]) => {
  const widths = rows[0].map((_, i) =>
    Math.max(...rows.map((r) => r[i].length)),
  );
  return rows
    .map((r) =>
      r
        .map((cell, i) =>
          i === 0 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]),
        )
        .join('   '),
    )
    .join('\n');
};

export function buildGrowthReport(
  users: Array<
    Pick<
      UserDocument,
      | 'acquisition'
      | 'appStorePurchaseActive'
      | 'stripeSubscriptionActive'
      | 'referredBy'
      | 'referralRewardedAt'
      | 'onboardingEmailsSent'
      | 'marketingEmailsOptOut'
    >
  >,
  days: number,
) {
  const byChannel = new Map<string, { signups: number; paying: number }>();
  for (const u of users) {
    const channel = acquisitionChannel(u.acquisition);
    const row = byChannel.get(channel) ?? { signups: 0, paying: 0 };
    row.signups += 1;
    if (u.appStorePurchaseActive || u.stripeSubscriptionActive) row.paying += 1;
    byChannel.set(channel, row);
  }

  const sorted = [...byChannel.entries()].sort(
    (a, b) => b[1].signups - a[1].signups,
  );
  const total = users.length;
  const paying = sorted.reduce((sum, [, r]) => sum + r.paying, 0);
  const rows = [
    ['Source', 'Signups', 'Paying now', 'Paying %'],
    ...sorted.map(([channel, r]) => [
      channel,
      String(r.signups),
      String(r.paying),
      pct(r.paying, r.signups),
    ]),
    ['TOTAL', String(total), String(paying), pct(paying, total)],
  ];

  const referred = users.filter((u) => u.referredBy).length;
  const rewarded = users.filter((u) => u.referralRewardedAt).length;
  const emails = { 'day-1': 0, 'day-3': 0, 'day-7': 0 } as Record<
    string,
    number
  >;
  for (const u of users)
    for (const step of u.onboardingEmailsSent ?? [])
      emails[step] = (emails[step] ?? 0) + 1;
  const optedOut = users.filter((u) => u.marketingEmailsOptOut).length;

  // what they told us themselves, which covers chats and word of mouth
  const byAnswer = new Map<string, { signups: number; paying: number }>();
  for (const u of users) {
    const answer = u.acquisition?.heardFrom as HeardFrom | undefined;
    const label = answer
      ? (HEARD_FROM_LABELS[answer] ?? answer)
      : 'Not answered';
    const row = byAnswer.get(label) ?? { signups: 0, paying: 0 };
    row.signups += 1;
    if (u.appStorePurchaseActive || u.stripeSubscriptionActive) row.paying += 1;
    byAnswer.set(label, row);
  }
  const answerRows = [
    ['How they heard about us', 'Signups', 'Paying now', 'Paying %'],
    ...[...byAnswer.entries()]
      .sort((a, b) => b[1].signups - a[1].signups)
      .map(([label, r]) => [
        label,
        String(r.signups),
        String(r.paying),
        pct(r.paying, r.signups),
      ]),
  ];
  const others = users
    .map((u) => u.acquisition?.heardFromOther)
    .filter((t): t is string => Boolean(t));

  return [
    `PMU Forms growth report: artists who signed up in the last ${days} days`,
    `(${(total / days).toFixed(1)} signups a day, ${(paying / days).toFixed(1)} of them paying now)`,
    '',
    table(rows),
    '',
    table(answerRows),
    ...(others.length ? [`"Other" answers: ${others.join('; ')}`] : []),
    '',
    `Referrals: ${referred} signed up with a friend's link, ${rewarded} have paid (referrer credited)`,
    `Onboarding emails sent: day 1: ${emails['day-1']}, day 3: ${emails['day-3']}, day 7: ${emails['day-7']}; unsubscribed: ${optedOut}`,
  ].join('\n');
}

async function main() {
  const days = Math.max(1, Number(process.argv[2]) || 30);
  const app = await NestFactory.createApplicationContext(GrowthReportModule, {
    logger: ['error'],
  });
  try {
    const users = app.get<Model<UserDocument>>(getModelToken('users'));
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const recent = await users
      .find({ createdAt: { $gte: since } })
      .select(
        'acquisition appStorePurchaseActive stripeSubscriptionActive referredBy referralRewardedAt onboardingEmailsSent marketingEmailsOptOut',
      )
      .lean();
    console.log(buildGrowthReport(recent as never, days));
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
