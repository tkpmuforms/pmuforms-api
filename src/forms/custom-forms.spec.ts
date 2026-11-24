import { EventEmitter2 } from '@nestjs/event-emitter';
import { getModelToken, MongooseModule } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model } from 'mongoose';
import { AppConfigService } from 'src/config/config.service';
import {
  AppointmentSchema,
  FormTemplateDocument,
  FormTemplateSchema,
  ServiceDocument,
  ServiceSchema,
  UserDocument,
  UserSchema,
} from 'src/database/schema';
import { CUSTOM_SERVICE_ID_BASE } from 'src/database/schema/service.schema';
import { FormTemplateType } from 'src/enums';
import { ServicesService } from 'src/services/services.service';
import { buildCustomFormSections } from './custom-form';
import {
  DAILY_SCAN_LIMIT,
  FormScanService,
  cleanScanReply,
} from './form-scan.service';
import { FormsService } from './forms.service';
import { FormTemplateDeletedEvent } from './forms.events';

jest.setTimeout(120_000);

describe('building a form', () => {
  it('uses the ids the client app autofills, once each, and drops blanks', () => {
    const [details, agreement] = buildCustomFormSections([
      {
        title: 'Your details',
        clientInformation: true,
        fields: [
          { title: 'Full name', kind: 'text', autofill: 'client-name' },
          { title: 'Name again', kind: 'text', autofill: 'client-name' },
          { title: 'Date of birth', kind: 'date', autofill: 'date-of-birth' },
          { title: '   ', kind: 'text' },
          { title: 'Hack', kind: 'text', autofill: 'stripeCustomerId' },
        ],
      },
      {
        title: '',
        fields: [
          {
            title: 'Please read carefully.',
            kind: 'paragraph',
            required: true,
          },
          {
            title: 'I agree to the procedure',
            kind: 'checkbox',
            required: true,
          },
          { title: 'Signature', kind: 'signature' },
          { title: 'Date', kind: 'date', autofill: 'date-of-signing' },
        ],
      },
    ]);

    expect(details.isClientInformation).toBe(true);
    expect(details.data.map((d) => d.id).slice(0, 3)).toEqual([
      'client-name',
      expect.stringMatching(/^[0-9a-f-]{36}$/),
      'date-of-birth',
    ]);
    expect(details.data).toHaveLength(4);
    expect(details.data[3].id).not.toBe('stripeCustomerId');
    expect(details.data[0]).toMatchObject({ type: 'textfield', line: 'half' });

    expect(agreement.title).toBe('Section 2');
    expect(agreement.isClientInformation).toBeUndefined();
    const [paragraph, checkbox, signature, date] = agreement.data;
    expect(paragraph.type).toBeUndefined();
    expect(paragraph.required).toBeUndefined();
    expect(checkbox).toMatchObject({ type: 'checkbox', required: true });
    expect(signature).toMatchObject({
      id: 'signature',
      type: 'textfield',
      required: true,
    });
    expect(date).toMatchObject({ id: 'date-of-signing', type: 'date' });
  });
});

describe('reading a scan reply', () => {
  it('keeps it to known kinds, one signature and a valid type', () => {
    const { draft, notes } = cleanScanReply({
      title: '  Brow   Consent ',
      type: 'waiver',
      sections: [
        {
          title: 'Consent',
          clientInformation: false,
          fields: [
            { title: 'I understand', kind: 'checkbox', required: true },
            { title: 'Client signature', kind: 'signature', required: true },
            { title: 'Second signature', kind: 'signature' },
            { title: 'Odd', kind: 'slider' },
            { title: 'Name', kind: 'text', autofill: 'client-name' },
            { title: 'X', kind: 'text', autofill: 'password' },
            { title: 'Read this', kind: 'paragraph', required: true },
          ],
        },
        { title: 'Empty', fields: [{ title: ' ', kind: 'text' }] },
      ],
      notes: ['Page 2 is blurry', ''],
    });

    expect(draft.title).toBe('Brow Consent');
    expect(draft.type).toBe('consent');
    expect(draft.sections).toHaveLength(1);
    expect(draft.sections[0].fields.map((f) => f.kind)).toEqual([
      'checkbox',
      'signature',
      'text',
      'text',
      'text',
      'text',
      'paragraph',
    ]);
    expect(draft.sections[0].fields[4].autofill).toBe('client-name');
    expect(draft.sections[0].fields[5].autofill).toBeUndefined();
    expect(draft.sections[0].fields[6].required).toBe(false);
    expect(notes).toEqual(['Page 2 is blurry']);
  });

  it('copes with a reply that is not the expected shape', () => {
    expect(cleanScanReply('nonsense').draft.sections).toEqual([]);
    expect(cleanScanReply(null).draft.title).toBe('Scanned form');
  });
});

