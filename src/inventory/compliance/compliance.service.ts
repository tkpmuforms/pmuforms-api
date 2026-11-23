import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { randomUUID } from 'node:crypto';
import {
  ComplianceDocument,
  ComplianceDocumentDocument,
  InventoryBatch,
  InventoryBatchDocument,
  InventorySettingsDocument,
  Manufacturer,
  ManufacturerDocument,
} from 'src/database/schema';
import { BatchHold } from 'src/enums';
import { FirebaseService } from 'src/firebase/firebase.service';
import { batchStatus } from '../batch-status';
import { CatalogService } from '../catalog.service';
import { InventoryClockService } from '../inventory-clock.service';
import { keyOf, toDateOnly } from '../quantities';
import {
  ChecklistItem,
  COMPLIANCE_DISCLAIMER,
  ComplianceSection,
  DEFAULT_CHECKLISTS,
  DOCUMENT_MIME_TYPES,
  DOCUMENT_TYPES,
  DocumentLevel,
  DocumentStatus,
  documentType,
  EVIDENCE_LABELS,
  EvidenceKind,
  FDA_RESOURCES,
  MAX_DOCUMENT_BYTES,
  PROVIDED_STATUSES,
  ReviewStatus,
  SECTION_LABELS,
  STATUS_LABELS,
  STATUS_RANK,
} from './compliance.constants';
import {
  CreateDocumentDto,
  DocumentDetailsDto,
  ReviewDocumentDto,
} from './dto';

export interface UploadedDocumentFile {
  buffer: Buffer;
  mimetype: string;
  size: number;
  originalname?: string;
}

type BatchLite = Omit<InventoryBatch, 'ledger'>;

// documents within this many days of expiring are flagged
const DOCUMENT_EXPIRY_WARNING_DAYS = 30;

const optionalDate = (value: string | undefined, field: string) =>
  value ? toDateOnly(value, field) : undefined;

/**
 * The Product Compliance Passport: documents for a product and for each of
 * its batches, who reviewed them, and what's still missing. It records and
 * organises evidence; it never decides a product is approved, safe or
 * compliant.
 */
@Injectable()
export class ComplianceService {
  private readonly logger = new Logger(ComplianceService.name);

  constructor(
    @InjectModel('compliance-documents')
    private documentModel: Model<ComplianceDocumentDocument>,
    @InjectModel('inventory-batches')
    private batchModel: Model<InventoryBatchDocument>,
    @InjectModel('manufacturers')
    private manufacturerModel: Model<ManufacturerDocument>,
    @InjectModel('inventory-settings')
    private settingsModel: Model<InventorySettingsDocument>,
    private readonly catalog: CatalogService,
    private readonly clock: InventoryClockService,
    private readonly firebase: FirebaseService,
  ) {}

  // ---------------------------------------------------------------- status

  /** What a document shows as today. Expiry is worked out, never stored. */
  static status(
    doc: Pick<ComplianceDocument, 'reviewStatus' | 'expirationDate'>,
    today: string,
  ) {
    if (doc.reviewStatus === ReviewStatus.SUPERSEDED) {
      return DocumentStatus.SUPERSEDED;
    }
    if (doc.reviewStatus === ReviewStatus.REJECTED) {
      return DocumentStatus.REJECTED;
    }
    if (doc.expirationDate && doc.expirationDate < today) {
      return DocumentStatus.EXPIRED;
    }
    return doc.reviewStatus as unknown as DocumentStatus;
  }

