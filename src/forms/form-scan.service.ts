import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import OpenAI from 'openai';
import { z } from 'zod';
import { AppConfigService } from 'src/config/config.service';
import { UserDocument } from 'src/database/schema';
import { FormTemplateType } from 'src/enums';
import {
  AUTOFILL_KEYS,
  CUSTOM_FIELD_KINDS,
  CustomFormFieldKind,
  CustomFormSectionInput,
} from './custom-form';

export const MAX_SCAN_PAGES = 6;
export const MAX_SCAN_PAGE_BYTES = 8 * 1024 * 1024;
/** scans one artist can run a day; each is a paid vision request */
export const DAILY_SCAN_LIMIT = 20;

const SCAN_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

export interface ScanPage {
  buffer: Buffer;
  mimetype: string;
  size: number;
}

export interface FormScanDraft {
  title: string;
  type: FormTemplateType;
  sections: CustomFormSectionInput[];
}

export interface FormScanResult {
  draft: FormScanDraft;
  /** things the artist should check: unreadable words, skipped lines */
  notes: string[];
}

// lenient on purpose: anything odd is cleaned up below rather than failing
// the whole scan
const replySchema = z.object({
  title: z.string().catch(''),
  type: z.string().catch(''),
  sections: z
    .array(
      z.object({
        title: z.string().catch(''),
        clientInformation: z.boolean().catch(false),
        fields: z
          .array(
            z.object({
              title: z.string().catch(''),
              kind: z.string().catch('text'),
              required: z.boolean().catch(false),
              autofill: z.string().nullish().catch(null),
            }),
          )
          .catch([]),
      }),
    )
    .catch([]),
  notes: z.array(z.string()).catch([]),
});

const SYSTEM_PROMPT = `You turn photos of a paper client form from a permanent makeup or beauty studio into a digital form the studio's clients will fill in on their phone.

Transcribe; never invent. Keep the wording exactly as printed (only join words split across lines and fix obvious hyphenation). Keep the studio's name as written. No markdown.

The photos are the pages of one form, in order. Reply with JSON only:
{
  "title": "the form's heading, or a short name for it if there is none",
  "type": "consent" | "care" | "pre-care",
  "sections": [
    {
      "title": "the heading on the paper for this part",
      "clientInformation": true | false,
      "fields": [
        { "title": "...", "kind": "paragraph" | "text" | "checkbox" | "date" | "number" | "signature" | "image", "required": true | false, "autofill": null | "<key>" }
      ]
    }
  ],
  "notes": ["short notes for the artist"]
}

type: "consent" for anything the client fills in or signs (intake, medical history, consent, release, waiver). "care" for aftercare instructions that are only read. "pre-care" for instructions to read before the appointment.

sections: follow the headings on the paper. Set clientInformation true only on the section that collects the client's personal details (name, date of birth, address, phone, emergency contact).

kind:
- paragraph: text to read with nothing to fill in (instructions, policies, statements without a box or initial line).
- checkbox: a statement or question with a box, a tick, an "initial here" line, or Yes/No next to it. The title is the statement or question; ticking means "yes" or "I agree". For "check all that apply", add a paragraph with the question, then one checkbox per option.
- text: a blank line or box to write on (name, address, "If yes, please explain").
- date: a date to fill in. number: a number to fill in, such as age.
- signature: the client's signature line, at most one. Its date line is a "date" with autofill "date-of-signing".
- image: only where the form asks the client to attach a photo.

Leave out lines meant for the studio, not the client: artist or technician signature, witness, "office use only", staff notes. Mention anything you left out or could not read in notes.

required: true for the signature, the client's name, the date of signing, and statements the client must initial or agree to; otherwise false.

autofill: when a field is clearly one of these, set it; otherwise null: ${AUTOFILL_KEYS.join(', ')}.

notes: at most 5, plain English, only for things the artist should check (unreadable words, handwriting you guessed, parts you left out).

If the photos do not show a form, reply {"title":"","type":"consent","sections":[],"notes":[]}.`;

const clip = (text: string, max: number) =>
  text.replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * Keeps what the model returned to the shape and sizes the form builder
 * accepts: known kinds only, one signature, sensible lengths.
 */