describe('custom services and forms', () => {
  let mongo: MongoMemoryServer;
  let moduleRef: TestingModule;
  let users: Model<UserDocument>;
  let services: Model<ServiceDocument>;
  let templates: Model<FormTemplateDocument>;
  let forms: FormsService;
  let servicesService: ServicesService;
  let scanner: FormScanService;
  let n = 0;

  const artist = async (serviceIds: number[] = [0]) => {
    n += 1;
    const list = await services.find({ id: { $in: serviceIds } }).lean();
    return users.create({
      userId: `artist-${n}`,
      email: `artist${n}@example.com`,
      businessName: `Studio ${n}`,
      businessUri: `studio-${n}`,
      stripeCustomerId: `cus_${n}`,
      stripeSubscriptionId: `sub_${n}`,
      services: list.map((s) => ({ id: s.id, service: s.service })),
    });
  };

  const root = (id: string, serviceIds: number[], type = 'consent') =>
    templates.create({
      id,
      title: id,
      type,
      services: serviceIds,
      versionNumber: 0,
      rootFormTemplateId: null,
      parentFormTemplateId: null,
      sections: [
        {
          id: 's1',
          title: 'Section',
          data: [
            { id: 'q1', line: 'full', title: 'Question', type: 'checkbox' },
          ],
        },
      ],
    });

  const titles = (list: { title: string }[]) => list.map((f) => f.title).sort();

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create({ binary: { version: '7.0.14' } });
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongo.getUri(), { dbName: 'custom-forms-test' }),
        MongooseModule.forFeature([
          { name: 'users', schema: UserSchema },
          { name: 'services', schema: ServiceSchema },
          { name: 'form-templates', schema: FormTemplateSchema },
          { name: 'appointments', schema: AppointmentSchema },
        ]),
      ],
      providers: [
        FormsService,
        ServicesService,
        FormScanService,
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        {
          provide: AppConfigService,
          useValue: {
            get: (key: string) =>
              ({ OPENAI_API_KEY: 'test-key', OPENAI_MODEL: 'gpt-test' })[key],
          },
        },
      ],
    }).compile();

    users = moduleRef.get(getModelToken('users'));
    services = moduleRef.get(getModelToken('services'));
    templates = moduleRef.get(getModelToken('form-templates'));
    await Promise.all([users.syncIndexes(), services.syncIndexes()]);
    forms = moduleRef.get(FormsService);
    servicesService = moduleRef.get(ServicesService);
    scanner = moduleRef.get(FormScanService);

    await services.create([
      { id: 0, service: 'Microblading' },
      { id: 1, service: 'Lip Blush' },
    ]);
    await root('brow-consent', [0]);
    await root('everything-consent', [0, 1]);
    await root('lip-consent', [1]);
    // system forms already point at service ids the shared list hasn't
    // reached yet
    await root('future-service', [30, 31]);
  });

  afterAll(async () => {
    await moduleRef?.close();
    await mongo?.stop();
  });

  describe('services an artist creates', () => {
    it('are numbered apart from the shared list and offered right away', async () => {
      const a = await artist();
      const { service, services: offered } =
        await servicesService.createCustomService(a.userId, 'Brow Touch-Up');

      expect(service.id).toBeGreaterThanOrEqual(CUSTOM_SERVICE_ID_BASE);
      expect(service.custom).toBe(true);
      expect(offered.map((s) => s.id)).toEqual([0, service.id]);

      const second = await servicesService.createCustomService(
        a.userId,
        'Freckles',
      );
      expect(second.service.id).toBe(service.id + 1);

      // nothing from the library comes with a brand-new service
      expect(await forms.getFormsForService(a.userId, service.id)).toEqual([]);
    });

    it('are only seen by the artist who made them', async () => {
      const a = await artist();
      const b = await artist();
      const { service } = await servicesService.createCustomService(
        a.userId,
        'Hairline Strokes',
      );

      const forA = await servicesService.getAllServices(a.userId);
      const forB = await servicesService.getAllServices(b.userId);
      expect(forA.find((s) => s.id === service.id)).toMatchObject({
        custom: true,
      });
      expect(forB.find((s) => s.id === service.id)).toBeUndefined();
      expect(forB.find((s) => s.id === 0)).not.toHaveProperty('custom');

      await expect(
        servicesService.updateArtistServices(b.userId, [0, service.id]),
      ).rejects.toThrow('not found');
    });

    it("won't copy a shared service or one the artist already has", async () => {
      const a = await artist();
      await expect(
        servicesService.createCustomService(a.userId, 'microblading'),
      ).rejects.toThrow('already on the list');
      await servicesService.createCustomService(a.userId, 'Lash Tint');
      await expect(
        servicesService.createCustomService(a.userId, 'LASH TINT'),
      ).rejects.toThrow('You already have');
      // another artist can use the same name
      const b = await artist();
      await expect(
        servicesService.createCustomService(b.userId, 'Lash Tint'),
      ).resolves.toBeTruthy();
    });

    it('can be renamed and removed; old appointments keep the name', async () => {
      const a = await artist();
      const { service } = await servicesService.createCustomService(
        a.userId,
        'Brow Tnt',
      );
      await servicesService.renameCustomService(
        a.userId,
        service.id,
        'Brow Tint',
      );
      let me = await users.findOne({ userId: a.userId });
      expect(me.services.find((s) => s.id === service.id).service).toBe(
        'Brow Tint',
      );

      const b = await artist();
      await expect(
        servicesService.deleteCustomService(b.userId, service.id),
      ).rejects.toThrow('not found');

      await servicesService.deleteCustomService(a.userId, service.id);
      me = await users.findOne({ userId: a.userId });
      expect(me.services.map((s) => s.id)).toEqual([0]);
      expect(
        (await servicesService.getAllServices(a.userId)).map((s) => s.id),
      ).not.toContain(service.id);
      expect((await servicesService.getService(service.id)).service).toBe(
        'Brow Tint',
      );
      // and the name is free again
      await expect(
        servicesService.createCustomService(a.userId, 'Brow Tint'),
      ).resolves.toBeTruthy();
    });
  });

  describe('putting forms on a service', () => {
    it('adds a library form to a custom service without changing the others', async () => {
      const a = await artist([0]);
      const { service } = await servicesService.createCustomService(
        a.userId,
        'Brow Refresh',
      );

      await forms.addServiceToForm(a.userId, 'brow-consent', service.id);

      expect(
        titles(await forms.getFormsForService(a.userId, service.id)),
      ).toEqual(['brow-consent']);
      // still on Microblading too
      expect(
        titles(await forms.getFormTemplatesForServices(a.userId, [0])),
      ).toEqual(['brow-consent', 'everything-consent']);
      // shows once on the Forms page
      const mine = await forms.getArtistFormTemplates(
        await users.findOne({ userId: a.userId }),
      );
      expect(titles(mine)).toEqual(['brow-consent', 'everything-consent']);

      // adding it twice changes nothing
      const again = await forms.addServiceToForm(
        a.userId,
        'brow-consent',
        service.id,
      );
      expect(again.versionNumber).toBe(1);
    });

    it('adds a form from another service to a shared service the artist offers', async () => {
      const a = await artist([0]);
      await forms.addServiceToForm(a.userId, 'lip-consent', 0);
      expect(
        titles(await forms.getFormTemplatesForServices(a.userId, [0])),
      ).toEqual(['brow-consent', 'everything-consent', 'lip-consent']);

      // other artists are untouched
      const b = await artist([0]);
      expect(
        titles(await forms.getFormTemplatesForServices(b.userId, [0])),
      ).toEqual(['brow-consent', 'everything-consent']);
    });

    it('takes a form off one service only', async () => {
      const a = await artist([0, 1]);
      await forms.removeServiceFromForm(a.userId, 'everything-consent', 0);

      expect(
        titles(await forms.getFormTemplatesForServices(a.userId, [0])),
      ).toEqual(['brow-consent']);
      expect(
        titles(await forms.getFormTemplatesForServices(a.userId, [1])),
      ).toEqual(['everything-consent', 'lip-consent']);
      // still on the Forms page, where it can be put back
      const mine = await forms.getArtistFormTemplates(
        await users.findOne({ userId: a.userId }),
      );
      expect(titles(mine)).toContain('everything-consent');
    });

    it('keeps an untouched library form on every service the library lists', async () => {
      const a = await artist([0, 1]);
      expect(
        titles(await forms.getFormTemplatesForServices(a.userId, [1])),
      ).toEqual(['everything-consent', 'lip-consent']);
    });

    it('brings back a form the artist deleted', async () => {
      const a = await artist([0]);
      await forms.deleteFormTemplate('brow-consent', a.userId);
      expect(
        titles(await forms.getFormTemplatesForServices(a.userId, [0])),
      ).toEqual(['everything-consent']);

      const restored = await forms.addServiceToForm(
        a.userId,
        'brow-consent',
        0,
      );
      expect(restored.isDeleted).toBe(false);
      expect(restored.services).toEqual([0]);
      expect(
        titles(await forms.getFormTemplatesForServices(a.userId, [0])),
      ).toEqual(['brow-consent', 'everything-consent']);
    });

    it("refuses another artist's service or form", async () => {
      const a = await artist([0]);
      const b = await artist([0]);
      const { service } = await servicesService.createCustomService(
        a.userId,
        'Private Service',
      );
      await expect(
        forms.addServiceToForm(b.userId, 'brow-consent', service.id),
      ).rejects.toThrow('not found');

      const own = await forms.createCustomForm(a.userId, {
        title: 'Private form',
        type: FormTemplateType.CONSENT,
        services: [0],
        sections: [{ fields: [{ title: 'Q', kind: 'text' }] }],
      });
      await expect(forms.addServiceToForm(b.userId, own.id, 0)).rejects.toThrow(
        'not found',
      );
    });
  });

  describe('forms the artist builds', () => {
    it('reach only their own clients, never the library', async () => {
      const a = await artist([0]);
      const { service } = await servicesService.createCustomService(
        a.userId,
        'Paper Form Service',
      );
      const form = await forms.createCustomForm(a.userId, {
        title: 'My Intake Form',
        type: FormTemplateType.CONSENT,
        services: [service.id, 0],
        source: 'scan',
        sections: [
          {
            title: 'About you',
            clientInformation: true,
            fields: [{ title: 'Name', kind: 'text', autofill: 'client-name' }],
          },
        ],
      });
      expect(form.id).toMatch(/^custom-my-intake-form-/);
      expect(form.artistId).toBe(a.userId);
      expect(form.tags).toEqual(['custom', 'scanned']);

      expect(
        titles(await forms.getFormsForService(a.userId, service.id)),
      ).toEqual(['My Intake Form']);
      expect(
        titles(await forms.getFormTemplatesForServices(a.userId, [0])),
      ).toContain('My Intake Form');

      const b = await artist([0]);
      expect(
        titles(await forms.getFormTemplatesForServices(b.userId, [0])),
      ).not.toContain('My Intake Form');
      expect(titles(await forms.getRootFormTemplates())).not.toContain(
        'My Intake Form',
      );
    });

    it('edit like any other form, and stay on the Forms page with no service', async () => {
      const a = await artist([0]);
      const form = await forms.createCustomForm(a.userId, {
        title: 'Waiver',
        type: FormTemplateType.CONSENT,
        services: [],
        sections: [{ fields: [{ title: 'I agree', kind: 'checkbox' }] }],
      });
      const me = await users.findOne({ userId: a.userId });
      expect(titles(await forms.getArtistFormTemplates(me))).toContain(
        'Waiver',
      );

      const section = form.sections[0];
      const edited = await forms.addNewDataInASection(
        a.userId,
        form.id,
        section.id,
        { line: 'full', title: 'Second', type: 'checkbox', required: false },
      );
      expect(edited.versionNumber).toBe(1);
      expect(edited.rootFormTemplateId).toBe(form.id);

      await forms.addServiceToForm(a.userId, form.id, 0);
      const forZero = await forms.getFormTemplatesForServices(a.userId, [0]);
      const mine = forZero.find((f) => f.title === 'Waiver');
      // putting it on a service updates the artist's latest version
      expect(mine.versionNumber).toBe(1);
      expect(mine.sections[0].data).toHaveLength(2);

      await forms.deleteFormTemplate(mine.id, a.userId);
      expect(titles(await forms.getArtistFormTemplates(me))).not.toContain(
        'Waiver',
      );
    });

    it('need at least one question and a usable service', async () => {
      const a = await artist([0]);
      await expect(
        forms.createCustomForm(a.userId, {
          title: 'Empty',
          type: FormTemplateType.CONSENT,
          sections: [{ fields: [{ title: '  ', kind: 'text' }] }],
        }),
      ).rejects.toThrow('at least one');
      await expect(
        forms.createCustomForm(a.userId, {
          title: 'Bad',
          type: FormTemplateType.CONSENT,
          services: [999_999],
          sections: [{ fields: [{ title: 'Q', kind: 'text' }] }],
        }),
      ).rejects.toThrow('not found');
    });

    it('keeps a custom service with no forms when a form is deleted', async () => {
      const a = await artist([0]);
      const { service } = await servicesService.createCustomService(
        a.userId,
        'Kept Service',
      );
      // Lip Blush has no forms left for this artist's set-up
      await users.updateOne(
        { userId: a.userId },
        { $push: { services: { id: 77, service: 'No forms' } } },
      );
      await forms.handleFilledFormSubmittedEvent(
        new FormTemplateDeletedEvent({ artistId: a.userId }),
      );
      const me = await users.findOne({ userId: a.userId });
      expect(me.services.map((s) => s.id)).toEqual([0, service.id]);
    });
  });

  describe('editing a form field by field', () => {
    it('saves each addition as a new version that keeps the earlier ones', async () => {
      const a = await artist([0]);
      const v1 = await forms.addNewDataInASection(
        a.userId,
        'brow-consent',
        's1',
        {
          line: 'full',
          title: 'Any allergies?',
          type: 'textfield',
          required: true,
          after: 'q1',
        },
      );
      expect(v1.id).toBe(`brow-consent-${a.userId}-1`);
      expect(v1.sections[0].data.map((d) => d.title)).toEqual([
        'Question',
        'Any allergies?',
      ]);

      // the next edit goes on the new version, so nothing is lost
      const v2 = await forms.addNewDataInASection(a.userId, v1.id, 's1', {
        line: 'full',
        title: 'Please read before signing.',
        type: 'paragraph',
        required: true,
        after: 'q1',
      });
      expect(v2.versionNumber).toBe(2);
      expect(v2.sections[0].data.map((d) => d.title)).toEqual([
        'Question',
        'Please read before signing.',
        'Any allergies?',
      ]);
      // stored as read-only text, the way clients' forms show it
      const paragraph = v2.sections[0].data[1];
      expect(paragraph.type).toBeUndefined();
      expect(paragraph.required).toBeUndefined();

      const forClients = await forms.getFormTemplatesForServices(a.userId, [0]);
      expect(
        forClients.find((f) => f.title === 'brow-consent').sections[0].data,
      ).toHaveLength(3);
    });

    it("keeps a paragraph read-only when the mobile app edits it with type 'paragraph'", async () => {
      const a = await artist([0]);
      const v1 = await forms.addNewDataInASection(
        a.userId,
        'lip-consent',
        's1',
        {
          line: 'full',
          title: 'Read me',
          after: 'q1',
        },
      );
      const paragraphId = v1.sections[0].data[1].id;
      const v2 = await forms.updateDataInASection(
        a.userId,
        v1.id,
        's1',
        paragraphId,
        { line: 'full', title: 'Read me, updated', type: 'paragraph' },
      );
      expect(v2.sections[0].data[1]).toEqual(
        expect.objectContaining({ id: paragraphId, title: 'Read me, updated' }),
      );
      expect(v2.sections[0].data[1].type).toBeUndefined();

      // a real question keeps its type
      const v3 = await forms.updateDataInASection(a.userId, v2.id, 's1', 'q1', {
        line: 'full',
        title: 'Question?',
        type: 'checkbox',
        required: true,
      });
      expect(v3.sections[0].data[0]).toMatchObject({
        type: 'checkbox',
        required: true,
      });
    });
  });

  describe('scanning a paper form', () => {
    const page = {
      buffer: Buffer.from('fake-jpeg'),
      mimetype: 'image/jpeg',
      size: 9,
    };
    const create = jest.fn();

    beforeEach(() => {
      create.mockReset();
      (scanner as unknown as { client: unknown }).client = {
        chat: { completions: { create } },
      };
    });

    const reply = (body: unknown) => ({
      choices: [{ message: { content: JSON.stringify(body) } }],
    });

    it('returns a draft to check, sending every page', async () => {
      const a = await artist();
      create.mockResolvedValue(
        reply({
          title: 'Brow Consent',
          type: 'consent',
          sections: [
            {
              title: 'Consent',
              fields: [{ title: 'I agree', kind: 'checkbox', required: true }],
            },
          ],
          notes: [],
        }),
      );

      const result = await scanner.scan(a.userId, [page, page]);
      expect(result.draft.title).toBe('Brow Consent');
      const sent = create.mock.calls[0][0];
      expect(sent.model).toBe('gpt-test');
      const images = sent.messages[1].content.filter(
        (c: { type: string }) => c.type === 'image_url',
      );
      expect(images).toHaveLength(2);
      expect(images[0].image_url.url).toMatch(/^data:image\/jpeg;base64,/);
    });

    it('rejects HEIC and too many pages before calling OpenAI', async () => {
      const a = await artist();
      await expect(
        scanner.scan(a.userId, [{ ...page, mimetype: 'image/heic' }]),
      ).rejects.toThrow('JPG or PNG');
      await expect(scanner.scan(a.userId, Array(7).fill(page))).rejects.toThrow(
        'up to 6 pages',
      );
      await expect(scanner.scan(a.userId, [])).rejects.toThrow('Add a photo');
      expect(create).not.toHaveBeenCalled();
    });

    it("doesn't count failed scans, and stops at the daily limit", async () => {
      const a = await artist();
      create.mockRejectedValueOnce(new Error('timeout'));
      await expect(scanner.scan(a.userId, [page])).rejects.toThrow(
        "couldn't read the photos",
      );
      create.mockResolvedValueOnce(reply({ sections: [] }));
      await expect(scanner.scan(a.userId, [page])).rejects.toThrow(
        "couldn't find a form",
      );
      expect((await users.findOne({ userId: a.userId })).formScanCount).toBe(0);

      await users.updateOne(
        { userId: a.userId },
        { formScanCount: DAILY_SCAN_LIMIT },
      );
      await expect(scanner.scan(a.userId, [page])).rejects.toThrow(
        `scanned ${DAILY_SCAN_LIMIT} forms today`,
      );

      // a new day starts over
      await users.updateOne(
        { userId: a.userId },
        { formScanDay: '2000-01-01' },
      );
      create.mockResolvedValueOnce(
        reply({
          sections: [{ title: 'S', fields: [{ title: 'Q', kind: 'text' }] }],
        }),
      );
      await expect(scanner.scan(a.userId, [page])).resolves.toBeTruthy();
    });

    it('says so when OpenAI is not set up', async () => {
      (scanner as unknown as { client: unknown }).client = null;
      expect(scanner.enabled).toBe(false);
      await expect(scanner.scan('artist-x', [page])).rejects.toThrow(
        'not available',
      );
    });
  });
});
