import { NoteKind } from 'src/enums';
import { ClientNotesLogService, htmlToText } from './client-notes-log.service';
import { renderCareEmail } from './email';

describe('htmlToText', () => {
  it('keeps the readable text of an email, as lines and bullets', () => {
    const html = renderCareEmail(
      {
        subject: 'Aftercare',
        intro: 'Hi Jane, thanks for coming in & trusting us.',
        sections: [
          { heading: 'First 7 days', items: ['Keep it dry', "Don't pick"] },
        ],
        closing: 'Reply with questions.',
      },
      'Brow Studio',
    );

    expect(htmlToText(html)).toBe(
      [
        'Hi Jane, thanks for coming in & trusting us.',
        '',
        'First 7 days',
        '',
        '- Keep it dry',
        "- Don't pick",
        '',
        'Reply with questions.',
        '',
        'Warmly,',
        'Brow Studio',
      ].join('\n'),
    );
  });

  it('drops links, so no-login tokens never end up in notes', () => {
    expect(
      htmlToText(
        '<p><a href="https://x.example/#/form-link/SECRET">Fill out forms</a></p>',
      ),
    ).toBe('Fill out forms');
  });
});

describe('ClientNotesLogService', () => {
  it('adds an email note to the top of the client notes, tied to the appointment', async () => {
    const customerModel = { updateOne: jest.fn(async () => ({})) };
    const log = new ClientNotesLogService(customerModel as any);

    await log.logEmail({
      artistId: 'artist-1',
      customerId: 'cust-1',
      appointmentId: 'appt-1',
      to: 'jane@example.com',
      subject: 'Aftercare for your Microblading',
      html: '<p>Keep it dry</p>',
      messageType: 'aftercare',
    });

    const [filter, update] = customerModel.updateOne.mock.calls[0] as any[];
    expect(filter).toEqual({ id: 'cust-1' });
    expect(update.$push.notes.$position).toBe(0);
    expect(update.$push.notes.$each[0]).toMatchObject({
      kind: NoteKind.EMAIL,
      artistId: 'artist-1',
      appointmentId: 'appt-1',
      subject: 'Aftercare for your Microblading',
      messageType: 'aftercare',
      note: 'Email sent to jane@example.com\nSubject: Aftercare for your Microblading\n\nKeep it dry',
    });
  });

  it('never fails the send when the note cannot be written', async () => {
    const customerModel = {
      updateOne: jest.fn(async () => {
        throw new Error('db down');
      }),
    };
    const log = new ClientNotesLogService(customerModel as any);
    (log as any).logger = { error: jest.fn() };

    await expect(
      log.logClientPhoto({
        artistId: 'artist-1',
        customerId: 'cust-1',
        appointmentId: 'appt-1',
        imageUrl: 'https://storage.example.com/p.jpg',
        clientName: 'Jane Doe',
      }),
    ).resolves.toBeUndefined();
  });

  it('logs a scheduled email, and removes it by its message id', async () => {
    const customerModel = { updateOne: jest.fn(async () => ({})) };
    const log = new ClientNotesLogService(customerModel as any);
    const sendAt = new Date('2026-12-03T20:00:00.000Z');

    await log.logScheduled({
      artistId: 'artist-1',
      customerId: 'cust-1',
      appointmentId: 'appt-1',
      messageId: 'msg-1',
      to: 'jane@example.com',
      subject: 'Checking in',
      text: 'Hi Jane',
      messageType: 'healing-check-in',
      sendAt,
    });
    const [, update] = customerModel.updateOne.mock.calls[0] as any[];
    expect(update.$push.notes.$each[0]).toMatchObject({
      kind: NoteKind.SCHEDULED_EMAIL,
      messageId: 'msg-1',
      sendAt,
      note: 'Email to jane@example.com\nSubject: Checking in\n\nHi Jane',
    });

    await log.removeScheduled('cust-1', 'msg-1');
    expect(customerModel.updateOne).toHaveBeenLastCalledWith(
      { id: 'cust-1' },
      {
        $pull: {
          notes: { kind: NoteKind.SCHEDULED_EMAIL, messageId: 'msg-1' },
        },
      },
    );
  });
});
