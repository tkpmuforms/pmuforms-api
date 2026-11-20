import { Injectable, Logger } from '@nestjs/common';
import OpenAI from 'openai';
import { z } from 'zod';
import { AppConfigService } from 'src/config/config.service';
import { CareContent, careContentSchema } from './care-content';

export type CareKind = 'pre-care' | 'aftercare';

const preCareDraftSchema = z.object({
  title: z.string().trim().min(1).max(120),
  sections: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(120),
        items: z.array(z.string().trim().min(1).max(400)).min(1).max(15),
      }),
    )
    .min(1)
    .max(8),
});

export type PreCareDraft = z.infer<typeof preCareDraftSchema>;

export const checkInDraftSchema = z.object({
  subject: z.string().trim().min(1).max(200),
  message: z.string().trim().min(1).max(3000),
});

export type CheckInDraft = z.infer<typeof checkInDraftSchema>;

const SAFETY_RULES = `
- You write for a permanent makeup (PMU) studio: microblading, powder/ombre brows, lip blush, eyeliner and similar.
- Plain, warm, second-person language a client can follow at a glance. No medical diagnosis, no promises about results.
- Never recommend stopping a prescribed medication; say to ask their doctor before stopping any prescribed blood thinner or medication.
- No markdown, no emoji, no HTML.`;

/**
 * OpenAI-backed writing for client care emails and pre-care form drafts.
 * Every method returns null when OpenAI is not configured or the reply is
 * unusable, so callers always have a non-AI fallback.
 */
@Injectable()
export class AiComposerService {
  private readonly logger = new Logger(AiComposerService.name);
  private readonly client: OpenAI | null;

  constructor(private readonly config: AppConfigService) {
    const apiKey = this.config.get('OPENAI_API_KEY');
    this.client = apiKey ? new OpenAI({ apiKey, timeout: 45_000 }) : null;
  }

  get enabled() {
    return !!this.client;
  }

  /**
   * Turns the artist's own care / pre-care form text into a friendly email.
   * With no form text it writes standard guidance for the services, which
   * the artist reviews before it is sent.
   */
  async composeCareEmail(params: {
    kind: CareKind;
    services: string[];
    formText: string;
    clientFirstName?: string;
    businessName?: string;
  }): Promise<CareContent | null> {
    const when =
      params.kind === 'pre-care'
        ? 'a few days BEFORE their appointment, so they arrive ready and do not lose the slot (e.g. no alcohol, caffeine or blood thinners, no waxing, tanning or retinol near the area)'
        : 'right AFTER their procedure, so they leave knowing exactly how to care for the treated area while it heals';

    const source = params.formText.trim()
      ? `Use ONLY the instructions in the artist's form below. You may reorder, group, shorten and reword them for clarity, but do not add new instructions or change any timeframe.\n\nARTIST'S FORM:\n"""\n${params.formText.slice(0, 12_000)}\n"""`
      : `The artist has no ${params.kind} form for these services, so write standard, conservative ${params.kind} guidance for them. The artist will review it before it is sent.`;

    const system = `You write ${params.kind} instruction emails that a PMU artist sends to a client ${when}.${SAFETY_RULES}
Reply with JSON only: {"subject": string, "intro": string, "sections": [{"heading": string, "items": string[]}], "closing": string}.
- subject: short, includes the service name.
- intro: 1-2 sentences${params.clientFirstName ? `, greeting ${params.clientFirstName} by first name` : ''}.
- sections: 2-6 groups (e.g. "Avoid", "Do", "Day of your appointment", "First 7 days"); each item is one short instruction.
- closing: 1-2 sentences inviting them to reply with questions. No sign-off or name; the email adds "Warmly, ${params.businessName ?? 'the studio'}" itself.`;

    const user = `Services: ${params.services.join(', ') || 'permanent makeup'}\n\n${source}`;

    return this.completeJson(system, user, careContentSchema);
  }

  /**
   * A short healing check-in from the artist, written for how far along the
   * healing will be when it is sent.
   */
  async composeCheckIn(params: {
    services: string[];
    daysSinceProcedure: number | null;
    requestPhoto: boolean;
    clientFirstName?: string;
    businessName?: string;
  }): Promise<CheckInDraft | null> {
    const stage =
      params.daysSinceProcedure === null
        ? 'The procedure date is unknown; keep healing advice general.'
        : `It will be about ${params.daysSinceProcedure} day(s) since the procedure when this is read. Only mention advice that fits that stage of healing (e.g. no picking or scratching and keeping it dry in the first 7-10 days; fading or patchiness is normal before a touch-up later on).`;

    const system = `You write a short, warm healing check-in that a PMU artist emails a client after their procedure.${SAFETY_RULES}
Reply with JSON only: {"subject": string, "message": string}.
- subject: short and friendly, mentions the service.
- message: 60-140 words in 2-4 short paragraphs separated by a blank line${params.clientFirstName ? `, greeting ${params.clientFirstName} by first name` : ''}. Ask how the healing is going and invite them to reply with any questions.
- ${params.requestPhoto ? 'Ask them to share a photo of how it is healing using the button below the message (do not include a link yourself).' : 'Do not ask for a photo.'}
- No sign-off or name at the end; the email adds "Warmly, ${params.businessName ?? 'the studio'}" itself.`;

    const user = `Services: ${params.services.join(', ') || 'permanent makeup'}
${stage}`;

    return this.completeJson(system, user, checkInDraftSchema);
  }

  /** A pre-care form for one service, optionally informed by its aftercare. */
  async draftPreCareTemplate(params: {
    service: string;
    aftercareText?: string;
  }): Promise<PreCareDraft | null> {
    const system = `You draft the pre-care instructions form a PMU artist sends clients 2-3 days before a ${params.service} appointment, so the client avoids anything that ruins the result or wastes the slot.${SAFETY_RULES}
Reply with JSON only: {"title": string, "sections": [{"title": string, "items": string[]}]}.
- title like "${params.service} Pre-Care Instructions".
- 3-6 sections with timeframes, e.g. "2 weeks before", "72 hours before", "24 hours before", "Day of your appointment", "Reschedule if".
- Cover what applies to this service: alcohol, caffeine, blood thinners/fish oil/aspirin/ibuprofen (ask doctor first if prescribed), retinol/acids, waxing/tinting/threading, tanning and sunburn, Botox/fillers timing, workouts on the day, cold sores (lips: antiviral if prone), illness or pregnancy.
- Each item is one short, specific instruction.`;

    const user = params.aftercareText?.trim()
      ? `Service: ${params.service}\n\nThe artist's aftercare form for this service, for tone and context only (do not copy aftercare steps):\n"""\n${params.aftercareText.slice(0, 8_000)}\n"""`
      : `Service: ${params.service}`;

    return this.completeJson(system, user, preCareDraftSchema);
  }

  private async completeJson<T>(
    system: string,
    user: string,
    schema: z.ZodType<T>,
  ): Promise<T | null> {
    if (!this.client) return null;

    try {
      const completion = await this.client.chat.completions.create({
        model: this.config.get('OPENAI_MODEL'),
        temperature: 0.4,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      });

      const raw = completion.choices[0]?.message?.content;
      if (!raw) return null;

      const parsed = schema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        this.logger.warn(
          `OpenAI reply did not match the expected shape: ${parsed.error.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ')}`,
        );
        return null;
      }
      return parsed.data;
    } catch (error) {
      this.logger.error(`OpenAI request failed: ${(error as Error).message}`);
      return null;
    }
  }
}
