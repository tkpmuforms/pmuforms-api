import { ClientMessageStatus, ClientMessageType } from 'src/enums';
import { ClientMessagesService } from './client-messages.service';

// Fri Nov 20 2026, midnight in New York (a date picked without a time)
const APPOINTMENT_DATE = new Date('2026-11-20T05:00:00.000Z');
const NY = 'America/New_York';

const nudgesIn = (messages: any[]) =>
  messages.filter((m) => m.type.startsWith('form-nudge'));

const preCareForm = {
  title: 'Microblading Pre-Care',
  sections: [
    {
      id: 's1',
      title: '72 hours before',
      data: [
        { id: 'a', title: 'No alcohol or caffeine' },
        { id: 'b', title: 'Skip <b>fish oil</b> & aspirin' },
      ],
    },
  ],
};

function setup(
  overrides: {
    appointment?: Record<string, unknown>;
    preCareForms?: any[];
    existingKeys?: string[];
    aiEnabled?: boolean;
    createFails?: boolean;
    // client-messages rows already in the database (e.g. scheduled check-ins)
    messages?: Record<string, unknown>[];
  } = {},
) {
  const appointment = {
    id: 'appt-1',
    artistId: 'artist-1',
    customerId: 'cust-1',
    date: APPOINTMENT_DATE,
    createdAt: new Date('2026-11-01T12:00:00.000Z'),
    timeZone: NY,
    services: [1],
    formsToFillCount: 2,
    populate: jest.fn(),
    customer: { email: 'jane@example.com', name: 'Jane Doe' },
    artist: {
      businessName: 'Brow Studio',
      email: 'artist@example.com',
      businessUri: 'brow-studio',
    },
    serviceDetails: [{ id: 1, service: 'Microblading' }],
    ...overrides.appointment,
  };

  const appointmentModel = {
    // honours the date window the way Mongo would
    find: jest.fn(async (query: any) => {
      const { $gt, $lte } = query.date;
      return appointment.date > $gt && appointment.date <= $lte
        ? [appointment]
        : [];
    }),
    findOne: jest.fn(async () => appointment),
  };

  const asRecord = (doc: any) => {
    const record = {
      ...doc,
      set(values: any) {
        Object.assign(record, values);
      },
      save: jest.fn(),
      toObject() {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { set, save, toObject, ...plain } = record;
        return { ...plain };
      },
    };
    return record;
  };

  const created: any[] = [];
  const stored: any[] = (overrides.messages ?? []).map(asRecord);
  const existing = new Set(overrides.existingKeys ?? []);
  const clientMessageModel = {
    exists: jest.fn(async ({ dedupeKey }) => existing.has(dedupeKey)),
    create: jest.fn(async (doc: any) => {
      if (overrides.createFails) throw { code: 11000 };
      const record = asRecord(doc);
      created.push(record);
      return record;
    }),
    // due scheduled messages: sendAt <= the query's $lte
    find: jest.fn((query: any) => ({
      sort: () => ({
        limit: async () =>
          stored.filter(
            (m) => m.status === query.status && m.sendAt <= query.sendAt.$lte,
          ),
      }),
    })),
    findOne: jest.fn(
      async (query: any) =>
        stored.find((m) => m.photoTokenHash === query.photoTokenHash) ?? null,
    ),
    findOneAndUpdate: jest.fn(async (filter: any, update: any) => {
      const record = stored.find(
        (m) =>
          m.id === filter.id &&
          (!filter.status || m.status === filter.status) &&
          Object.keys(filter)
            .filter((k) => k.startsWith('photoUrls.'))
            .every((k) => !(m.photoUrls ?? [])[Number(k.split('.')[1])]),
      );
      if (!record) return null;
      if (update.$set) Object.assign(record, update.$set);
      if (update.$push?.photoUrls) {
        record.photoUrls = [
          ...(record.photoUrls ?? []),
          update.$push.photoUrls,
        ];
      }
      return record;
    }),
  };

  const formsService = {
    getFormTemplatesForServices: jest.fn(
      async () => overrides.preCareForms ?? [preCareForm],
    ),
  };
  const formLinkIssuer = {
    issue: jest.fn(async () => ({ url: 'https://forms.example.com/f/abc' })),
  };
  const utilsService = {
    sendEmailOrThrow: jest.fn(),
    sendEmail: jest.fn(async () => undefined),
    sendPushNotification: jest.fn(async () => undefined),
  };
  const ai = {
    enabled: overrides.aiEnabled ?? false,
    composeCareEmail: jest.fn(async () => null),
    composeCheckIn: jest.fn(async () => null),
  };
  const config = { get: jest.fn(() => 'https://client.example.com') };
  const notesLog = {
    logEmail: jest.fn(async () => undefined),
    logClientPhoto: jest.fn(async () => undefined),
    logScheduled: jest.fn(async () => undefined),
    removeScheduled: jest.fn(async () => undefined),
  };
  const firebaseService = {
    uploadFile: jest.fn(async () => 'https://storage.example.com/photo.jpg'),
  };

  const service = new ClientMessagesService(
    appointmentModel as any,
    clientMessageModel as any,
    formsService as any,
    formLinkIssuer as any,
    utilsService as any,
    ai as any,
    config as any,
    notesLog as any,
    firebaseService as any,
  );

  return {
    service,
    created,
    utilsService,
    ai,
    notesLog,
    firebaseService,
    clientMessageModel,
    appointmentModel,
    appointment,
    stored,
  };
}