  present(doc: ComplianceDocument, today: string) {
    const type = documentType(doc.docType);
    const status = ComplianceService.status(doc, today);
    const soon = addDaysText(today, DOCUMENT_EXPIRY_WARNING_DAYS);
    return {
      id: doc.id,
      productId: doc.productId,
      batchId: doc.batchId ?? null,
      level: (doc.batchId ? 'batch' : 'product') as DocumentLevel,
      docType: doc.docType,
      docTypeLabel: type?.label ?? doc.docType,
      section: doc.section,
      evidenceKind: doc.evidenceKind,
      evidenceLabel:
        EVIDENCE_LABELS[doc.evidenceKind as EvidenceKind] ?? doc.evidenceKind,
      caveat: type?.caveat ?? null,
      title: doc.title,
      issuer: doc.issuer ?? null,
      documentNumber: doc.documentNumber ?? null,
      issueDate: doc.issueDate ?? null,
      expirationDate: doc.expirationDate ?? null,
      expiresSoon:
        status !== DocumentStatus.EXPIRED &&
        !!doc.expirationDate &&
        doc.expirationDate <= soon,
      notes: doc.notes ?? null,
      file: doc.file
        ? {
            name: doc.file.name,
            contentType: doc.file.contentType,
            size: doc.file.size,
            uploadedAt: doc.file.uploadedAt,
          }
        : null,
      testing: doc.testing ?? null,
      regulatory: doc.regulatory ?? null,
      status,
      statusLabel: STATUS_LABELS[status],
      lastReview: doc.lastReview ?? null,
      supersedesId: doc.supersedesId ?? null,
      supersededById: doc.supersededById ?? null,
      history: doc.history ?? [],
      uploadedBy: doc.uploadedBy,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    };
  }

  // ------------------------------------------------------------- documents

  async create(artistId: string, by: string, dto: CreateDocumentDto) {
    if (dto.requestId) {
      const replay = await this.documentModel
        .findOne({ artistId, id: dto.requestId })
        .lean<ComplianceDocument>();
      if (replay) return this.get(artistId, replay.id);
    }

    await this.catalog.findProduct(artistId, dto.productId);
    const type = documentType(dto.docType);
    if (!type) throw new BadRequestException('Choose a document type');

    const level: DocumentLevel = dto.batchId ? 'batch' : 'product';
    if (!type.levels.includes(level)) {
      throw new BadRequestException(
        level === 'batch'
          ? `A ${type.label} applies to the whole product, not one batch.`
          : `A ${type.label} belongs to a specific batch. Choose the batch.`,
      );
    }
    if (dto.batchId) {
      const batch = await this.batchModel
        .findOne({ artistId, id: dto.batchId })
        .select('productId')
        .lean();
      if (!batch || batch.productId !== dto.productId) {
        throw new BadRequestException('That batch is not part of this product');
      }
    }

    const details = this.details(dto, type.id);

    let supersedes: ComplianceDocument | null = null;
    if (dto.supersedesId) {
      supersedes = await this.documentModel
        .findOne({ artistId, id: dto.supersedesId })
        .lean<ComplianceDocument>();
      if (
        !supersedes ||
        supersedes.productId !== dto.productId ||
        (supersedes.batchId ?? null) !== (dto.batchId ?? null)
      ) {
        throw new BadRequestException(
          'The document being replaced must be for the same product and batch',
        );
      }
      if (supersedes.reviewStatus === ReviewStatus.SUPERSEDED) {
        throw new BadRequestException(
          'That document has already been replaced',
        );
      }
    }

    const now = new Date();
    const id = dto.requestId ?? randomUUID();
    try {
      await this.documentModel.create({
        ...details,
        id,
        artistId,
        productId: dto.productId,
        batchId: dto.batchId ?? null,
        docType: type.id,
        section: type.section,
        reviewStatus: ReviewStatus.UPLOADED,
        supersedesId: supersedes?.id,
        uploadedBy: by,
        history: [
          { action: 'uploaded', toStatus: ReviewStatus.UPLOADED, by, at: now },
        ],
      });
    } catch (error: any) {
      if (error?.code === 11000) return this.get(artistId, id);
      throw error;
    }

    if (supersedes) {
      await this.documentModel.updateOne(
        {
          artistId,
          id: supersedes.id,
          reviewStatus: { $ne: ReviewStatus.SUPERSEDED },
        },
        {
          $set: { reviewStatus: ReviewStatus.SUPERSEDED, supersededById: id },
          $push: {
            history: {
              action: 'superseded',
              fromStatus: supersedes.reviewStatus,
              toStatus: ReviewStatus.SUPERSEDED,
              by,
              at: now,
              notes: `Replaced by "${details.title}"`,
            },
          },
        },
      );
    }
    return this.get(artistId, id);
  }

