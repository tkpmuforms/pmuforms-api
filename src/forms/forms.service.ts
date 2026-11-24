import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  AppointmentDocument,
  FormTemplateDocument,
  Section,
  UserDocument,
} from 'src/database/schema';
import {
  NewFormVersionDto,
  UpdateSectionDataDto,
  UpdateCertainSectionsDto,
  AddSectionDataDto,
} from './dto';
import { paginationMetaGenerator } from 'src/utils';
import { createHash, randomUUID } from 'node:crypto';
import { OnEvent } from '@nestjs/event-emitter';
import { FormTemplateDeletedEvent } from './forms.events';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { FormTemplateType } from 'src/enums';
import {
  ServiceDocument,
  isCustomServiceId,
} from 'src/database/schema/service.schema';
import { CreateCustomFormDto } from './dto';
import { buildCustomFormSections } from './custom-form';

/**
 * Read-only text is stored with no `type`; that's what the client app, the
 * previews and the aftercare emails look for. The web and mobile editors send
 * "paragraph" (mobile also on every paragraph edit), which clients would see
 * as an empty text box, so store those the same way.
 */
const READ_ONLY_TYPES = new Set(['', 'paragraph', 'heading']);

export function normalizeFieldInput<
  T extends { type?: string; required?: boolean },
>(field: T): T {
  if (field.type === undefined || !READ_ONLY_TYPES.has(field.type.trim())) {
    return field;
  }
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { type, required, ...rest } = field;
  return rest as T;
}

@Injectable()
export class FormsService {
  constructor(
    private eventEmitter: EventEmitter2,
    @InjectModel('form-templates')
    private formTemplateModel: Model<FormTemplateDocument>,
    @InjectModel('appointments')
    private appointmentModel: Model<AppointmentDocument>,
    @InjectModel('users')
    private artistModel: Model<UserDocument>,
    @InjectModel('services')
    private serviceModel: Model<ServiceDocument>,
  ) {}

  /** The shared form library; forms artists made themselves are left out. */
  async getRootFormTemplates() {
    const forms = await this.formTemplateModel.find({
      rootFormTemplateId: null,
      parentFormTemplateId: null,
      artistId: null,
    });

    return forms;
  }

  /**
   * Every form on the artist's Forms page: library forms for the services
   * they offer, library forms they added to one of their services, and forms
   * they made themselves (even ones not on a service yet, so they can still
   * find them).
   */
  async getArtistFormTemplates(artist: UserDocument) {
    const artistServices: number[] = (artist.services ?? []).map((s) => s.id);
    return this.collectForms(artist.userId, artistServices, {
      allTypes: true,
      includeUnassigned: true,
    });
  }

