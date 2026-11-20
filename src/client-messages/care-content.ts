import { z } from 'zod';
import { FormTemplate } from 'src/database/schema';

/** The body of a pre-care or aftercare email, before it becomes HTML. */
export const careContentSchema = z.object({
  subject: z.string().trim().min(1).max(200),
  intro: z.string().trim().max(3000),
  sections: z
    .array(
      z.object({
        heading: z.string().trim().max(200),
        items: z.array(z.string().trim().min(1).max(1500)).max(60),
      }),
    )
    .max(20),
  closing: z.string().trim().max(2000),
});

export type CareContent = z.infer<typeof careContentSchema>;

/**
 * The readable text of care / pre-care forms: section titles and the
 * paragraphs under them. Input fields (text boxes, dates, signatures) are
 * left out since they mean nothing in an email.
 */
export const formTemplatesToSections = (
  templates: Pick<FormTemplate, 'title' | 'sections'>[],
): CareContent['sections'] => {
  const sections: CareContent['sections'] = [];

  for (const template of templates) {
    for (const section of template.sections ?? []) {
      if (section.isClientInformation) continue;

      const items: string[] = [];
      for (const field of section.data ?? []) {
        if (field.id === 'signature') continue;
        if (field.type && field.type !== 'checkbox') continue;
        for (const text of [field.title, field.line]) {
          const clean = text?.trim();
          if (clean) items.push(clean);
        }
      }

      if (items.length) {
        sections.push({
          heading: section.title?.trim() || template.title,
          items,
        });
      }
    }
  }

  return sections;
};

export const sectionsToPlainText = (sections: CareContent['sections']) =>
  sections
    .map((s) => [s.heading, ...s.items.map((i) => `- ${i}`)].join('\n'))
    .join('\n\n');