  /**
   * Edits a document's details. Changing what a reviewed document says
   * sends it back for review, since the review was of the old content.
   */
  async update(
    artistId: string,
    by: string,
    id: string,
    dto: DocumentDetailsDto,
  ) {
    const doc = await this.find(artistId, id);
    if (doc.reviewStatus === ReviewStatus.SUPERSEDED) {
      throw new BadRequestException(
        'This document has been replaced; edit the newer version instead.',
      );
    }
    const details = this.details(dto, doc.docType);
    const changed = (Object.keys(details) as (keyof typeof details)[]).filter(
      (key) =>
        JSON.stringify(details[key] ?? null) !==
        JSON.stringify(doc[key] ?? null),
    );
    if (!changed.length) return this.get(artistId, id);

    const wasReviewed = [ReviewStatus.REVIEWED, ReviewStatus.VERIFIED].includes(
      doc.reviewStatus as ReviewStatus,
    );
    const now = new Date();
    const history: Record<string, unknown>[] = [
      {
        action: 'edited',
        by,
        at: now,
        notes: `Changed: ${changed.map(fieldLabel).join(', ')}`,
      },
    ];
    if (wasReviewed) {
      history.push({
        action: 'status',
        fromStatus: doc.reviewStatus,
        toStatus: ReviewStatus.PENDING_REVIEW,
        by,
        at: now,
        notes: 'Edited after review, so it needs reviewing again',
      });
    }

    const unset = Object.fromEntries(
      (Object.keys(details) as (keyof typeof details)[])
        .filter((key) => details[key] === undefined)
        .map((key) => [key, 1]),
    );
    const set = Object.fromEntries(
      Object.entries(details).filter(([, value]) => value !== undefined),
    );
    const result = await this.documentModel.updateOne(
      { artistId, id, reviewStatus: doc.reviewStatus },
      {
        $set: {
          ...set,
          ...(wasReviewed && { reviewStatus: ReviewStatus.PENDING_REVIEW }),
        },
        ...(Object.keys(unset).length && { $unset: unset }),
        $push: { history: { $each: history } },
      },
    );
    if (!result.matchedCount) {
      throw new ConflictException(
        'This document was just changed by someone else. Reload and try again.',
      );
    }
    return this.get(artistId, id);
  }

  /** Records a review. Nothing is ever marked verified automatically. */
  async review(
    artistId: string,
    by: string,
    id: string,
    dto: ReviewDocumentDto,
  ) {
    const doc = await this.find(artistId, id);
    if (doc.reviewStatus === ReviewStatus.SUPERSEDED) {
      throw new BadRequestException(
        'This document has been replaced by a newer one.',
      );
    }
    const method = dto.method?.trim() || undefined;
    const notes = dto.notes?.trim() || undefined;
    if (dto.status === ReviewStatus.VERIFIED && !method) {
      throw new BadRequestException(
        'Say how it was verified against the issuer, e.g. "Confirmed with the lab by email".',
      );
    }
    if (
      dto.status === ReviewStatus.VERIFIED &&
      !doc.file &&
      !doc.regulatory?.reference
    ) {
      throw new BadRequestException(
        'Attach the document (or record its registration reference) before verifying it.',
      );
    }
    if (dto.status === ReviewStatus.REJECTED && !notes) {
      throw new BadRequestException('Add a note saying why it was rejected.');
    }

    const at = new Date();
    const result = await this.documentModel.updateOne(
      { artistId, id, reviewStatus: doc.reviewStatus },
      {
        $set: {
          reviewStatus: dto.status,
          lastReview: { by, at, method, notes },
        },
        $push: {
          history: {
            action: 'status',
            fromStatus: doc.reviewStatus,
            toStatus: dto.status,
            by,
            at,
            method,
            notes,
          },
        },
      },
    );
    if (!result.matchedCount) {
      throw new ConflictException(
        'This document was just changed by someone else. Reload and try again.',
      );
    }
    return this.get(artistId, id);
  }