describe('ClientMessagesService.runAutomaticMessages', () => {
  it('sends the 24h form nudge at 10am the day before', async () => {
    const { service, created, utilsService, notesLog } = setup();

    await service.runAutomaticMessages(new Date('2026-11-19T15:00:00Z'));

    const nudges = nudgesIn(created);
    expect(nudges).toHaveLength(1);
    expect(nudges[0]).toMatchObject({
      type: ClientMessageType.FORM_NUDGE_24H,
      status: ClientMessageStatus.SENT,
      to: 'jane@example.com',
      dedupeKey: `form-nudge-24h:appt-1:${APPOINTMENT_DATE.toISOString()}`,
    });
    expect(utilsService.sendEmailOrThrow).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'jane@example.com',
        fromName: 'Brow Studio',
        replyTo: 'artist@example.com',
      }),
    );
    expect(nudges[0].html).toContain('https://forms.example.com/f/abc');
    // every email is recorded in the client's notes against the appointment
    expect(notesLog.logEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        customerId: 'cust-1',
        appointmentId: 'appt-1',
        messageType: ClientMessageType.FORM_NUDGE_24H,
        to: 'jane@example.com',
      }),
    );
    expect(nudges[0].html).toContain('tomorrow');
  });

  it('sends the 48h nudge two days before, not the 24h one', async () => {
    const { service, created } = setup();

    await service.runAutomaticMessages(new Date('2026-11-18T15:00:00Z'));

    expect(created.map((m) => m.type)).toContain(
      ClientMessageType.FORM_NUDGE_48H,
    );
    expect(created.map((m) => m.type)).not.toContain(
      ClientMessageType.FORM_NUDGE_24H,
    );
  });

  it('waits for 9am when the offset lands overnight', async () => {
    const { service, created } = setup();

    // 8:30am New York, two days before: in the day, but before the 9am send
    await service.runAutomaticMessages(new Date('2026-11-18T13:30:00Z'));

    expect(nudgesIn(created)).toHaveLength(0);
  });

  it('sends nothing during quiet hours in the client zone', async () => {
    const { service, created, utilsService } = setup();

    // 3am New York
    await service.runAutomaticMessages(new Date('2026-11-19T08:00:00Z'));

    expect(created).toHaveLength(0);
    expect(utilsService.sendEmailOrThrow).not.toHaveBeenCalled();
  });

  it('skips the nudge when the appointment was booked in the last 12 hours', async () => {
    const { service, created } = setup({
      appointment: { createdAt: new Date('2026-11-19T10:00:00Z') },
    });

    await service.runAutomaticMessages(new Date('2026-11-19T15:00:00Z'));

    expect(nudgesIn(created)).toEqual([]);
  });

  it('never sends a message twice', async () => {
    const key = `form-nudge-24h:appt-1:${APPOINTMENT_DATE.toISOString()}`;
    const { service, created } = setup({ existingKeys: [key] });

    await service.runAutomaticMessages(new Date('2026-11-19T15:00:00Z'));

    expect(nudgesIn(created)).toHaveLength(0);
  });

  it('backs off when another instance claimed the message first', async () => {
    const { service, utilsService } = setup({ createFails: true });

    await service.runAutomaticMessages(new Date('2026-11-19T15:00:00Z'));

    expect(utilsService.sendEmailOrThrow).not.toHaveBeenCalled();
  });

  it('sends pre-care about 3 days before, from the form as written', async () => {
    const { service, created, ai } = setup({
      appointment: { formsToFillCount: 0 },
    });

    await service.runAutomaticMessages(new Date('2026-11-17T15:00:00Z'));

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      type: ClientMessageType.PRE_CARE,
      status: ClientMessageStatus.SENT,
      contentSource: 'template',
    });
    expect(created[0].html).toContain('No alcohol or caffeine');
    // form text is escaped, never injected as HTML
    expect(created[0].html).toContain(
      'Skip &lt;b&gt;fish oil&lt;/b&gt; &amp; aspirin',
    );
    expect(ai.composeCareEmail).not.toHaveBeenCalled();
  });

  it('records pre-care as skipped when the services have no pre-care form', async () => {
    const { service, created, utilsService } = setup({
      appointment: { formsToFillCount: 0 },
      preCareForms: [],
    });

    await service.runAutomaticMessages(new Date('2026-11-17T15:00:00Z'));

    expect(created[0]).toMatchObject({
      type: ClientMessageType.PRE_CARE,
      status: ClientMessageStatus.SKIPPED,
    });
    expect(utilsService.sendEmailOrThrow).not.toHaveBeenCalled();
  });

  it('marks the message failed when the email cannot be sent', async () => {
    const { service, created, utilsService, notesLog } = setup();
    utilsService.sendEmailOrThrow.mockRejectedValue(new Error('SMTP down'));

    await service.runAutomaticMessages(new Date('2026-11-19T15:00:00Z'));

    expect(created[0]).toMatchObject({
      status: ClientMessageStatus.FAILED,
      error: 'SMTP down',
    });
    // only emails that actually went out are recorded
    expect(notesLog.logEmail).not.toHaveBeenCalled();
  });
});

