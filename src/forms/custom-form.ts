import { randomUUID } from 'node:crypto';
import type { Section, SectionData } from 'src/database/schema';

/** The kinds of question an artist can put on a form they build. */
export const CUSTOM_FIELD_KINDS = [
  'paragraph',
  'text',
  'checkbox',
  'date',
  'number',
  'image',
  'signature',
] as const;
export type CustomFormFieldKind = (typeof CUSTOM_FIELD_KINDS)[number];

/**
 * Field ids the client app recognises: it fills these from the client's saved
 * details (in a client-information section) or with today's date, and shows
 * `signature` as a "type your full name" box. A built form uses the same ids
 * so it behaves like the library forms.
 */
export const AUTOFILL_KEYS = [
  'client-name',
  'date-of-birth',
  'age',
  'home-address',
  'home-phone',
  'emergency-contact-name',
  'emergency-contact-phone',
  'todays-date',
  'date-of-signing',
] as const;
export type AutofillKey = (typeof AUTOFILL_KEYS)[number];

/** what each kind is stored as, in the shape the library forms use */
const STORED_TYPE: Record<CustomFormFieldKind, string | undefined> = {
  paragraph: undefined, // read-only text
  text: 'textfield',
  checkbox: 'checkbox',
  date: 'date',
  number: 'numberOfField',
  image: 'image',
  signature: 'textfield',
};

export interface CustomFormFieldInput {
  title: string;
  kind: CustomFormFieldKind;
  required?: boolean;
  autofill?: string;
}

export interface CustomFormSectionInput {
  title?: string;
  clientInformation?: boolean;
  fields: CustomFormFieldInput[];
}

/** half width for short items, full width for anything wordy */
const lineFor = (kind: CustomFormFieldKind, title: string) => {
  if (kind === 'paragraph') return 'full';
  if (kind === 'checkbox') return title.length > 60 ? 'full' : 'half';
  if (kind === 'text') return title.length > 40 ? 'full' : 'half';
  return 'half';
};

/**
 * Turns what the artist built into stored sections: gives every question an
 * id (a recognised one where it fits, used once per form), sets widths, and
 * drops blank questions.
 */
export function buildCustomFormSections(
  input: CustomFormSectionInput[],
): Section[] {
  const usedIds = new Set<string>();
  const takeId = (wanted?: string) => {
    if (wanted && !usedIds.has(wanted)) {
      usedIds.add(wanted);
      return wanted;
    }
    return randomUUID();
  };

  return input.map((section, index) => {
    const data: SectionData[] = [];
    for (const field of section.fields ?? []) {
      const title = (field.title ?? '').trim();
      if (!title || !CUSTOM_FIELD_KINDS.includes(field.kind)) continue;

      const wanted =
        field.kind === 'signature'
          ? 'signature'
          : (AUTOFILL_KEYS as readonly string[]).includes(field.autofill ?? '')
            ? field.autofill
            : undefined;

      const item: SectionData = {
        id: takeId(wanted),
        line: lineFor(field.kind, title),
        title,
      };
      const type = STORED_TYPE[field.kind];
      if (type) {
        item.type = type;
        item.required = field.kind === 'signature' || !!field.required;
      }
      data.push(item);
    }

    return {
      id: randomUUID(),
      title: (section.title ?? '').trim() || `Section ${index + 1}`,
      data,
      ...(section.clientInformation ? { isClientInformation: true } : {}),
    };
  });
}