  /**
   * Stores the file privately. A file can be swapped while the document
   * hasn't been reviewed yet; after that, upload a new version instead.
   */
  async attachFile(
    artistId: string,
    by: string,
    id: string,
    file?: UploadedDocumentFile,
  ) {
    if (!file?.buffer?.length)
      throw new BadRequestException('No file was uploaded.');
    if (!DOCUMENT_MIME_TYPES.includes(file.mimetype)) {
      throw new BadRequestException(
        'Upload a PDF or a photo (JPG, PNG, WebP or HEIC).',
      );
    }
    if (file.size > MAX_DOCUMENT_BYTES) {
      throw new BadRequestException('Documents must be 20 MB or smaller.');
    }

    const doc = await this.find(artistId, id);
    if (doc.file && doc.reviewStatus !== ReviewStatus.UPLOADED) {
      throw new BadRequestException(
        'This document has been reviewed. Upload a new version to replace it.',
      );
    }
    if (doc.reviewStatus === ReviewStatus.SUPERSEDED) {
      throw new BadRequestException(
        'This document has been replaced by a newer one.',
      );
    }

    const name = safeFileName(file.originalname, file.mimetype);
    const path = `inventory/${artistId}/documents/${id}/${randomUUID()}-${name}`;
    await this.firebase.uploadPrivateFile({
      path,
      data: file.buffer,
      contentType: file.mimetype,
    });

    const at = new Date();
    const result = await this.documentModel.updateOne(
      {
        artistId,
        id,
        reviewStatus: ReviewStatus.UPLOADED,
        ...(doc.file ? { 'file.path': doc.file.path } : { file: null }),
      },
      {
        $set: {
          file: {
            path,
            name,
            contentType: file.mimetype,
            size: file.size,
            uploadedAt: at,
            uploadedBy: by,
          },
        },
        $push: {
          history: {
            action: 'file',
            by,
            at,
            notes: doc.file
              ? `Replaced ${doc.file.name} with ${name}`
              : `Attached ${name}`,
          },
        },
      },
    );
    if (!result.matchedCount) {
      await this.firebase.deleteFileFromBucket(path).catch(() => undefined);
      throw new ConflictException(
        'This document was just changed by someone else. Reload and try again.',
      );
    }
    // the previous file stays in storage, so the history stays openable
    return this.get(artistId, id);
  }

  /** A link to the file that works for 10 minutes. */
  async fileUrl(artistId: string, id: string, download = false) {
    const doc = await this.find(artistId, id);
    if (!doc.file)
      throw new NotFoundException('No file is attached to this document');
    const url = await this.firebase.signedUrl(doc.file.path, {
      minutes: 10,
      fileName: doc.file.name,
      download,
    });
    return { url, expiresInSeconds: 600 };
  }

  async get(artistId: string, id: string) {
    const [doc, today] = await Promise.all([
      this.find(artistId, id),
      this.clock.today(artistId),
    ]);
    return this.present(doc, today);
  }

  async listForProduct(artistId: string, productId: string, batchId?: string) {
    const [docs, today] = await Promise.all([
      this.documentModel
        .find({
          artistId,
          productId,
          ...(batchId !== undefined && { batchId }),
        })
        .sort({ createdAt: -1 })
        .lean<ComplianceDocument[]>(),
      this.clock.today(artistId),
    ]);
    return docs.map((d) => this.present(d, today));
  }

  /** A batch's own documents, plus the product documents that cover it. */
  async documentsForBatch(artistId: string, batchId: string) {
    const batch = await this.batchModel
      .findOne({ artistId, id: batchId })
      .select('productId')
      .lean();
    if (!batch) throw new NotFoundException('Batch not found');
    const docs = await this.listForProduct(artistId, batch.productId);
    return {
      batch: docs.filter((d) => d.batchId === batchId),
      product: docs.filter((d) => d.batchId === null),
    };
  }