  /**
   * The artist's current version of each form that applies to `services`.
   *
   * A library form applies when the library lists one of the services (as
   * always) or the artist added one of them to their copy; once the artist
   * has their own copy, its service list decides. A form the artist made
   * applies when its current version lists one of the services.
   */
  private async collectForms(
    artistId: string,
    services: number[],
    options: {
      types?: FormTemplateType[];
      allTypes?: boolean;
      includeUnassigned?: boolean;
    },
  ) {
    const typeFilter = options.allTypes
      ? {}
      : {
          type: options.types
            ? { $in: options.types }
            : { $ne: FormTemplateType.PRE_CARE },
        };
    const rootFilter = {
      rootFormTemplateId: null,
      parentFormTemplateId: null,
      versionNumber: 0,
      ...typeFilter,
    };

    const roots = await this.formTemplateModel.find({
      ...rootFilter,
      $or: [
        { artistId: null, services: { $in: services } },
        // the artist's own forms: their current version says which services
        { artistId },
      ],
    });

    // library forms the artist added to one of these services
    const seen = new Set(roots.map((r) => r.id));
    const addedRootIds = (
      await this.formTemplateModel.distinct('rootFormTemplateId', {
        artistId,
        versionNumber: { $gt: 0 },
        services: { $in: services },
      })
    ).filter((id): id is string => !!id && !seen.has(id));
    const added = addedRootIds.length
      ? await this.formTemplateModel.find({
          ...rootFilter,
          id: { $in: addedRootIds },
          artistId: null,
        })
      : [];

    const wanted = new Set(services.map(Number));
    const validForms: FormTemplateDocument[] = [];

    for (const root of [...roots, ...added]) {
      const latest =
        (await this.getLatestFormTemplateByArtist(artistId, root.id)) ?? root;
      if (latest.isDeleted) continue;

      if (options.includeUnassigned) {
        // a library form the artist moved off all their services still shows
        // up for them to put back, as before; so does one they made
        const onlyAdded = !roots.includes(root);
        if (
          onlyAdded &&
          !(latest.services ?? []).some((s) => wanted.has(Number(s)))
        ) {
          continue;
        }
        validForms.push(latest);
        continue;
      }

      const current = latest.services ?? [];
      if (current.length === 0) continue;
      // an untouched library form applies to what the library lists; the
      // artist's own copy (or own form) to what they chose
      const artistChose = latest !== root || !!root.artistId;
      if (artistChose && !current.some((s) => wanted.has(Number(s)))) {
        continue;
      }
      validForms.push(latest);
    }

    return validForms;
  }

  async getFormTemplateById(formTemplateId: string) {
    const form = await this.formTemplateModel.findOne({ id: formTemplateId });

    if (!form) {
      throw new NotFoundException(`form with id ${formTemplateId} not found`);
    }

    return form;
  }

  /**
   * The artist's current version of every form for these services. By
   * default only forms the client fills out, so pre-care instructions are
   * left out; pass `types` to ask for specific kinds instead.
   */
  async getFormTemplatesForServices(
    artistId: string,
    services: number[],
    options?: { types?: FormTemplateType[]; allTypes?: boolean },
  ) {
    return this.collectForms(artistId, services, {
      types: options?.types,
      allTypes: options?.allTypes,
    });
  }

  async getFormTemplatesForAppointment(appointmentId: string) {
    const appointment = await this.appointmentModel.findOne({
      id: appointmentId,
    });

    if (!appointment) {
      throw new NotFoundException(
        `appointment with id ${appointmentId} not found`,
      );
    }

    // root form templates
    const validForms = await this.getFormTemplatesForServices(
      appointment.artistId,
      appointment.services,
    );

    const metadata = paginationMetaGenerator(
      validForms.length,
      1,
      validForms.length,
    );

    return { metadata, forms: validForms };
  }

  private async getLatestFormTemplateByArtist(
    artistId: string,
    rootFormTemplateId: string,
  ) {
    const form = await this.formTemplateModel
      .findOne({
        artistId,
        rootFormTemplateId,
      })
      .sort({ versionNumber: -1 });

    return form;
  }

  private hashData(data: Section[]) {
    const hash = createHash('sha256');

    const cleanedData = data.map((obj) => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { _id, ...rest } = obj as any;
      return rest;
    });

    const sortedData = cleanedData.map((d) =>
      Object.keys(d)
        .sort() // Sort keys alphabetically
        .reduce((acc, key) => {
          acc[key] = d[key]; // Rebuild object with sorted keys
          return acc;
        }, {}),
    );

