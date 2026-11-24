import {
  BadRequestException,
  ForbiddenException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import { FilledFormStatus } from 'src/enums';
import {
  FORM_LINK_TTL_MS,
  FormLinksService,
  hashFormLinkToken,
} from './form-links.service';
import { FormLinkIssuer } from './form-link-issuer.service';

const TOKEN = 'test-token';

const subscribedArtist = () => ({
  userId: 'artist-1',
  businessName: 'Luxe Beauty',
  // an old logo still stored on the account is never sent to clients
  logoUrl: 'https://logo',
  stripeSubscriptionActive: true,
});

const makeAppointment = (overrides: Record<string, unknown> = {}) => ({
  id: 'appt-1',
  artistId: 'artist-1',
  customerId: 'cust-1',
  date: new Date('2026-12-01'),
  signed: false,
  deleted: false,
  serviceDetails: [{ id: 1, service: 'Microblading' }],
  populate: jest.fn().mockResolvedValue(undefined),
  ...overrides,
});

const makeLink = (overrides: Record<string, unknown> = {}) => ({
  id: 'link-1',
  tokenHash: hashFormLinkToken(TOKEN),
  appointmentId: 'appt-1',
  artistId: 'artist-1',
  customerId: 'cust-1',
  expiresAt: new Date(Date.now() + 60_000),
  save: jest.fn().mockResolvedValue(undefined),
  ...overrides,
});

function setup(
  state: {
    link?: any;
    appointment?: any;
    artist?: any;
    customer?: any;
    filledForms?: any[];
    forms?: any[];
  } = {},
) {
  const link = state.link === undefined ? makeLink() : state.link;
  const appointment =
    state.appointment === undefined ? makeAppointment() : state.appointment;
  const artist = state.artist === undefined ? subscribedArtist() : state.artist;

  const formLinkModel = {
    findOne: jest.fn().mockResolvedValue(link),
    create: jest.fn().mockResolvedValue(undefined),
  };
  const appointmentModel = {
    findOne: jest.fn().mockResolvedValue(appointment),
  };
  const userModel = { findOne: jest.fn().mockResolvedValue(artist) };
  const customerModel = {
    findOne: jest.fn().mockResolvedValue(
      state.customer ?? {
        name: 'Ada Lovelace',
        info: {
          client_name: 'Ada Lovelace',
          date_of_birth: '1990-01-01',
          occupation: 'Engineer',
        },
      },
    ),
  };
  const filledFormModel = {
    find: jest.fn(() => ({
      select: jest.fn().mockResolvedValue(state.filledForms ?? []),
    })),
  };
  const formsService = {
    getFormTemplatesForAppointment: jest.fn().mockResolvedValue({
      forms: state.forms ?? [{ id: 'form-a' }, { id: 'form-b' }],
    }),
  };
  const filledFormsService = {
    submitForm: jest
      .fn()
      .mockResolvedValue({ status: FilledFormStatus.COMPLETED }),
  };
  const firebaseService = {
    uploadFile: jest.fn().mockResolvedValue('https://storage/image.png'),
  };
  const config = {
    get: jest.fn(() => 'https://business.pmuforms.com/'),
  };

  const service = new FormLinksService(
    formLinkModel as any,
    appointmentModel as any,
    userModel as any,
    customerModel as any,
    filledFormModel as any,
    formsService as any,
    filledFormsService as any,
    firebaseService as any,
    new FormLinkIssuer(formLinkModel as any, config as any),
  );

  return {
    service,
    formLinkModel,
    appointmentModel,
    filledFormsService,
    firebaseService,
    link,
  };
}

describe('FormLinksService.createLink', () => {
  it('creates a 24 hour link and stores only the token hash', async () => {
    const { service, formLinkModel, appointmentModel } = setup();
    const before = Date.now();

    const { url, expiresAt } = await service.createLink(
      subscribedArtist() as any,
      'appt-1',
    );

    expect(appointmentModel.findOne).toHaveBeenCalledWith({
      id: 'appt-1',
      artistId: 'artist-1',
      deleted: { $ne: true },
    });

    const match = url.match(
      /^https:\/\/business\.pmuforms\.com\/#\/form-link\/([A-Za-z0-9_-]+)$/,
    );
    expect(match).not.toBeNull();
    const token = match![1];

    const stored = formLinkModel.create.mock.calls[0][0];
    expect(stored.tokenHash).toBe(hashFormLinkToken(token));
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(stored.customerId).toBe('cust-1');
    expect(expiresAt.getTime()).toBeGreaterThanOrEqual(
      before + FORM_LINK_TTL_MS,
    );
    expect(expiresAt.getTime()).toBeLessThanOrEqual(
      Date.now() + FORM_LINK_TTL_MS,
    );
  });

  it("refuses another artist's appointment", async () => {
    const { service } = setup({ appointment: null });

    await expect(
      service.createLink(subscribedArtist() as any, 'appt-1'),
    ).rejects.toThrow(NotFoundException);
  });

  it('refuses signed appointments', async () => {
    const { service } = setup({
      appointment: makeAppointment({ signed: true }),
    });

    await expect(
      service.createLink(subscribedArtist() as any, 'appt-1'),
    ).rejects.toThrow(BadRequestException);
  });

  it('requires an active subscription', async () => {
    const { service, formLinkModel } = setup();

    await expect(
      service.createLink(
        { ...subscribedArtist(), stripeSubscriptionActive: false } as any,
        'appt-1',
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(formLinkModel.create).not.toHaveBeenCalled();
  });
});

describe('FormLinksService link checks', () => {
  it('looks links up by hash and rejects unknown tokens', async () => {
    const { service, formLinkModel } = setup({ link: null });

    await expect(service.getSession('nope')).rejects.toThrow(NotFoundException);
    expect(formLinkModel.findOne).toHaveBeenCalledWith({
      tokenHash: hashFormLinkToken('nope'),
    });
  });

  it('rejects expired links', async () => {
    const { service } = setup({
      link: makeLink({ expiresAt: new Date(Date.now() - 1) }),
    });

    await expect(service.getSession(TOKEN)).rejects.toThrow(GoneException);
  });

  it('rejects links to deleted appointments', async () => {
    const { service } = setup({
      appointment: makeAppointment({ deleted: true }),
    });

    await expect(service.getSession(TOKEN)).rejects.toThrow(GoneException);
  });

  it('rejects links when the artist is no longer subscribed', async () => {
    const { service } = setup({
      artist: { ...subscribedArtist(), stripeSubscriptionActive: false },
    });

    await expect(service.getSession(TOKEN)).rejects.toThrow(ForbiddenException);
  });
});

describe('FormLinksService.getSession', () => {
  it('returns forms and progress but never submitted answers', async () => {
    const { service } = setup({
      filledForms: [
        { formTemplateId: 'form-a', status: FilledFormStatus.COMPLETED },
        { formTemplateId: 'form-b', status: FilledFormStatus.INCOMPLETE },
      ],
    });

    const session = await service.getSession(TOKEN);

    expect(session.completedFormIds).toEqual(['form-a']);
    expect(session.forms.map((f: any) => f.id)).toEqual(['form-a', 'form-b']);
    expect(session.business).toEqual({ name: 'Luxe Beauty' });
    expect(session.appointment.services).toEqual(['Microblading']);
    // only the details used to pre-fill client information
    expect(session.client.info).toEqual({
      client_name: 'Ada Lovelace',
      date_of_birth: '1990-01-01',
    });
    expect(JSON.stringify(session)).not.toContain('"data"');
  });
});

describe('FormLinksService.submitForm', () => {
  it('submits as the linked client and records the link', async () => {
    const { service, filledFormsService } = setup();

    const result = await service.submitForm(TOKEN, 'form-a', { q1: 'yes' });

    expect(filledFormsService.submitForm).toHaveBeenCalledWith(
      'appt-1',
      'cust-1',
      'form-a',
      { q1: 'yes' },
      { formLinkId: 'link-1' },
    );
    expect(result).toEqual({ formTemplateId: 'form-a', completed: true });
  });

  it('rejects forms that are not part of the appointment', async () => {
    const { service, filledFormsService } = setup();

    await expect(service.submitForm(TOKEN, 'other-form', {})).rejects.toThrow(
      NotFoundException,
    );
    expect(filledFormsService.submitForm).not.toHaveBeenCalled();
  });

  it('does not let a link overwrite a completed form', async () => {
    const { service, filledFormsService } = setup({
      filledForms: [
        { formTemplateId: 'form-a', status: FilledFormStatus.COMPLETED },
      ],
    });

    await expect(service.submitForm(TOKEN, 'form-a', {})).rejects.toThrow(
      BadRequestException,
    );
    expect(filledFormsService.submitForm).not.toHaveBeenCalled();
  });
});

describe('FormLinksService.uploadImage', () => {
  it('uploads images under the linked client', async () => {
    const { service, firebaseService } = setup();

    const result = await service.uploadImage(TOKEN, {
      buffer: Buffer.from('img'),
      mimetype: 'image/png',
      size: 3,
    });

    expect(result).toEqual({ url: 'https://storage/image.png' });
    const { path, contentType } = firebaseService.uploadFile.mock.calls[0][0];
    expect(path).toMatch(/^images\/cust-1\/[0-9a-f-]+\.png$/);
    expect(contentType).toBe('image/png');
  });

  it('rejects non-images', async () => {
    const { service, firebaseService } = setup();

    await expect(
      service.uploadImage(TOKEN, {
        buffer: Buffer.from('x'),
        mimetype: 'application/pdf',
        size: 1,
      }),
    ).rejects.toThrow(BadRequestException);
    expect(firebaseService.uploadFile).not.toHaveBeenCalled();
  });
});