  /**
   * References to the documents on file for a product and batch, saved
   * with a client treatment so the record shows what was on file then.
   */
  async snapshotFor(artistId: string, productId: string, batchId: string) {
    const [docs, today] = await Promise.all([
      this.documentModel
        .find({
          artistId,
          productId,
          batchId: { $in: [null, batchId] },
          reviewStatus: { $ne: ReviewStatus.SUPERSEDED },
        })
        .select('id title docType batchId reviewStatus expirationDate')
        .lean<ComplianceDocument[]>(),
      this.clock.today(artistId),
    ]);
    return docs.map((d) => ({
      id: d.id,
      title: d.title,
      docType: d.docType,
      level: d.batchId ? 'batch' : 'product',
      status: ComplianceService.status(d, today),
      expirationDate: d.expirationDate ?? null,
    }));
  }

  private async find(artistId: string, id: string) {
    const doc = await this.documentModel
      .findOne({ artistId, id })
      .lean<ComplianceDocument>();
    if (!doc) throw new NotFoundException('Document not found');
    return doc;
  }

  private details(dto: DocumentDetailsDto, docType: string) {
    const type = documentType(docType);
    if (!type) throw new BadRequestException('Choose a document type');
    if (!type.evidence.includes(dto.evidenceKind)) {
      throw new BadRequestException(
        `"${EVIDENCE_LABELS[dto.evidenceKind]}" doesn't fit a ${type.label}. ${
          type.caveat ?? ''
        }`.trim(),
      );
    }
    if (dto.testing && !type.testing) {
      throw new BadRequestException(
        `A ${type.label} doesn't have test results.`,
      );
    }
    if (dto.regulatory && !type.regulatory) {
      throw new BadRequestException(
        `A ${type.label} doesn't have registration details.`,
      );
    }
    const program = dto.regulatory?.program?.trim();
    if (program && /\bVCRP\b|voluntary cosmetic registration/i.test(program)) {
      throw new BadRequestException(
        "The FDA's Voluntary Cosmetic Registration Program (VCRP) has been discontinued, so it can't be recorded as a current registration. Record the MoCRA facility registration or product listing instead.",
      );
    }

    const issueDate = optionalDate(dto.issueDate, 'Issue date');
    const expirationDate = optionalDate(dto.expirationDate, 'Expiration date');
    if (issueDate && expirationDate && expirationDate < issueDate) {
      throw new BadRequestException(
        'The expiration date is before the issue date.',
      );
    }

    return {
      evidenceKind: dto.evidenceKind,
      title: dto.title.trim(),
      issuer: dto.issuer?.trim() || undefined,
      documentNumber: dto.documentNumber?.trim() || undefined,
      issueDate,
      expirationDate,
      notes: dto.notes?.trim() || undefined,
      testing: dto.testing
        ? {
            laboratory: dto.testing.laboratory?.trim() || undefined,
            testedDate: optionalDate(dto.testing.testedDate, 'Testing date'),
            method: dto.testing.method?.trim() || undefined,
            results: (dto.testing.results ?? []).map((r) => ({
              analyte: r.analyte.trim(),
              result: r.result.trim(),
              unit: r.unit?.trim() || undefined,
              detectionLimit: r.detectionLimit?.trim() || undefined,
              specification: r.specification?.trim() || undefined,
            })),
            scope: dto.testing.scope?.trim() || undefined,
            limitations: dto.testing.limitations?.trim() || undefined,
          }
        : undefined,
      regulatory: dto.regulatory
        ? {
            program,
            reference: dto.regulatory.reference?.trim() || undefined,
            responsibleOrganization:
              dto.regulatory.responsibleOrganization?.trim() || undefined,
            submittedDate: optionalDate(
              dto.regulatory.submittedDate,
              'Submission date',
            ),
            lastUpdatedDate: optionalDate(
              dto.regulatory.lastUpdatedDate,
              'Last updated date',
            ),
            verificationSource:
              dto.regulatory.verificationSource?.trim() || undefined,
          }
        : undefined,
    };
  }

  // ------------------------------------------------------------ checklists

  /** The recommended documents for a category: the artist's, or the default. */
  async checklistFor(
    artistId: string,
    categoryId: string,
  ): Promise<ChecklistItem[]> {
    const settings = await this.clock.settings(artistId);
    return (
      settings.checklists?.[categoryId] ?? DEFAULT_CHECKLISTS[categoryId] ?? []
    );
  }