    hash.update(JSON.stringify(sortedData));
    return hash.digest('hex');
  }

  async createNewFormFromExistingTemplate(
    artistId: string,
    dto: NewFormVersionDto,
    options?: {
      skipChangeDetection?: boolean;
      services?: number[];
      isDeleted?: boolean;
      /** bring back a form the artist deleted */
      restore?: boolean;
    },
  ) {
    const formToMod = await this.formTemplateModel.findOne({
      id: dto.formTemplateId,
    });

    if (!formToMod || formToMod.isDeleted) {
      throw new NotFoundException(
        `form template with id ${dto.formTemplateId} not found`,
      );
    }

    // formToMod may not be the latest version
    let latestFormToModTemplateVersion = await this.formTemplateModel
      .findOne({
        rootFormTemplateId: formToMod.rootFormTemplateId ?? formToMod.id,
        artistId: artistId,
      })
      .sort({ versionNumber: -1 });

    if (!latestFormToModTemplateVersion) {
      latestFormToModTemplateVersion = formToMod;
    }

    if (options && !options.skipChangeDetection) {
      const previousSectionData = this.hashData(
        latestFormToModTemplateVersion.toObject().sections,
      );

      const newSectionData = this.hashData(dto.sections as Section[]);

      if (previousSectionData === newSectionData) {
        throw new BadRequestException('no changes detected');
      }
    }

    const versionNumber = latestFormToModTemplateVersion.versionNumber + 1;

    let newTemplateDocBody: Partial<FormTemplateDocument> = {
      parentFormTemplateId: latestFormToModTemplateVersion.id,
      versionNumber,
      title: latestFormToModTemplateVersion.title,
      sections: dto.sections as Section[],
      artistId,
      type: latestFormToModTemplateVersion.type,
      services: options?.services ?? latestFormToModTemplateVersion.services,
      tags: latestFormToModTemplateVersion.tags,
      usesServicesArrayVersioning:
        latestFormToModTemplateVersion.usesServicesArrayVersioning,
    };

    if (options && options.isDeleted) {
      newTemplateDocBody.isDeleted = true;
      newTemplateDocBody.deletedAt = new Date();
    } else if (options?.restore) {
      newTemplateDocBody.isDeleted = false;
      newTemplateDocBody.deletedAt = undefined;
    }

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { _id: _, ...latestTemplateWithoutId } =
      latestFormToModTemplateVersion.toObject();

    let newTemplateId: string;
    let newRootFormTemplateId: string;

    if (
      latestFormToModTemplateVersion.artistId &&
      artistId !== latestFormToModTemplateVersion.artistId
    ) {
      throw new ForbiddenException(
        `You are not allowed to modify this form. You can only modify forms you created or forms from the base template`,
      );
    }

    if (latestFormToModTemplateVersion.versionNumber === 0) {
      // this is a root template form
      newTemplateId = `${latestFormToModTemplateVersion.id}-${artistId}-${versionNumber}`;
      newRootFormTemplateId = latestFormToModTemplateVersion.id;
    } else {
      newTemplateId = `${latestFormToModTemplateVersion.rootFormTemplateId}-${artistId}-${versionNumber}`;
      newRootFormTemplateId = latestFormToModTemplateVersion.rootFormTemplateId;
    }

    newTemplateDocBody = {
      ...latestTemplateWithoutId,
      ...newTemplateDocBody,
      id: newTemplateId,
      rootFormTemplateId: newRootFormTemplateId,
      createdAt: undefined,
      updatedAt: undefined,
    };

    const newFormTemplate =
      await this.formTemplateModel.create(newTemplateDocBody);

    return newFormTemplate;
  }

  async updateServicesForFormTemplate(
    formTemplateId: string,
    artistId: string,
    services: number[],
  ) {
    const formTemplate = await this.formTemplateModel.findOne({
      id: formTemplateId,
    });

    if (!formTemplate || formTemplate.isDeleted) {
      throw new NotFoundException(
        `formTemplate with id ${formTemplateId} not found`,
      );
    }

    if (formTemplate.artistId && artistId !== formTemplate.artistId) {
      throw new ForbiddenException(`You are not allowed to modify this form`);
    }

    const servicesSet = new Set(services);
    const formServices = Array.from(servicesSet);

    if (formTemplate.versionNumber > 0) {
      // removing duplicates from services array

      formTemplate.services = formServices;

      await formTemplate.save();

      return formTemplate;
    } else {
      // creating a new form template with the updated services
      const newFormTemplate = await this.createNewFormFromExistingTemplate(
        artistId,
        { sections: formTemplate.toObject().sections, formTemplateId },
        { skipChangeDetection: true, services: formServices },
      );

      return newFormTemplate;
    }
  }

  async updateCertainFormTemplateSections(
    formTemplateId: string,
    artistId: string,
    dto: UpdateCertainSectionsDto,
  ) {
    /*
     * Updates certain section details and creates a new version
     */

    const formTemplate = await this.formTemplateModel.findOne({
      id: formTemplateId,
    });

    if (!formTemplate || formTemplate.isDeleted) {
      throw new NotFoundException(
        `formTemplate with id ${formTemplateId} not found`,
      );
    }

    if (formTemplate.artistId && artistId !== formTemplate.artistId) {
      throw new ForbiddenException(`You are not allowed to modify this form. `);
    }

    // transform dto.sections into an object with sectionId as key
    const sectionsToAdd: UpdateCertainSectionsDto['sections'] = [];

    const sectionsToChangeMap = dto.sections.reduce(
      (
        acc: { [key: string]: UpdateCertainSectionsDto['sections'][0] },
        section,
      ) => {
        const sectionData: UpdateCertainSectionsDto['sections'][0]['data'] = [];
        if (section.id) {
          for (const data of section.data) {
            if (!data.skip) {
              sectionData.push(data);
            }
          }
          section.data = sectionData;
          acc[section.id] = section;
        } else {
          sectionsToAdd.push(section);
        }
        return acc;
      },
      {},
    );

    const sectionsForNewFormTemplate: UpdateCertainSectionsDto['sections'] = [];

    // update sections in formTemplate.sections
    for (const i in formTemplate.sections) {
      const sectionId = formTemplate.sections[i].id;

      if (sectionId in sectionsToChangeMap) {
        if (sectionsToChangeMap[sectionId].skip === true) {
          // skip = true means the section should not be added to the new form template
          continue;
        }
        formTemplate.sections[i] = {
          ...sectionsToChangeMap[sectionId],
          id: sectionId,
        };
        sectionsForNewFormTemplate.push(formTemplate.sections[i]);
      } else {
        sectionsForNewFormTemplate.push(formTemplate.toObject().sections[i]);
      }
    }

    // add new sections to the end of the array
    for (const section of sectionsToAdd) {
      const sectionData: UpdateCertainSectionsDto['sections'][0]['data'] = [];
      for (const data of section.data) {
        if (!data.skip) {
          sectionData.push(data);
        }
      }
      section.data = sectionData;
      sectionsForNewFormTemplate.push({ id: randomUUID(), ...section });
    }

    const newFormTemplate = await this.createNewFormFromExistingTemplate(
      artistId,
      { sections: sectionsForNewFormTemplate, formTemplateId },
    );

    return newFormTemplate;
  }

  async deleteFormTemplate(formTemplateId: string, artistId: string) {
    const formTemplate = await this.formTemplateModel.findOne({
      id: formTemplateId,
    });

    if (!formTemplate || formTemplate.isDeleted) {
      throw new NotFoundException(
        `formTemplate with id ${formTemplateId} not found`,
      );
    }

    if (formTemplate.artistId && artistId !== formTemplate.artistId) {
      throw new ForbiddenException(`You are not allowed to delete this form. `);
    }

    if (formTemplate.versionNumber > 0) {
      formTemplate.isDeleted = true;
      formTemplate.deletedAt = new Date();
      await formTemplate.save();
    } else {
      // creating a new form template with the updated services
      await this.createNewFormFromExistingTemplate(
        artistId,
        { sections: formTemplate.toObject().sections, formTemplateId },
        { skipChangeDetection: true, isDeleted: true },
      );
    }

    this.eventEmitter.emit(
      'form-template.deleted',
      new FormTemplateDeletedEvent({ artistId }),
    );

    return { message: 'Form template deleted successfully' };
  }

  async updateDataInASection(
    artistId: string,
    formTemplateId: string,
    sectionId: string,
    dataId: string,
    dto: UpdateSectionDataDto,
  ) {
    const formTemplate = await this.formTemplateModel.findOne({
      id: formTemplateId,
    });

    if (!formTemplate || formTemplate.isDeleted) {
      throw new NotFoundException(
        `formTemplate with id ${formTemplateId} not found`,
      );
    }

    if (formTemplate.artistId && artistId !== formTemplate.artistId) {
      throw new ForbiddenException(`You are not allowed to modify this form. `);
    }

    const sectionIndex = formTemplate.sections.findIndex(
      (section) => section.id === sectionId,
    );

    if (sectionIndex === -1) {
      throw new NotFoundException(
        `section with id ${sectionId} not found in formTemplate with id ${formTemplateId}`,
      );
    }

    const dataIndex = formTemplate.sections[sectionIndex].data.findIndex(
      (data) => data.id === dataId,
    );

    if (dataIndex === -1) {
      throw new NotFoundException(
        `data with id ${dataId} not found in section with id ${sectionId} in formTemplate with id ${formTemplateId}`,
      );
    }

    formTemplate.sections[sectionIndex].data[dataIndex] = {
      id: dataId,
      ...normalizeFieldInput(dto),
    };

    const newFormTemplate = await this.createNewFormFromExistingTemplate(
      artistId,
      { sections: formTemplate.toObject().sections, formTemplateId },
    );

    return newFormTemplate;
  }

  async addNewDataInASection(
    artistId: string,
    formTemplateId: string,
    sectionId: string,
    dto: AddSectionDataDto,
  ) {
    const formTemplate = await this.formTemplateModel.findOne({
      id: formTemplateId,
    });

    if (!formTemplate || formTemplate.isDeleted) {
      throw new NotFoundException(
        `formTemplate with id ${formTemplateId} not found`,
      );
    }

    if (formTemplate.artistId && artistId !== formTemplate.artistId) {
      throw new ForbiddenException(`You are not allowed to modify this form. `);
    }

    const sectionIndex = formTemplate.sections.findIndex(
      (section) => section.id === sectionId,
    );

    if (sectionIndex === -1) {
      throw new NotFoundException(
        `section with id ${sectionId} not found in formTemplate with id ${formTemplateId}`,
      );
    }

    const after = dto.after;
    delete dto.after;
    const newQuestion = { ...normalizeFieldInput(dto), id: randomUUID() };
    if (after) {
      // findIndex of the data with id = after
      const dataIndex = formTemplate.sections[sectionIndex].data.findIndex(
        (data) => data.id === after,
      );

      if (dataIndex === -1) {
        throw new NotFoundException(
          `section[sectionId].data with id ${after} not found in section with id ${sectionId} in formTemplate with id ${formTemplateId}`,
        );
      }
      // add new question after the data with id = after without changing or deleting the data with id = after
      formTemplate.sections[sectionIndex].data.splice(
        dataIndex + 1,
        0,
        newQuestion,
      );
    } else {
      formTemplate.sections[sectionIndex].data = [
        newQuestion,
        ...formTemplate.sections[sectionIndex].data,
      ];
    }

    const newFormTemplate = await this.createNewFormFromExistingTemplate(
      artistId,
      { sections: formTemplate.toObject().sections, formTemplateId },
    );

    return newFormTemplate;
  }

  async deleteSection(
    artistId: string,
    formTemplateId: string,
    sectionId: string,
  ) {
    const formTemplate = await this.formTemplateModel.findOne({
      id: formTemplateId,
    });

    if (!formTemplate || formTemplate.isDeleted) {
      throw new NotFoundException(
        `formTemplate with id ${formTemplateId} not found`,
      );
    }

    if (formTemplate.artistId && artistId !== formTemplate.artistId) {
      throw new ForbiddenException(`You are not allowed to modify this form. `);
    }

    const sectionIndex = formTemplate.sections.findIndex(
      (section) => section.id === sectionId,
    );

    if (sectionIndex === -1) {
      throw new NotFoundException(
        `section with id ${sectionId} not found in formTemplate with id ${formTemplateId}`,
      );
    }

    formTemplate.sections.splice(sectionIndex, 1);

    const newFormTemplate = await this.createNewFormFromExistingTemplate(
      artistId,
      { sections: formTemplate.toObject().sections, formTemplateId },
    );

    return newFormTemplate;
  }

  async deleteDataInASection(
    artistId: string,
    formTemplateId: string,
    sectionId: string,
    dataId: string,
  ) {
    const formTemplate = await this.formTemplateModel.findOne({
      id: formTemplateId,
    });

    if (!formTemplate || formTemplate.isDeleted) {
      throw new NotFoundException(
        `formTemplate with id ${formTemplateId} not found`,
      );
    }

    if (formTemplate.artistId && artistId !== formTemplate.artistId) {
      throw new ForbiddenException(`You are not allowed to modify this form. `);
    }

    const sectionIndex = formTemplate.sections.findIndex(
      (section) => section.id === sectionId,
    );

    if (sectionIndex === -1) {
      throw new NotFoundException(
        `section with id ${sectionId} not found in formTemplate with id ${formTemplateId}`,
      );
    }

    const dataIndex = formTemplate.sections[sectionIndex].data.findIndex(
      (data) => data.id === dataId,
    );

    if (dataIndex === -1) {
      throw new NotFoundException(
        `data with id ${dataId} not found in section with id ${sectionId} in formTemplate with id ${formTemplateId}`,
      );
    }

    formTemplate.sections[sectionIndex].data.splice(dataIndex, 1);

    const newFormTemplate = await this.createNewFormFromExistingTemplate(
      artistId,
      { sections: formTemplate.toObject().sections, formTemplateId },
    );

    return newFormTemplate;
  }

  /** A service this artist can put forms on: a shared one or their own. */
  private async assertServiceUsable(artistId: string, serviceIds: number[]) {
    const ids = Array.from(new Set(serviceIds.map(Number)));
    if (!ids.length) return ids;
    const found = await this.serviceModel
      .find({
        id: { $in: ids },
        $or: [{ artistId: null }, { artistId, isDeleted: { $ne: true } }],
      })
      .select('id')
      .lean();
    const ok = new Set(found.map((s) => s.id));
    const missing = ids.filter((id) => !ok.has(id));
    if (missing.length) {
      throw new NotFoundException(`service with id ${missing[0]} not found`);
    }
    return ids;
  }

  /**
   * The first version of a form the artist built themselves, from scratch or
   * from a scanned paper form. Edits after this go through the usual
   * versioning, same as library forms.
   */
  async createCustomForm(artistId: string, dto: CreateCustomFormDto) {
    const services = await this.assertServiceUsable(
      artistId,
      dto.services ?? [],
    );
    const sections = buildCustomFormSections(dto.sections);
    if (!sections.some((section) => section.data.length > 0)) {
      throw new BadRequestException('Add at least one question or paragraph');
    }

    const slug =
      dto.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'form';

    return this.formTemplateModel.create({
      id: `custom-${slug}-${randomUUID().slice(0, 8)}`,
      artistId,
      title: dto.title,
      type: dto.type,
      services,
      sections,
      tags: ['custom', ...(dto.source === 'scan' ? ['scanned'] : [])],
      order: 1000,
      versionNumber: 0,
      rootFormTemplateId: null,
      parentFormTemplateId: null,
      usesServicesArrayVersioning: false,
      isDeleted: false,
    });
  }

  /** The library form (or the artist's own) a version belongs to. */
  private async findFormForArtist(artistId: string, formTemplateId: string) {
    const form = await this.formTemplateModel.findOne({ id: formTemplateId });
    const rootId = form?.rootFormTemplateId ?? form?.id;
    const root = rootId
      ? await this.formTemplateModel.findOne({
          id: rootId,
          versionNumber: 0,
          $or: [{ artistId: null }, { artistId }],
        })
      : null;
    if (!form || !root || (form.artistId && form.artistId !== artistId)) {
      throw new NotFoundException(`form with id ${formTemplateId} not found`);
    }
    const latest = await this.getLatestFormTemplateByArtist(artistId, root.id);
    return { root, latest: latest ?? root };
  }

  /**
   * Puts a form on one of the artist's services, so clients booking it get
   * the form. Works for library forms (the artist gets their own copy) and
   * brings back a form they had deleted.
   */
  async addServiceToForm(
    artistId: string,
    formTemplateId: string,
    serviceId: number,
  ) {
    await this.assertServiceUsable(artistId, [serviceId]);
    const { root, latest } = await this.findFormForArtist(
      artistId,
      formTemplateId,
    );

    if (latest.isDeleted) {
      return this.createNewFormFromExistingTemplate(
        artistId,
        { formTemplateId: root.id, sections: latest.toObject().sections },
        { skipChangeDetection: true, services: [serviceId], restore: true },
      );
    }

    const current = (latest.services ?? []).map(Number);
    if (current.includes(Number(serviceId))) return latest;

    return this.updateServicesForFormTemplate(latest.id, artistId, [
      ...current,
      Number(serviceId),
    ]);
  }

  /** Takes a form off one service; it stays on any others it is on. */
  async removeServiceFromForm(
    artistId: string,
    formTemplateId: string,
    serviceId: number,
  ) {
    const { latest } = await this.findFormForArtist(artistId, formTemplateId);
    if (latest.isDeleted) {
      throw new NotFoundException(`form with id ${formTemplateId} not found`);
    }

    const current = (latest.services ?? []).map(Number);
    if (!current.includes(Number(serviceId))) return latest;

    return this.updateServicesForFormTemplate(
      latest.id,
      artistId,
      current.filter((id) => id !== Number(serviceId)),
    );
  }

  /** Every form a client booking this service gets, of every kind. */
  async getFormsForService(artistId: string, serviceId: number) {
    return this.collectForms(artistId, [Number(serviceId)], { allTypes: true });
  }

  @OnEvent('form-template.deleted', { async: true })
  async handleFilledFormSubmittedEvent(event: FormTemplateDeletedEvent) {
    /* checks if there are services the artists offers with no valid forms and removes it from the artist's services */
    try {
      const { artistId } = event.payload;

      const artist = await this.artistModel.findOne({ userId: artistId });
      if (!artist) {
        return;
      }

      const servicesToFormCountMap = artist.services.reduce(
        (acc: { [key: string]: number }, service) => {
          acc[service.id.toString()] = 0;
          return acc;
        },
        {},
      );

      const artistsFormTemplates = await this.getArtistFormTemplates(artist);

      for (const formTemplate of artistsFormTemplates) {
        for (const serviceId of formTemplate.services) {
          if (serviceId.toString() in servicesToFormCountMap) {
            servicesToFormCountMap[serviceId.toString()] += 1;
          }
        }
      }

      /* No valid form exists for these services. A service the artist
       * created stays: they made it on purpose and may add forms later. */
      const servicesToRemove = Object.keys(servicesToFormCountMap).filter(
        (serviceId) =>
          servicesToFormCountMap[serviceId] === 0 &&
          !isCustomServiceId(Number(serviceId)),
      );

      if (servicesToRemove.length > 0) {
        const newArtistsServices = artist.services.filter(
          (service) => !servicesToRemove.includes(service.id.toString()),
        );
        artist.services = newArtistsServices;
        await artist.save();
      }
    } catch {
      console.log('error in form-template.deleted event', {
        payload: event.payload,
      });
    }
  }
}