describe('ClientMessagesService.previewCare', () => {
  const aftercareForm = {
    title: 'Touch-up Aftercare',
    sections: [
      {
        id: 's1',
        title: 'First 7 days',
        data: [{ id: 'a', title: 'Keep the area dry' }],
      },
    ],
  };
  // linked to the service, but only input fields: nothing to email
  const emptyForm = {
    title: 'Aftercare Acknowledgement',
    sections: [
      {
        id: 's2',
        title: 'Sign',
        data: [{ id: 'n', title: 'Name', type: 'text' }],
      },
    ],
  };

  it('names the forms the instructions came from', async () => {
    const { service } = setup({ preCareForms: [aftercareForm, emptyForm] });

    const draft = await service.previewCare('artist-1', 'appt-1', 'aftercare', {
      useAi: false,
    });

    expect(draft).toMatchObject({
      source: 'template',
      hasForm: true,
      formTitles: ['Touch-up Aftercare'],
      aiFailed: false,
    });
  });

  it('says so when AI was asked for but failed, instead of passing the form off silently', async () => {
    const { service, ai } = setup({
      preCareForms: [aftercareForm],
      aiEnabled: true,
    });

    const draft = await service.previewCare('artist-1', 'appt-1', 'aftercare');

    expect(ai.composeCareEmail).toHaveBeenCalled();
    expect(draft).toMatchObject({ source: 'template', aiFailed: true });
  });

  it('reports no form when the services have none', async () => {
    const { service } = setup({ preCareForms: [] });

    const draft = await service.previewCare('artist-1', 'appt-1', 'aftercare', {
      useAi: false,
    });

    expect(draft).toMatchObject({
      content: null,
      hasForm: false,
      formTitles: [],
    });
  });
});

