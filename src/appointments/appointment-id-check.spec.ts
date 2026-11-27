import { ValidationPipe } from '@nestjs/common';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Model } from 'mongoose';
import { AppointmentDocument, AppointmentSchema } from 'src/database/schema';
import { AppointmentsService } from './appointments.service';
import { RecordIdCheckDto } from './dto';

jest.setTimeout(120_000);

const ARTIST = 'artist-1';

describe("recording that a client's ID was checked", () => {
  let mongod: MongoMemoryServer;
  let conn: mongoose.Connection;
  let appointments: Model<AppointmentDocument>;
  let service: AppointmentsService;
  let n = 0;

  const newAppointment = async () => {
    const id = `appt-${++n}`;
    await appointments.create({
      id,
      artistId: ARTIST,
      customerId: 'client-1',
      services: [1],
      date: new Date('2026-12-01T10:00:00.000Z'),
    });
    return id;
  };

  const validate = (body: unknown) =>
    new ValidationPipe({ whitelist: true }).transform(body, {
      type: 'body',
      metatype: RecordIdCheckDto,
    });

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    conn = await mongoose.createConnection(mongod.getUri()).asPromise();
    appointments = conn.model('appointments', AppointmentSchema) as never;
    const unused = null as never;
    service = new AppointmentsService(
      unused,
      unused,
      unused,
      unused,
      unused,
      appointments,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      {
        assertCanAddClient: async () => undefined,
        assertCanAddAppointment: async () => undefined,
        afterClientAdded: async () => undefined,
        afterAppointmentAdded: async () => undefined,
      } as never,
    );
  });

  afterAll(async () => {
    await conn?.close();
    await mongod?.stop();
  });

  it('saves the ID type, 18+, who checked it and when', async () => {
    const id = await newAppointment();
    await service.recordIdCheck(
      ARTIST,
      id,
      { idType: 'drivers_license', over18: true },
      { id: 'm1', name: 'Ada' },
    );
    const saved = (await appointments.findOne({ id }).lean())!.idCheck!;
    expect(saved).toMatchObject({
      idType: 'drivers_license',
      over18: true,
      checkedBy: { id: 'm1', name: 'Ada' },
    });
    expect(saved.checkedAt).toBeInstanceOf(Date);
  });

  it('can be cleared', async () => {
    const id = await newAppointment();
    await service.recordIdCheck(ARTIST, id, {
      idType: 'passport',
      over18: true,
    });
    await service.clearIdCheck(ARTIST, id);
    expect(
      (await appointments.findOne({ id }).lean())!.idCheck,
    ).toBeUndefined();
  });

  it("is refused on another artist's appointment", async () => {
    const id = await newAppointment();
    await expect(
      service.recordIdCheck('someone-else', id, {
        idType: 'passport',
        over18: true,
      }),
    ).rejects.toThrow(/not allowed/);
  });

  it('never keeps an ID number, date of birth or photo', async () => {
    // the same pipe the app uses (main.ts): unknown fields are dropped
    const body = await validate({
      idType: 'drivers_license',
      over18: true,
      idNumber: 'D1234567',
      dob: '1990-01-01',
      photoUrl: 'https://x/id.jpg',
    });
    expect(body).toEqual({ idType: 'drivers_license', over18: true });
    await expect(
      validate({ idType: 'library_card', over18: true }),
    ).rejects.toBeDefined();
  });
});