export function cleanScanReply(raw: unknown): FormScanResult {
  const parsed = replySchema.safeParse(
    raw && typeof raw === 'object' ? raw : {},
  );
  const reply = parsed.success ? parsed.data : replySchema.parse({});
  const types = Object.values(FormTemplateType) as string[];
  let signatureSeen = false;

  const sections: CustomFormSectionInput[] = reply.sections
    .slice(0, 40)
    .map((section) => ({
      title: clip(section.title, 300),
      clientInformation: section.clientInformation,
      fields: section.fields
        .slice(0, 200)
        .map((field) => {
          let kind = (CUSTOM_FIELD_KINDS as readonly string[]).includes(
            field.kind,
          )
            ? (field.kind as CustomFormFieldKind)
            : 'text';
          if (kind === 'signature') {
            if (signatureSeen) kind = 'text';
            signatureSeen = true;
          }
          const autofill = (AUTOFILL_KEYS as readonly string[]).includes(
            field.autofill ?? '',
          )
            ? (field.autofill as string)
            : undefined;
          return {
            title: clip(field.title, kind === 'paragraph' ? 5000 : 1000),
            kind,
            required: kind === 'paragraph' ? false : field.required,
            ...(autofill ? { autofill } : {}),
          };
        })
        .filter((field) => field.title.length > 0),
    }))
    .filter((section) => section.fields.length > 0);

  return {
    draft: {
      title: clip(reply.title, 150) || 'Scanned form',
      type: (types.includes(reply.type)
        ? reply.type
        : FormTemplateType.CONSENT) as FormTemplateType,
      sections,
    },
    notes: reply.notes
      .map((note) => clip(note, 300))
      .filter(Boolean)
      .slice(0, 5),
  };
}

/**
 * Reads photos of an artist's paper form into a draft the artist reviews and
 * edits before saving. Nothing is saved here.
 */
@Injectable()
export class FormScanService {
  private readonly logger = new Logger(FormScanService.name);
  private readonly client: OpenAI | null;

  constructor(
    private readonly config: AppConfigService,
    @InjectModel('users') private readonly userModel: Model<UserDocument>,
  ) {
    const apiKey = this.config.get('OPENAI_API_KEY');
    this.client = apiKey ? new OpenAI({ apiKey, timeout: 120_000 }) : null;
  }

  get enabled() {
    return !!this.client;
  }

  private validate(pages: ScanPage[] | undefined) {
    if (!pages?.length) {
      throw new BadRequestException('Add a photo of each page of the form');
    }
    if (pages.length > MAX_SCAN_PAGES) {
      throw new BadRequestException(
        `Scan up to ${MAX_SCAN_PAGES} pages at a time`,
      );
    }
    for (const page of pages) {
      if (!SCAN_IMAGE_TYPES.includes(page.mimetype)) {
        throw new BadRequestException(
          'Use JPG or PNG photos. On iPhone, take the photo from this page instead of choosing a HEIC file.',
        );
      }
      if (page.size > MAX_SCAN_PAGE_BYTES) {
        throw new BadRequestException('Each photo must be under 8 MB');
      }
    }
  }

  /** counts a scan against today's allowance; false when it's used up */
  private async claimScan(artistId: string) {
    const day = new Date().toISOString().slice(0, 10);
    await this.userModel.updateOne(
      { userId: artistId, formScanDay: { $ne: day } },
      { $set: { formScanDay: day, formScanCount: 0 } },
    );
    const claimed = await this.userModel.findOneAndUpdate(
      {
        userId: artistId,
        formScanDay: day,
        formScanCount: { $lt: DAILY_SCAN_LIMIT },
      },
      { $inc: { formScanCount: 1 } },
    );
    return claimed ? day : null;
  }

  private async releaseScan(artistId: string, day: string) {
    await this.userModel.updateOne(
      { userId: artistId, formScanDay: day, formScanCount: { $gt: 0 } },
      { $inc: { formScanCount: -1 } },
    );
  }

  async scan(artistId: string, pages: ScanPage[] | undefined) {
    if (!this.client) {
      throw new ServiceUnavailableException(
        'Scanning paper forms is not available right now. Build the form from scratch instead.',
      );
    }
    this.validate(pages);

    const day = await this.claimScan(artistId);
    if (!day) {
      throw new HttpException(
        `You've scanned ${DAILY_SCAN_LIMIT} forms today. Try again tomorrow, or build this one from scratch.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    let result: FormScanResult;
    try {
      const completion = await this.client.chat.completions.create({
        model:
          this.config.get('FORM_SCAN_MODEL') || this.config.get('OPENAI_MODEL'),
        temperature: 0,
        max_tokens: 16_000,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: `Here ${pages!.length === 1 ? 'is the page' : `are the ${pages!.length} pages`} of the form.`,
              },
              ...pages!.map((page) => ({
                type: 'image_url' as const,
                image_url: {
                  url: `data:${page.mimetype};base64,${page.buffer.toString('base64')}`,
                  detail: 'high' as const,
                },
              })),
            ],
          },
        ],
      });

      const raw = completion.choices[0]?.message?.content;
      result = cleanScanReply(raw ? JSON.parse(raw) : {});
    } catch (error) {
      await this.releaseScan(artistId, day);
      this.logger.error(`Form scan failed: ${(error as Error).message}`);
      throw new ServiceUnavailableException(
        "We couldn't read the photos just now. Try again in a minute.",
      );
    }

    if (result.draft.sections.length === 0) {
      await this.releaseScan(artistId, day);
      throw new UnprocessableEntityException(
        "We couldn't find a form in these photos. Take a clear, well-lit photo of each page, straight on, and try again.",
      );
    }

    return result;
  }
}