  async getChecklist(artistId: string, categoryId: string) {
    const name = await this.catalog.categoryName(artistId, categoryId);
    const settings = await this.clock.settings(artistId);
    const custom = settings.checklists?.[categoryId];
    return {
      categoryId,
      categoryName: name,
      isDefault: !custom,
      items: (custom ?? DEFAULT_CHECKLISTS[categoryId] ?? []).map(describeItem),
    };
  }

  async setChecklist(
    artistId: string,
    categoryId: string,
    items: ChecklistItem[],
  ) {
    await this.catalog.categoryName(artistId, categoryId);
    const seen = new Set<string>();
    const clean: ChecklistItem[] = [];
    for (const item of items) {
      const type = documentType(item.docType);
      if (!type)
        throw new BadRequestException(`Unknown document type: ${item.docType}`);
      if (!type.levels.includes(item.level)) {
        throw new BadRequestException(
          `A ${type.label} can't be requested per ${item.level}.`,
        );
      }
      const key = `${item.docType}:${item.level}`;
      if (!seen.has(key)) {
        seen.add(key);
        clean.push({ docType: item.docType, level: item.level });
      }
    }
    await this.settingsModel.updateOne(
      { artistId },
      { $set: { [`checklists.${categoryId}`]: clean } },
      { upsert: true },
    );
    return this.getChecklist(artistId, categoryId);
  }

  async resetChecklist(artistId: string, categoryId: string) {
    await this.catalog.categoryName(artistId, categoryId);
    await this.settingsModel.updateOne(
      { artistId },
      { $unset: { [`checklists.${categoryId}`]: 1 } },
    );
    return this.getChecklist(artistId, categoryId);
  }

  // -------------------------------------------------------------- passport

  /**
   * Everything on file for a product: each section's recommended documents
   * and their individual statuses, other documents, and each batch's own
   * documents. Never a single pass/fail badge.
   */
  async passport(artistId: string, productId: string) {
    const product = await this.catalog.getProduct(artistId, productId);
    const [docs, checklist, manufacturer, batches, context] = await Promise.all(
      [
        this.documentModel
          .find({ artistId, productId })
          .sort({ createdAt: -1 })
          .lean<ComplianceDocument[]>(),
        this.checklistFor(artistId, product.categoryId),
        product.manufacturerId
          ? this.manufacturerModel
              .findOne({ artistId, id: product.manufacturerId })
              .lean<Manufacturer>()
          : null,
        this.batchModel
          .find({ artistId, productId })
          .select('-ledger')
          .sort({ expirationDate: 1 })
          .lean<BatchLite[]>(),
        this.clock.context(artistId),
      ],
    );
    const today = context.today;
    const presented = docs.map((d) => this.present(d, today));
    const productDocs = presented.filter((d) => d.batchId === null);

    const productItems = checklist
      .filter((i) => i.level === 'product')
      .map((item) => checklistEntry(item, productDocs));
    const provided = productItems.filter((i) => i.provided).length;

    const sections = Object.values(ComplianceSection)
      .filter((s) => s !== ComplianceSection.BATCH)
      .map((section) => {
        const items = productItems.filter((i) => i.section === section);
        const listed = new Set(items.map((i) => i.docType));
        return {
          id: section,
          label: SECTION_LABELS[section],
          items,
          // on file but not on the checklist (superseded ones are in history)
          otherDocuments: productDocs.filter(
            (d) =>
              d.section === section &&
              !listed.has(d.docType) &&
              d.status !== DocumentStatus.SUPERSEDED,
          ),
        };
      });

    const batchItems = checklist.filter((i) => i.level === 'batch');
    const batchSections = batches.map((batch) => {
      const own = presented.filter((d) => d.batchId === batch.id);
      const items = batchItems.map((item) => checklistEntry(item, own));
      const listed = new Set(items.map((i) => i.docType));
      return {
        batchId: batch.id,
        lotNumber: batch.lotNumber,
        expirationDate: batch.expirationDate,
        status: batchStatus(batch, today, context.warningDays),
        hold: batch.hold ?? null,
        items,
        provided: items.filter((i) => i.provided).length,
        requested: items.length,
        otherDocuments: own.filter(
          (d) =>
            !listed.has(d.docType) && d.status !== DocumentStatus.SUPERSEDED,
        ),
      };
    });

    return {
      disclaimer: COMPLIANCE_DISCLAIMER,
      resources: FDA_RESOURCES,
      product: {
        id: product.id,
        name: product.name,
        brand: product.brand ?? null,
        description: product.description ?? null,
        countryOfManufacture: product.countryOfManufacture ?? null,
        categoryId: product.categoryId,
        categoryName: product.categoryName,
        status: product.status,
      },
      manufacturer: manufacturer ? presentManufacturer(manufacturer) : null,
      manufacturerMissing: missingManufacturerInfo(manufacturer),
      ingredients: product.ingredients ?? [],
      ingredientDocumentation:
        productItems.find((i) => i.docType === 'ingredient-list')?.status ??
        bestStatus(productDocs.filter((d) => d.docType === 'ingredient-list')),
      completeness: {
        provided,
        requested: productItems.length,
        label: `Product documentation: ${provided} of ${productItems.length} requested items provided`,
      },
      sections,
      batches: batchSections,
      superseded: presented.filter(
        (d) => d.status === DocumentStatus.SUPERSEDED,
      ),
    };
  }

