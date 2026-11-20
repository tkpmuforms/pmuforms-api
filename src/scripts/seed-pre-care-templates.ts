/**
 * Drafts a root "pre-care" form template for every service that doesn't have
 * one yet, using OpenAI and the service's aftercare form for context. Root
 * templates are shared, so every artist offering the service sees the form
 * under Forms and can edit it (which creates their own version, as usual).
 *
 *   npm run seed:pre-care -- --dry-run   # print drafts, write nothing
 *   npm run seed:pre-care                # create the missing templates
 *
 * Safe to re-run: services that already have a pre-care root are skipped.
 */
import { Logger, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { AiComposerService } from 'src/client-messages/ai-composer.service';
import {
  formTemplatesToSections,
  sectionsToPlainText,
} from 'src/client-messages/care-content';
import { AppConfigModule } from 'src/config/config.module';
import { DatabaseModule } from 'src/database/database.module';
import { FormTemplateDocument, ServiceDocument } from 'src/database/schema';
import { FormTemplateType } from 'src/enums';

@Module({
  imports: [AppConfigModule, DatabaseModule],
  providers: [AiComposerService],
})
class SeedPreCareModule {}

const rootQuery = {
  rootFormTemplateId: null,
  parentFormTemplateId: null,
  versionNumber: 0,
  isDeleted: { $ne: true },
};

async function main() {
  const logger = new Logger('seed:pre-care');
  const dryRun = process.argv.includes('--dry-run');

  const app = await NestFactory.createApplicationContext(SeedPreCareModule, {
    logger: ['error', 'warn', 'log'],
  });

  try {
    const ai = app.get(AiComposerService);
    if (!ai.enabled) {
      throw new Error('OPENAI_API_KEY is not set');
    }

    const serviceModel = app.get<Model<ServiceDocument>>(
      getModelToken('services'),
    );
    const templateModel = app.get<Model<FormTemplateDocument>>(
      getModelToken('form-templates'),
    );

    const services = await serviceModel.find().sort({ id: 1 });
    let created = 0;

    for (const service of services) {
      const existing = await templateModel.exists({
        ...rootQuery,
        type: FormTemplateType.PRE_CARE,
        services: service.id,
      });
      if (existing) {
        logger.log(
          `#${service.id} ${service.service}: already has pre-care, skipped`,
        );
        continue;
      }

      const careForms = await templateModel.find({
        ...rootQuery,
        type: FormTemplateType.CARE,
        services: service.id,
      });

      const draft = await ai.draftPreCareTemplate({
        service: service.service,
        aftercareText: sectionsToPlainText(formTemplatesToSections(careForms)),
      });
      if (!draft) {
        logger.warn(
          `#${service.id} ${service.service}: OpenAI gave no usable draft, skipped`,
        );
        continue;
      }

      const doc = {
        id: `pre-care-${service.id}`,
        title: draft.title,
        type: FormTemplateType.PRE_CARE,
        services: [service.id],
        tags: ['pre-care', 'ai-drafted'],
        order: 100,
        versionNumber: 0,
        rootFormTemplateId: null,
        parentFormTemplateId: null,
        usesServicesArrayVersioning: false,
        isDeleted: false,
        sections: draft.sections.map((section) => ({
          id: randomUUID(),
          title: section.title,
          // no `type`: read-only paragraphs, like the text in care forms
          data: section.items.map((item) => ({
            id: randomUUID(),
            title: item,
          })),
        })),
      };

      if (dryRun) {
        console.log(
          `\n#${service.id} ${service.service}\n${JSON.stringify(doc, null, 2)}`,
        );
        continue;
      }

      await templateModel.create(doc);
      created += 1;
      logger.log(`#${service.id} ${service.service}: created "${doc.title}"`);
    }

    logger.log(
      dryRun
        ? 'Dry run finished, nothing written'
        : `Created ${created} pre-care templates`,
    );
  } finally {
    await app.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
