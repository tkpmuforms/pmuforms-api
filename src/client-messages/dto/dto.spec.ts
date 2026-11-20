import { ValidationPipe } from '@nestjs/common';
import { CareKindQueryDto, CompleteAppointmentDto } from '.';

// same options as main.ts
const pipe = new ValidationPipe({ whitelist: true });
const parse = (query: Record<string, unknown>) =>
  pipe.transform(query, { type: 'query', metatype: CareKindQueryDto });

describe('CareKindQueryDto through the global ValidationPipe', () => {
  it.each([
    ['1', true],
    ['true', true],
    ['0', false],
  ])('ai=%s becomes %s', async (ai, expected) => {
    await expect(parse({ type: 'pre-care', ai })).resolves.toMatchObject({
      ai: expected,
    });
  });

  it('leaves ai out when not given, so the kind picks the default', async () => {
    const out = await parse({ type: 'aftercare' });
    expect(out.ai).toBeUndefined();
  });
});

describe('CompleteAppointmentDto', () => {
  const parseBody = (body: Record<string, unknown>) =>
    pipe.transform(body, { type: 'body', metatype: CompleteAppointmentDto });

  it('accepts a healing check-in to schedule with it', async () => {
    const out = await parseBody({
      sendAftercare: false,
      checkIn: {
        amount: 2,
        unit: 'weeks',
        requestPhoto: false,
        subject: 'Checking in',
        message: 'Hi!',
      },
    });
    expect(out.checkIn).toMatchObject({ amount: 2, unit: 'weeks' });
  });

  it('rejects a check-in in any unit but days, weeks or months', async () => {
    await expect(
      parseBody({
        sendAftercare: false,
        checkIn: {
          amount: 2,
          unit: 'hours',
          requestPhoto: false,
          subject: 'Checking in',
          message: 'Hi!',
        },
      }),
    ).rejects.toThrow();
  });
});