describe('ClientMessagesService.completeAppointment', () => {
  it('refuses to complete an appointment whose forms are not signed', async () => {
    const { service, created } = setup({ appointment: { signed: false } });

    await expect(
      service.completeAppointment('artist-1', 'appt-1', {
        sendAftercare: true,
      }),
    ).rejects.toThrow('Sign the forms before marking the appointment complete');
    expect(created).toHaveLength(0);
  });

  it('completes a signed appointment without emailing when asked not to', async () => {
    const { service, utilsService } = setup({ appointment: { signed: true } });
    const completed = { id: 'appt-1', completedAt: new Date() };
    (service as any).appointmentModel.findOneAndUpdate = jest.fn(
      async () => completed,
    );

    const result = await service.completeAppointment('artist-1', 'appt-1', {
      sendAftercare: false,
    });

    expect(
      (service as any).appointmentModel.findOneAndUpdate,
    ).toHaveBeenCalledWith(
      { id: 'appt-1', completedAt: null, signed: true },
      { $set: { completedAt: expect.any(Date) } },
      { new: true },
    );
    expect(result).toMatchObject({ appointment: completed, aftercare: null });
    expect(utilsService.sendEmailOrThrow).not.toHaveBeenCalled();
  });

  const checkIn = {
    amount: 1,
    unit: 'weeks' as const,
    requestPhoto: true,
    subject: 'How is it healing?',
    message: 'Hi Jane!',
  };

  it('schedules the healing check-in in the same step', async () => {
    const { service, created, notesLog } = setup({
      appointment: { signed: true },
    });
    const completed = { id: 'appt-1', completedAt: new Date() };
    (service as any).appointmentModel.findOneAndUpdate = jest.fn(
      async () => completed,
    );

    const result = await service.completeAppointment('artist-1', 'appt-1', {
      sendAftercare: false,
      checkIn,
    });

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      type: ClientMessageType.HEALING_CHECK_IN,
      status: ClientMessageStatus.SCHEDULED,
      subject: 'How is it healing?',
      checkIn: { message: 'Hi Jane!', requestPhoto: true },
    });
    expect(result).toMatchObject({
      appointment: completed,
      checkIn: { id: created[0].id },
      checkInError: null,
    });
    expect(notesLog.logScheduled).toHaveBeenCalled();
  });

  it("doesn't complete anything when the check-in is invalid", async () => {
    const { service, created } = setup({ appointment: { signed: true } });
    (service as any).appointmentModel.findOneAndUpdate = jest.fn();

    await expect(
      service.completeAppointment('artist-1', 'appt-1', {
        sendAftercare: false,
        checkIn: { ...checkIn, amount: 30, unit: 'weeks' },
      }),
    ).rejects.toThrow('Choose between 1 and 26 weeks');
    expect(
      (service as any).appointmentModel.findOneAndUpdate,
    ).not.toHaveBeenCalled();
    expect(created).toHaveLength(0);
  });

  it('still schedules the check-in when the aftercare email fails', async () => {
    const { service, created, utilsService } = setup({
      appointment: { signed: true },
    });
    (service as any).appointmentModel.findOneAndUpdate = jest.fn(async () => ({
      id: 'appt-1',
      completedAt: new Date(),
    }));
    utilsService.sendEmailOrThrow.mockRejectedValue(new Error('SMTP down'));

    const result = await service.completeAppointment('artist-1', 'appt-1', {
      sendAftercare: true,
      aftercare: {
        subject: 'Aftercare',
        intro: 'Hi',
        sections: [{ heading: 'Day 1', items: ['Keep it dry'] }],
        closing: 'Bye',
      },
      checkIn,
    });

    expect(result.aftercareError).toBeTruthy();
    expect(result.checkInError).toBeNull();
    expect(
      created.find((m) => m.type === ClientMessageType.HEALING_CHECK_IN),
    ).toBeDefined();
  });
});

