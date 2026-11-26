import nodemailer from 'nodemailer';
import { UtilsService } from './utils.service';

jest.mock('nodemailer', () => ({
  __esModule: true,
  default: { createTransport: jest.fn() },
}));

const sendMail = jest.fn(async () => ({}));
const createTransport = nodemailer.createTransport as jest.Mock;

const utilsWith = (env: Record<string, string | undefined>) =>
  new UtilsService(
    null as never,
    { get: (key: string) => env[key] } as never,
    null as never,
  );

const base = {
  SMTP_HOST: 'smtp.hostinger.com',
  SMTP_PORT: '465',
  SMTP_USERNAME: 'admin@pmuforms.com',
  SMTP_PASSWORD: 'admin-pass',
  CONTACT_US_EMAIL: 'contact@pmuforms.com',
};
const email = { to: 'artist@x.com', subject: 'Hi', message: '<p>Hi</p>' };

beforeEach(() => {
  jest.clearAllMocks();
  createTransport.mockReturnValue({ sendMail });
});

describe('which address an email is sent from', () => {
  it('sends artist emails from contact@ with its own login', async () => {
    const utils = utilsWith({ ...base, CONTACT_SMTP_PASSWORD: 'contact-pass' });
    await utils.sendEmailOrThrow({ ...email, account: 'contact' });

    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: { user: 'contact@pmuforms.com', pass: 'contact-pass' },
      }),
    );
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ from: '"PMUForms" <contact@pmuforms.com>' }),
    );
  });

  it('falls back to the usual address until the contact@ password is set', async () => {
    const utils = utilsWith(base);
    await utils.sendEmailOrThrow({ ...email, account: 'contact' });

    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: { user: 'admin@pmuforms.com', pass: 'admin-pass' },
      }),
    );
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ from: '"PMUForms" <admin@pmuforms.com>' }),
    );
  });

  it('leaves every other email on the usual address', async () => {
    const utils = utilsWith({ ...base, CONTACT_SMTP_PASSWORD: 'contact-pass' });
    await utils.sendEmailOrThrow(email);

    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ from: '"PMUForms" <admin@pmuforms.com>' }),
    );
  });
});
