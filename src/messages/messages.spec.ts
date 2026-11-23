import { ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { AppConfigService } from 'src/config/config.service';
import { parseTrustProxy, THROTTLERS } from 'src/config/throttle';
import { UserRole } from 'src/enums';
import {
  SITEVERIFY_URL,
  TurnstileService,
} from 'src/turnstile/turnstile.service';
import { UtilsService } from 'src/utils/utils.service';
import { MessagesController } from './messages.controller';
import { MessagesService } from './messages.service';

/**
 * These tests send real HTTP requests through the same pipeline production
 * uses (validation pipe, rate limiter, controller, service), as a script
 * calling the API directly would. Only Cloudflare, MongoDB and SMTP are fakes.
 */

// each test boots a Nest app; slow when other suites run alongside
jest.setTimeout(30_000);

const JWT_SECRET = 'test-jwt-secret';
const SECRET = 'turnstile-secret';

const baseConfig = {
  JWT_SECRET,
  CONTACT_US_EMAIL: 'inbox@example.test',
  CLIENT_BASE_URL: 'https://clients.example.test',
  TURNSTILE_SECRET_KEY: SECRET,
  TURNSTILE_ALLOWED_HOSTNAMES: undefined as string | undefined,
  CONTACT_TURNSTILE_MODE: 'required',
};

const valid = {
  firstName: 'Jane',
  email: 'jane@example.com',
  subject: 'Booking question',
  message: 'Can I change my appointment to next week?',
  turnstileToken: 'token-from-widget',
};

/** The same submission without a Turnstile token. */
const noToken: Partial<typeof valid> = { ...valid };
delete noToken.turnstileToken;

/** What Siteverify returns for a token that passed on our site. */
const passed = (over: Record<string, unknown> = {}) => ({
  success: true,
  challenge_ts: '2026-11-22T10:00:00.000Z',
  hostname: 'clients.example.test',
  action: 'contact',
  'error-codes': [],
  ...over,
});

const failed = (...codes: string[]) => ({
  success: false,
  'error-codes': codes,
});

describe('Contact form (POST /api/messages)', () => {
  let app: NestExpressApplication;
  let fetchMock: jest.SpyInstance;
  let messageModel: { create: jest.Mock };
  let userModel: { exists: jest.Mock };
  let utils: { sendEmail: jest.Mock };
  let config: Record<string, string | undefined>;

  const start = async (overrides: Partial<typeof baseConfig> = {}) => {
    config = { ...baseConfig, ...overrides };
    messageModel = {
      create: jest.fn(async (doc) => ({ _id: 'message-1', ...doc })),
    };
    userModel = { exists: jest.fn().mockResolvedValue(null) };
    utils = { sendEmail: jest.fn() };

    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot({ throttlers: THROTTLERS })],
      controllers: [MessagesController],
      providers: [
        MessagesService,
        TurnstileService,
        { provide: JwtService, useValue: new JwtService({}) },
        {
          provide: AppConfigService,
          useValue: { get: (key: string) => config[key] },
        },
        { provide: UtilsService, useValue: utils },
        { provide: getModelToken('messages'), useValue: messageModel },
        { provide: getModelToken('users'), useValue: userModel },
      ],
    }).compile();

    app = moduleRef.createNestApplication<NestExpressApplication>({
      logger: false,
    });
    // as in main.ts
    app.set('trust proxy', parseTrustProxy('1'));
    app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
    await app.init();
  };

  const siteverify = (...bodies: object[]) => {
    for (const body of bodies) {
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify(body), { status: 200 }),
      );
    }
  };

  const send = (body: object, ip = '203.0.113.10') =>
    request(app.getHttpServer())
      .post('/api/messages')
      .set('X-Forwarded-For', ip)
      .send(body);

  const nothingSent = () => {
    expect(messageModel.create).not.toHaveBeenCalled();
    expect(utils.sendEmail).not.toHaveBeenCalled();
  };

  beforeEach(async () => {
    fetchMock = jest.spyOn(global, 'fetch');
    await start();
  });

  afterEach(async () => {
    fetchMock.mockRestore();
    await app.close();
  });

  it('accepts a valid submission, then saves it and emails support', async () => {
    siteverify(passed());

    const res = await send(valid).expect(201);

    expect(res.body.message).toMatchObject({
      email: 'jane@example.com',
      firstName: 'Jane',
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(SITEVERIFY_URL);
    const sent = new URLSearchParams(init.body as URLSearchParams);
    expect(sent.get('secret')).toBe(SECRET);
    expect(sent.get('response')).toBe('token-from-widget');
    expect(sent.get('remoteip')).toBe('203.0.113.10');

    // only the four contact fields are stored; the token isn't
    expect(messageModel.create).toHaveBeenCalledWith({
      email: 'jane@example.com',
      firstName: 'Jane',
      subject: 'Booking question',
      message: 'Can I change my appointment to next week?',
    });
    expect(utils.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'inbox@example.test',
        replyTo: 'jane@example.com',
        subject: 'Booking question',
      }),
    );
  });

  it('trims input before validating and saving it', async () => {
    siteverify(passed());
    await send({
      ...valid,
      firstName: '  Jane  ',
      email: ' jane@example.com ',
      subject: ' Booking\r\nquestion ',
    }).expect(201);
    expect(messageModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        firstName: 'Jane',
        email: 'jane@example.com',
        subject: 'Booking question',
      }),
    );
  });

  describe('Turnstile', () => {
    it('rejects a request with no token without calling Cloudflare', async () => {
      const res = await send(noToken).expect(400);
      expect(res.body).toMatchObject({ code: 'turnstile_required' });
      expect(fetchMock).not.toHaveBeenCalled();
      nothingSent();
    });

    it('rejects a token Cloudflare says is invalid', async () => {
      siteverify(failed('invalid-input-response'));
      const res = await send(valid).expect(400);
      expect(res.body).toMatchObject({ code: 'turnstile_invalid' });
      nothingSent();
    });

    it('rejects an expired token, and a token that was already used once', async () => {
      siteverify(passed(), failed('timeout-or-duplicate'));
      await send(valid).expect(201);
      // same token again: Cloudflare redeems each token only once
      const res = await send(valid).expect(400);
      expect(res.body).toMatchObject({
        code: 'turnstile_expired',
        message: 'The verification check expired. Please complete it again.',
      });
      expect(utils.sendEmail).toHaveBeenCalledTimes(1);
    });

    it('rejects a token issued on another website', async () => {
      siteverify(passed({ hostname: 'spam-site.example' }));
      const res = await send(valid).expect(400);
      expect(res.body).toMatchObject({ code: 'turnstile_invalid' });
      nothingSent();
    });

    it('rejects a token issued for a different form', async () => {
      siteverify(passed({ action: 'login' }));
      await send(valid).expect(400);
      nothingSent();
    });

    it('accepts hostnames listed in TURNSTILE_ALLOWED_HOSTNAMES', async () => {
      await app.close();
      await start({
        TURNSTILE_ALLOWED_HOSTNAMES: 'clients.example.test, www.example.test',
      });
      siteverify(passed({ hostname: 'www.example.test' }));
      await send(valid).expect(201);
    });

    it('fails closed when Cloudflare cannot be reached', async () => {
      fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
      const res = await send(valid).expect(503);
      expect(res.body).toMatchObject({ code: 'turnstile_unavailable' });
      nothingSent();
    });

    it('fails closed when the secret key is wrong', async () => {
      siteverify(failed('invalid-input-secret'));
      await send(valid).expect(503);
      nothingSent();
    });

    it('rejects an absurdly long token without calling Cloudflare', async () => {
      await send({ ...valid, turnstileToken: 'x'.repeat(5000) }).expect(400);
      expect(fetchMock).not.toHaveBeenCalled();
      nothingSent();
    });

    it('in monitor mode, allows a missing token but still rejects a bad one', async () => {
      await app.close();
      await start({ CONTACT_TURNSTILE_MODE: 'monitor' });
      await send(noToken).expect(201);

      siteverify(failed('invalid-input-response'));
      await send(valid).expect(400);
      expect(utils.sendEmail).toHaveBeenCalledTimes(1);
    });

    it('skips the check when no secret is configured (local development)', async () => {
      await app.close();
      await start({ TURNSTILE_SECRET_KEY: undefined });
      await send(noToken).expect(201);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('signed-in senders', () => {
    const jwt = new JwtService({});
    const bearer = async (payload: object, secret = JWT_SECRET) =>
      `Bearer ${await jwt.signAsync(payload, { secret })}`;

    it('lets a signed-in artist (artist web and mobile apps) send without a challenge', async () => {
      userModel.exists.mockResolvedValue({ _id: 'u1' });
      await send(noToken)
        .set(
          'Authorization',
          await bearer({ sub: 'artist-1', role: UserRole.ARTIST }),
        )
        .expect(201);
      expect(userModel.exists).toHaveBeenCalledWith({ userId: 'artist-1' });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('still challenges customers, deleted artists and forged tokens', async () => {
      userModel.exists.mockResolvedValue({ _id: 'c1' });
      await send(noToken)
        .set(
          'Authorization',
          await bearer({ sub: 'c1', role: UserRole.CUSTOMER }),
        )
        .expect(400);

      userModel.exists.mockResolvedValue(null);
      await send(noToken)
        .set(
          'Authorization',
          await bearer({ sub: 'gone', role: UserRole.ARTIST }),
        )
        .expect(400);

      userModel.exists.mockResolvedValue({ _id: 'u1' });
      await send(noToken)
        .set(
          'Authorization',
          await bearer(
            { sub: 'artist-1', role: UserRole.ARTIST },
            'wrong-secret',
          ),
        )
        .expect(400);

      nothingSent();
    });
  });

  describe('honeypot', () => {
    it('rejects a submission with the hidden field filled in', async () => {
      const res = await send({
        ...valid,
        website: 'https://cheap-pills.example',
      }).expect(400);
      expect(res.body).toMatchObject({ code: 'rejected' });
      // rejected before spending a Turnstile verification
      expect(fetchMock).not.toHaveBeenCalled();
      nothingSent();
    });

    it('ignores an empty honeypot', async () => {
      siteverify(passed());
      await send({ ...valid, website: '' }).expect(201);
    });

    it('is not the only protection: an empty honeypot still needs a token', async () => {
      await send({ ...noToken, website: '' }).expect(400);
      nothingSent();
    });
  });

  describe('rate limit', () => {
    it('allows 5 submissions per IP per 10 minutes', async () => {
      siteverify(...Array.from({ length: 5 }, () => passed()));
      for (let i = 0; i < 5; i++) await send(valid).expect(201);

      await send(valid).expect(429);
      expect(utils.sendEmail).toHaveBeenCalledTimes(5);
      expect(fetchMock).toHaveBeenCalledTimes(5);
    });

    it('counts rejected attempts too', async () => {
      for (let i = 0; i < 5; i++)
        await send({ ...valid, email: 'nope' }).expect(400);
      await send(valid).expect(429);
      nothingSent();
    });

    it('limits each client separately behind the proxy', async () => {
      siteverify(...Array.from({ length: 6 }, () => passed()));
      for (let i = 0; i < 5; i++) await send(valid, '198.51.100.1').expect(201);
      await send(valid, '198.51.100.1').expect(429);
      await send(valid, '198.51.100.2').expect(201);
    });
  });

  describe('validation', () => {
    const expectInvalid = async (body: object, text: string) => {
      const res = await send(body).expect(400);
      expect(JSON.stringify(res.body.message)).toContain(text);
      expect(fetchMock).not.toHaveBeenCalled();
      nothingSent();
    };

    it('rejects a malformed email address', () =>
      expectInvalid(
        { ...valid, email: 'jane@' },
        'Enter a valid email address',
      ));

    it('rejects an empty message, including one that is only spaces', async () => {
      await expectInvalid({ ...valid, message: '' }, 'Message is required');
      await expectInvalid(
        { ...valid, message: '     \n  ' },
        'Message is required',
      );
    });

    it('rejects a message that is too short or too long', async () => {
      await expectInvalid(
        { ...valid, message: 'hi' },
        'at least 10 characters',
      );
      await expectInvalid(
        { ...valid, message: 'a'.repeat(5001) },
        'at most 5000 characters',
      );
    });

    it('rejects missing and overlong names and subjects', async () => {
      await expectInvalid({ ...valid, firstName: '   ' }, 'Name is required');
      await expectInvalid(
        { ...valid, firstName: 'J'.repeat(101) },
        'at most 100 characters',
      );
      await expectInvalid({ ...valid, subject: 'x' }, 'at least 2 characters');
      await expectInvalid(
        { ...valid, subject: 's'.repeat(151) },
        'at most 150 characters',
      );
    });

    it('rejects values that are not text', () =>
      expectInvalid({ ...valid, message: { $gt: '' } }, 'message'));
  });

  describe('requests that bypass the website', () => {
    it('rejects names carrying links or markup', async () => {
      for (const firstName of [
        '<script>x</script>',
        'Buy now http://spam.example',
        'www.spam.example',
      ]) {
        const res = await send({ ...valid, firstName }).expect(400);
        expect(JSON.stringify(res.body.message)).toContain('links or < >');
      }
      nothingSent();
    });

    it('escapes HTML in the notification email', async () => {
      siteverify(passed());
      await send({
        ...valid,
        subject: 'Hi <b>there</b>',
        message: '<img src=x onerror=alert(1)>\nSecond line & more',
      }).expect(201);

      const html: string = utils.sendEmail.mock.calls[0][0].message;
      expect(html).not.toContain('<img');
      expect(html).not.toContain('<b>');
      expect(html).toContain(
        '&lt;img src=x onerror=alert(1)&gt;<br />Second line &amp; more',
      );
      expect(html).toContain('Hi &lt;b&gt;there&lt;/b&gt;');
    });

    it('drops fields the form never sends', async () => {
      siteverify(passed());
      await send({ ...valid, isAdmin: true, _id: 'abc' }).expect(201);
      expect(messageModel.create.mock.calls[0][0]).not.toHaveProperty(
        'isAdmin',
      );
      expect(messageModel.create.mock.calls[0][0]).not.toHaveProperty('_id');
    });

    it('applies the same checks to form-encoded posts', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/messages')
        .type('form')
        .send({
          firstName: 'Bot',
          email: 'bot@example.com',
          subject: 'Hello',
          message: 'random string qwertyuiop',
        })
        .expect(400);
      expect(res.body).toMatchObject({ code: 'turnstile_required' });
      nothingSent();
    });
  });
});

describe('TRUST_PROXY parsing', () => {
  it.each([
    [undefined, undefined],
    ['', undefined],
    ['1', 1],
    ['true', true],
    ['false', false],
    ['loopback', ['loopback']],
    ['loopback, 10.0.0.0/8', ['loopback', '10.0.0.0/8']],
  ])('%p -> %p', (input, expected) => {
    expect(parseTrustProxy(input)).toEqual(expected);
  });
});