describe('healing check-ins', () => {
  // Thu Nov 19 2026, 3pm New York
  const NOW = new Date('2026-11-19T20:00:00.000Z');

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    jest.setSystemTime(NOW);
  });
  afterEach(() => jest.useRealTimers());

  // check-ins follow a procedure that already happened, so no form nudges or
  // pre-care are due alongside them
  const doneSetup = (overrides: Parameters<typeof setup>[0] = {}) =>
    setup({
      ...overrides,
      appointment: {
        date: new Date('2026-11-12T15:00:00.000Z'),
        signed: true,
        ...overrides.appointment,
      },
    });

  const scheduled = (overrides: Record<string, unknown> = {}) => ({
    id: 'msg-1',
    appointmentId: 'appt-1',
    artistId: 'artist-1',
    customerId: 'cust-1',
    type: ClientMessageType.HEALING_CHECK_IN,
    status: ClientMessageStatus.SCHEDULED,
    sendAt: new Date('2026-11-19T19:00:00.000Z'),
    subject: 'How are your brows healing?',
    checkIn: { message: 'Hi Jane,\n\nHow is it going?', requestPhoto: true },
    ...overrides,
  });

  it('schedules a check-in for the chosen delay, in the daytime', async () => {
    const { service, created, notesLog } = doneSetup();

    const message = await service.scheduleCheckIn('artist-1', 'appt-1', {
      amount: 2,
      unit: 'weeks',
      requestPhoto: true,
      subject: 'How are your brows healing?',
      message: 'Hi Jane, how is it going?',
    });

    expect(created[0]).toMatchObject({
      type: ClientMessageType.HEALING_CHECK_IN,
      status: ClientMessageStatus.SCHEDULED,
      checkIn: { message: 'Hi Jane, how is it going?', requestPhoto: true },
      // 2 weeks later, same 3pm in New York
      sendAt: new Date('2026-12-03T20:00:00.000Z'),
    });
    expect(message).not.toHaveProperty('photoTokenHash');
    // shown in the client's notes, where the artist can cancel it
    expect(notesLog.logScheduled).toHaveBeenCalledWith({
      artistId: 'artist-1',
      customerId: 'cust-1',
      appointmentId: 'appt-1',
      messageId: created[0].id,
      to: 'jane@example.com',
      subject: 'How are your brows healing?',
      text: 'Hi Jane, how is it going?\n\n[Button: Share a Healing Photo]',
      messageType: ClientMessageType.HEALING_CHECK_IN,
      sendAt: new Date('2026-12-03T20:00:00.000Z'),
    });
  });

  it('moves an overnight send time to 9am the next morning', async () => {
    jest.setSystemTime(new Date('2026-11-20T02:30:00.000Z')); // 9:30pm NY
    const { service, created } = doneSetup();

    await service.scheduleCheckIn('artist-1', 'appt-1', {
      amount: 3,
      unit: 'days',
      requestPhoto: false,
      subject: 'Checking in',
      message: 'Hi!',
    });

    // Nov 22 9:30pm -> Nov 23 9am New York
    expect(created[0].sendAt).toEqual(new Date('2026-11-23T14:00:00.000Z'));
  });

  it('only allows days, weeks or months within their limits', async () => {
    const { service } = doneSetup();
    const base = {
      requestPhoto: false,
      subject: 'Checking in',
      message: 'Hi!',
    };

    await expect(
      service.scheduleCheckIn('artist-1', 'appt-1', {
        ...base,
        amount: 13,
        unit: 'months',
      }),
    ).rejects.toThrow('Choose between 1 and 12 months');
    await expect(
      service.scheduleCheckIn('artist-1', 'appt-1', {
        ...base,
        amount: 0,
        unit: 'days',
      }),
    ).rejects.toThrow('Choose between 1 and 90 days');
  });

  it('drafts a standard message asking for a photo when AI is off', async () => {
    const { service } = doneSetup();

    const draft = await service.draftCheckIn('artist-1', 'appt-1', {
      amount: 1,
      unit: 'weeks',
      requestPhoto: true,
    });

    expect(draft).toMatchObject({
      source: 'template',
      aiAvailable: false,
      to: 'jane@example.com',
    });
    expect(draft.message).toContain('Hi Jane');
    expect(draft.message).toContain('send me a quick photo');
  });

  it('tells AI how far into healing the client will be', async () => {
    const { service, ai } = doneSetup({
      aiEnabled: true,
      appointment: { completedAt: new Date('2026-11-18T20:00:00.000Z') },
    });
    ai.composeCheckIn.mockResolvedValue({
      subject: 'Healing check-in',
      message: 'Hi Jane, how is it going?',
    } as never);

    const draft = await service.draftCheckIn('artist-1', 'appt-1', {
      amount: 2,
      unit: 'days',
      requestPhoto: false,
    });

    expect(ai.composeCheckIn).toHaveBeenCalledWith(
      expect.objectContaining({
        services: ['Microblading'],
        daysSinceProcedure: 3,
        requestPhoto: false,
      }),
    );
    expect(draft).toMatchObject({ source: 'ai', subject: 'Healing check-in' });
  });

  it('sends a due check-in with a photo link, and records it in the notes', async () => {
    const { service, stored, utilsService, notesLog } = doneSetup({
      messages: [scheduled()],
    });

    await service.runAutomaticMessages(NOW);

    const [message] = stored;
    expect(message.status).toBe(ClientMessageStatus.SENT);
    const [{ message: html }] = utilsService.sendEmailOrThrow.mock.calls[0];
    const link = html.match(/#\/healing-photo\/([\w-]+)/);
    expect(link).not.toBeNull();
    // only the hash of the token is kept
    expect(message.photoTokenHash).toBeDefined();
    expect(message.photoTokenHash).not.toBe(link[1]);
    expect(html).toContain('How is it going?');
    expect(notesLog.logEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        appointmentId: 'appt-1',
        messageType: ClientMessageType.HEALING_CHECK_IN,
        subject: 'How are your brows healing?',
      }),
    );
    // the scheduled note gives way to the sent email's note
    expect(notesLog.removeScheduled).toHaveBeenCalledWith('cust-1', 'msg-1');
  });

  it('leaves check-ins that are not due yet', async () => {
    const { service, stored, utilsService } = doneSetup({
      messages: [scheduled({ sendAt: new Date('2026-11-25T15:00:00.000Z') })],
    });

    await service.runAutomaticMessages(NOW);

    expect(stored[0].status).toBe(ClientMessageStatus.SCHEDULED);
    expect(utilsService.sendEmailOrThrow).not.toHaveBeenCalled();
  });

  it('cancels a due check-in whose appointment was deleted', async () => {
    const { service, stored, utilsService, notesLog } = doneSetup({
      appointment: { deleted: true },
      messages: [scheduled()],
    });

    await service.runAutomaticMessages(NOW);

    expect(stored[0].status).toBe(ClientMessageStatus.CANCELLED);
    expect(utilsService.sendEmailOrThrow).not.toHaveBeenCalled();
    expect(notesLog.removeScheduled).toHaveBeenCalledWith('cust-1', 'msg-1');
  });

  it('cancels a scheduled check-in, but not one already sent', async () => {
    const { service, stored, notesLog } = doneSetup({
      messages: [scheduled(), scheduled({ id: 'msg-2', status: 'sent' })],
    });

    await service.cancelScheduled('artist-1', 'appt-1', 'msg-1');
    expect(stored[0].status).toBe(ClientMessageStatus.CANCELLED);
    expect(notesLog.removeScheduled).toHaveBeenCalledWith('cust-1', 'msg-1');

    await expect(
      service.cancelScheduled('artist-1', 'appt-1', 'msg-2'),
    ).rejects.toThrow('already been sent or cancelled');
  });

  describe('client photos', () => {
    // sends the check-in, then returns the token from the emailed link
    const sendAndGetToken = async (ctx: ReturnType<typeof setup>) => {
      await ctx.service.runAutomaticMessages(NOW);
      const [{ message: html }] =
        ctx.utilsService.sendEmailOrThrow.mock.calls[0];
      return html.match(/#\/healing-photo\/([\w-]+)/)[1];
    };
    const photo = {
      buffer: Buffer.from('jpg'),
      mimetype: 'image/jpeg',
      size: 3,
    };

    it('saves the photo to the notes against the appointment and tells the artist', async () => {
      const ctx = doneSetup({ messages: [scheduled()] });
      const token = await sendAndGetToken(ctx);

      const session = await ctx.service.getPhotoSession(token);
      expect(session).toMatchObject({
        clientFirstName: 'Jane',
        business: { name: 'Brow Studio' },
        photosUploaded: 0,
      });

      const result = await ctx.service.uploadCheckInPhoto(token, photo);

      expect(result).toEqual({
        url: 'https://storage.example.com/photo.jpg',
        photosUploaded: 1,
      });
      expect(ctx.notesLog.logClientPhoto).toHaveBeenCalledWith({
        artistId: 'artist-1',
        customerId: 'cust-1',
        appointmentId: 'appt-1',
        imageUrl: 'https://storage.example.com/photo.jpg',
        clientName: 'Jane Doe',
      });
      expect(ctx.utilsService.sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'artist@example.com',
          subject: 'Jane Doe sent a healing photo',
        }),
      ); // a link to the app, never the photo itself
      const email = (
        ctx.utilsService.sendEmail.mock.calls as unknown as [
          { subject: string; message: string },
        ][]
      ).find(([o]) => o.subject.includes('healing photo'))?.[0];
      expect(email?.message).not.toContain('photo.jpg');
    });

    it('accepts only images, and only up to the limit', async () => {
      const ctx = doneSetup({ messages: [scheduled()] });
      const token = await sendAndGetToken(ctx);

      await expect(
        ctx.service.uploadCheckInPhoto(token, {
          ...photo,
          mimetype: 'application/pdf',
        }),
      ).rejects.toThrow('Only photos can be uploaded.');

      for (let i = 0; i < 5; i++) {
        await ctx.service.uploadCheckInPhoto(token, photo);
      }
      await expect(
        ctx.service.uploadCheckInPhoto(token, photo),
      ).rejects.toThrow('You can send up to 5 photos');
    });

    it('rejects unknown and expired links', async () => {
      const ctx = doneSetup({ messages: [scheduled()] });
      const token = await sendAndGetToken(ctx);

      await expect(ctx.service.getPhotoSession('nope')).rejects.toThrow(
        'This photo link is not valid',
      );

      jest.setSystemTime(new Date('2026-12-20T20:00:00.000Z')); // 31 days on
      await expect(ctx.service.getPhotoSession(token)).rejects.toThrow(
        'This photo link has expired',
      );
    });
  });
});
