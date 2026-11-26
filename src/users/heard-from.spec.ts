import { ValidationPipe } from '@nestjs/common';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Model } from 'mongoose';
import { UserDocument, UserSchema } from 'src/database/schema';
import { buildGrowthReport } from 'src/scripts/growth-report';
import { UpdateHeardFromDto } from './dto';
import { UsersService } from './users.service';

jest.setTimeout(120_000);

describe('"How did you hear about PMU Forms?"', () => {
  let mongod: MongoMemoryServer;
  let conn: mongoose.Connection;
  let users: Model<UserDocument>;
  let service: UsersService;

  const validate = (body: unknown) =>
    new ValidationPipe({ whitelist: true }).transform(body, {
      type: 'body',
      metatype: UpdateHeardFromDto,
    });

  const acquisition = async (userId: string) =>
    (await users.findOne({ userId }).lean())?.acquisition;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    conn = await mongoose.createConnection(mongod.getUri()).asPromise();
    users = conn.model('users', UserSchema) as never;
    const unused = null as never;
    service = new UsersService(
      unused,
      users,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
    );
  });

  afterAll(async () => {
    await conn?.close();
    await mongod?.stop();
  });

  it('saves the answer without touching what tracking recorded', async () => {
    await users.collection.insertOne({
      userId: 'a1',
      // users have a unique index on this
      stripeCustomerId: 'cus_a1',
      acquisition: { source: 'instagram', medium: 'paid', platform: 'web' },
    });
    await service.updateHeardFrom('a1', 'another_artist');
    expect(await acquisition('a1')).toEqual({
      source: 'instagram',
      medium: 'paid',
      platform: 'web',
      heardFrom: 'another_artist',
    });
  });

  it('works for artists with no tracking at all', async () => {
    await users.collection.insertOne({
      userId: 'a2',
      stripeCustomerId: 'cus_a2',
    });
    await service.updateHeardFrom('a2', 'google');
    expect(await acquisition('a2')).toEqual({ heardFrom: 'google' });
  });

  it('keeps the "Other" text only with the "other" answer', async () => {
    await users.collection.insertOne({
      userId: 'a3',
      stripeCustomerId: 'cus_a3',
    });
    await service.updateHeardFrom('a3', 'other', '  A brow class in Hanoi ');
    expect(await acquisition('a3')).toEqual({
      heardFrom: 'other',
      heardFromOther: 'A brow class in Hanoi',
    });

    // changing the answer drops the old text
    await service.updateHeardFrom('a3', 'tiktok', 'ignored');
    expect(await acquisition('a3')).toEqual({ heardFrom: 'tiktok' });
  });

  it('is refused for an unknown artist', async () => {
    await expect(service.updateHeardFrom('nobody', 'google')).rejects.toThrow(
      /not found/,
    );
  });

  it('accepts only the listed answers and short "Other" text', async () => {
    await expect(validate({ heardFrom: 'google' })).resolves.toEqual({
      heardFrom: 'google',
    });
    await expect(
      validate({ heardFrom: 'other', heardFromOther: '  a friend  ' }),
    ).resolves.toEqual({ heardFrom: 'other', heardFromOther: 'a friend' });
    await expect(validate({ heardFrom: 'myspace' })).rejects.toBeDefined();
    await expect(validate({})).rejects.toBeDefined();
    await expect(
      validate({ heardFrom: 'other', heardFromOther: 'x'.repeat(101) }),
    ).rejects.toBeDefined();
  });

  it('shows up in the growth report', () => {
    const report = buildGrowthReport(
      [
        {
          acquisition: { platform: 'web', heardFrom: 'another_artist' },
          stripeSubscriptionActive: true,
        },
        { acquisition: { platform: 'web', heardFrom: 'another_artist' } },
        {
          acquisition: {
            platform: 'web',
            heardFrom: 'other',
            heardFromOther: 'Brow class',
          },
        },
        { acquisition: { platform: 'web' } },
      ] as never,
      30,
    );
    expect(report).toMatch(/Another artist or friend\s+2\s+1\s+50%/);
    expect(report).toMatch(/Not answered\s+1\s+0\s+0%/);
    expect(report).toContain('"Other" answers: Brow class');
  });
});