  // ------------------------------------------------------------- receiving

  /**
   * Warnings to show before receiving stock. They are reminders based on
   * what's on file and the artist's checklist; they never block receiving.
   */
  async receivingCheck(
    artistId: string,
    productId: string,
    lot: { lotNumber?: string; expirationDate?: string } = {},
  ) {
    const passport = await this.passport(artistId, productId);
    const today = await this.clock.today(artistId);
    const warnings: { code: string; message: string }[] = [];

    if (!PROVIDED_STATUSES.includes(passport.ingredientDocumentation)) {
      warnings.push({
        code: 'no_ingredient_documentation',
        message: passport.ingredients.length
          ? 'Ingredients are entered, but no ingredient list document is on file.'
          : 'No ingredient documentation is on file for this product.',
      });
    }
    if (passport.manufacturerMissing.length) {
      warnings.push({
        code: 'missing_manufacturer_information',
        message: passport.manufacturer
          ? `Manufacturer details missing: ${passport.manufacturerMissing.join(', ')}.`
          : 'No manufacturer is recorded for this product.',
      });
    }

    const expiredDocs = passport.sections
      .flatMap((s) => [
        ...s.items.flatMap((i) => i.documents),
        ...s.otherDocuments,
      ])
      .filter((d) => d.status === DocumentStatus.EXPIRED);
    const uniqueExpired = [
      ...new Map(expiredDocs.map((d) => [d.id, d])).values(),
    ];
    if (uniqueExpired.length) {
      warnings.push({
        code: 'documents_expired',
        message: `Expired: ${uniqueExpired.map((d) => d.title).join(', ')}.`,
      });
    }

    const missing = passport.sections.flatMap((s) =>
      s.items.filter((i) => i.status === DocumentStatus.NOT_PROVIDED),
    );
    if (missing.length) {
      warnings.push({
        code: 'recommended_documents_missing',
        message: `Not provided: ${missing.map((i) => i.label).join(', ')}.`,
      });
    }

    let existingBatch: (typeof passport.batches)[number] | undefined;
    if (lot.lotNumber?.trim()) {
      const key = keyOf(lot.lotNumber);
      const found = await this.batchModel
        .findOne({ artistId, productId, lotKey: key })
        .select('id')
        .lean();
      existingBatch = passport.batches.find((b) => b.batchId === found?.id);
    }

    if (existingBatch?.hold?.status === BatchHold.RECALLED) {
      warnings.push({
        code: 'batch_recalled',
        message: `Lot ${existingBatch.lotNumber} has been recalled.`,
      });
    } else if (existingBatch?.hold?.status === BatchHold.QUARANTINED) {
      warnings.push({
        code: 'batch_quarantined',
        message: `Lot ${existingBatch.lotNumber} is quarantined.`,
      });
    }

    const expiration = lot.expirationDate
      ? toDateOnly(lot.expirationDate, 'Expiration date')
      : existingBatch?.expirationDate;
    if (expiration && expiration < today) {
      warnings.push({
        code: 'batch_expired',
        message: `This batch expired on ${expiration}.`,
      });
    }

    const batchDocs = existingBatch
      ? existingBatch.items.flatMap((i) => i.documents).length +
        existingBatch.otherDocuments.length
      : 0;
    if (!batchDocs) {
      warnings.push({
        code: 'no_batch_documentation',
        message: existingBatch
          ? `No batch-specific documents are on file for lot ${existingBatch.lotNumber}.`
          : 'No batch-specific documents yet. You can add the batch’s COA or test reports after receiving it.',
      });
    }

    return {
      warnings,
      completeness: passport.completeness,
      existingBatchId: existingBatch?.batchId ?? null,
      batchChecklist: (
        await this.checklistFor(artistId, passport.product.categoryId)
      )
        .filter((i) => i.level === 'batch')
        .map(describeItem),
      disclaimer: passport.disclaimer,
    };
  }

  /** All document types, for pickers. */
  static catalog() {
    return {
      sections: Object.values(ComplianceSection).map((id) => ({
        id,
        label: SECTION_LABELS[id],
      })),
      documentTypes: DOCUMENT_TYPES,
      evidenceKinds: Object.values(EvidenceKind).map((id) => ({
        id,
        label: EVIDENCE_LABELS[id],
      })),
      statuses: Object.values(DocumentStatus).map((id) => ({
        id,
        label: STATUS_LABELS[id],
      })),
      disclaimer: COMPLIANCE_DISCLAIMER,
      resources: FDA_RESOURCES,
    };
  }
}

// ----------------------------------------------------------------- helpers

type PresentedDoc = ReturnType<ComplianceService['present']>;

function bestStatus(docs: PresentedDoc[]): DocumentStatus {
  for (const status of STATUS_RANK) {
    if (docs.some((d) => d.status === status)) return status;
  }
  return DocumentStatus.NOT_PROVIDED;
}

function describeItem(item: ChecklistItem) {
  const type = documentType(item.docType);
  return {
    ...item,
    label: type?.label ?? item.docType,
    section: type?.section ?? ComplianceSection.SAFETY,
  };
}

function checklistEntry(item: ChecklistItem, docs: PresentedDoc[]) {
  const matching = docs.filter(
    (d) => d.docType === item.docType && d.status !== DocumentStatus.SUPERSEDED,
  );
  const status = bestStatus(matching);
  return {
    ...describeItem(item),
    status,
    statusLabel: STATUS_LABELS[status],
    provided: PROVIDED_STATUSES.includes(status),
    documents: matching,
  };
}

function presentManufacturer(m: Manufacturer) {
  return {
    id: m.id,
    name: m.name,
    address: m.address ?? null,
    country: m.country ?? null,
    website: m.website ?? null,
    contact: m.contact ?? null,
    supportEmail: m.supportEmail ?? null,
    registrationInfo: m.registrationInfo ?? null,
    responsiblePerson: m.responsiblePerson ?? null,
  };
}

function missingManufacturerInfo(m: Manufacturer | null) {
  if (!m) return ['manufacturer'];
  const missing: string[] = [];
  if (!m.address) missing.push('address');
  if (!m.website) missing.push('website');
  if (!m.contact && !m.supportEmail) missing.push('contact');
  return missing;
}

const FIELD_LABELS: Record<string, string> = {
  evidenceKind: 'evidence type',
  title: 'title',
  issuer: 'issuer',
  documentNumber: 'document number',
  issueDate: 'issue date',
  expirationDate: 'expiration date',
  notes: 'notes',
  testing: 'test details',
  regulatory: 'registration details',
};
const fieldLabel = (key: string) => FIELD_LABELS[key] ?? key;

function addDaysText(date: string, days: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function safeFileName(original: string | undefined, mimetype: string) {
  const ext = mimetype === 'application/pdf' ? 'pdf' : mimetype.split('/')[1];
  const base = (original ?? 'document')
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-z0-9 _-]/gi, '')
    .trim()
    .slice(0, 80);
  return `${base || 'document'}.${ext}`;
}
