import { getModelToken, MongooseModule } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model } from 'mongoose';
import { randomUUID } from 'node:crypto';
import {
  AppointmentSchema,
  ComplianceDocumentSchema,
  CustomerSchema,
  InventoryBatchSchema,
  InventorySettingsSchema,
  ManufacturerSchema,
  ProductCategorySchema,
  ProductSchema,
  ProductUsageSchema,
  ServiceSchema,
  SupplierSchema,
} from 'src/database/schema';
import { FirebaseService } from 'src/firebase/firebase.service';
import { CatalogService } from '../catalog.service';
import { InventoryClockService } from '../inventory-clock.service';
import { InventoryLedgerService } from '../inventory-ledger.service';
import { StockService } from '../stock.service';
import { UsageService } from '../usage.service';
import {
  COMPLIANCE_DISCLAIMER,
  DocumentStatus,
  EvidenceKind,
  ReviewStatus,
} from './compliance.constants';
import { ComplianceService } from './compliance.service';

jest.setTimeout(120_000);

describe('product compliance passport (against MongoDB)', () => {
  let mongo: MongoMemoryServer;
  let moduleRef: TestingModule;
  let compliance: ComplianceService;
  let catalog: CatalogService;
  let stock: StockService;
  let usage: UsageService;
  let appointments: Model<any>;
  let documents: Model<any>;

  const firebase = {
    uploadPrivateFile: jest.fn(async ({ path }) => path),
    signedUrl: jest.fn(
      async (path: string) => `https://signed.example/${path}`,
    ),
    deleteFileFromBucket: jest.fn(async () => undefined),
  };

  const ARTIST = 'artist-c';

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create({ binary: { version: '7.0.14' } });
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongo.getUri(), { dbName: 'compliance-test' }),
        MongooseModule.forFeature([
          { name: 'appointments', schema: AppointmentSchema },
          { name: 'customers', schema: CustomerSchema },
          { name: 'services', schema: ServiceSchema },
          { name: 'product-categories', schema: ProductCategorySchema },
          { name: 'manufacturers', schema: ManufacturerSchema },
          { name: 'suppliers', schema: SupplierSchema },
          { name: 'products', schema: ProductSchema },
          { name: 'inventory-batches', schema: InventoryBatchSchema },
          { name: 'product-usages', schema: ProductUsageSchema },
          { name: 'inventory-settings', schema: InventorySettingsSchema },
          { name: 'compliance-documents', schema: ComplianceDocumentSchema },
        ]),
      ],
      providers: [
        InventoryLedgerService,
        InventoryClockService,
        CatalogService,
        ComplianceService,
        { provide: FirebaseService, useValue: firebase },
        StockService,
        UsageService,
      ],
    }).compile();

    compliance = moduleRef.get(ComplianceService);
    catalog = moduleRef.get(CatalogService);
    stock = moduleRef.get(StockService);
    usage = moduleRef.get(UsageService);
    appointments = moduleRef.get(getModelToken('appointments'));
    documents = moduleRef.get(getModelToken('compliance-documents'));
    await documents.syncIndexes();
  });

  afterAll(async () => {
    await moduleRef?.close();
    await mongo?.stop();
  });

  // ------------------------------------------------------------- helpers

  const pigment = async (name = 'Perma Blend Dark Brown') => {
    const maker = await catalog.createManufacturer(ARTIST, {
      name: 'Perma Blend',
      website: 'https://example.com',
    } as any);
    return catalog.createProduct(ARTIST, ARTIST, {
      name,
      categoryId: 'pmu-pigments',
      inventoryType: 'trackable',
      unit: 'ml',
      manufacturerId: maker.id,
    } as any);
  };

  const receive = (
    productId: string,
    lotNumber = 'DB2026-104',
    expirationDate = '2028-06-30',
  ) =>
    stock.receive(ARTIST, ARTIST, {
      productId,
      lotNumber,
      expirationDate,
      quantity: '10',
    } as any);

  const upload = (productId: string, overrides: Record<string, unknown> = {}) =>
    compliance.create(ARTIST, ARTIST, {
      productId,
      docType: 'ingredient-list',
      evidenceKind: EvidenceKind.MANUFACTURER_STATEMENT,
      title: 'Ingredient list 2026',
      ...overrides,
    } as any);

  const pdf = {
    buffer: Buffer.from('%PDF-1.4 test'),
    mimetype: 'application/pdf',
    size: 13,
    originalname: 'Ingredients (2026).pdf',
  };

  // -------------------------------------------------- acceptance scenarios

  it('Scenario 1: an uploaded ingredient list appears in the passport as Uploaded', async () => {
    const product = await pigment();
    const doc = await upload(product.id);
    await compliance.attachFile(ARTIST, ARTIST, doc.id, pdf);

    const passport = await compliance.passport(ARTIST, product.id);
    const ingredients = passport.sections.find((s) => s.id === 'ingredients');
    const item = ingredients.items.find((i) => i.docType === 'ingredient-list');
    expect(item).toMatchObject({
      status: DocumentStatus.UPLOADED,
      provided: true,
    });
    expect(item.documents[0]).toMatchObject({
      title: 'Ingredient list 2026',
      level: 'product',
      file: expect.objectContaining({ name: 'Ingredients 2026.pdf' }),
    });
    expect(passport.ingredientDocumentation).toBe(DocumentStatus.UPLOADED);

    // stored privately, opened through a short-lived link only
    expect(firebase.uploadPrivateFile).toHaveBeenCalledWith(
      expect.objectContaining({
        path: expect.stringMatching(
          new RegExp(`^inventory/${ARTIST}/documents/${doc.id}/`),
        ),
        contentType: 'application/pdf',
      }),
    );
    const link = await compliance.fileUrl(ARTIST, doc.id);
    expect(link.expiresInSeconds).toBe(600);
    expect(firebase.signedUrl).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ minutes: 10 }),
    );
  });

  it('Scenario 2: a COA belongs to its batch only, never to the other batches', async () => {
    const product = await pigment('Two batch pigment');
    const first = await receive(product.id, 'DB104');
    const second = await receive(product.id, 'DB205');

    await upload(product.id, {
      batchId: first.id,
      docType: 'certificate-of-analysis',
      evidenceKind: EvidenceKind.LABORATORY_REPORT,
      title: 'COA DB104',
      testing: {
        laboratory: 'Example Labs',
        testedDate: '2026-01-15',
        method: 'ICP-MS',
        results: [
          {
            analyte: 'Lead',
            result: '< 0.5',
            unit: 'ppm',
            detectionLimit: '0.5',
            specification: '≤ 10 ppm',
          },
        ],
        scope: 'Heavy metals only',
        limitations: 'Single sample from this batch',
      },
    });

    const passport = await compliance.passport(ARTIST, product.id);
    const [a, b] = passport.batches;
    expect(a.lotNumber).toBe('DB104');
    expect(a.items[0]).toMatchObject({
      docType: 'certificate-of-analysis',
      status: 'uploaded',
    });
    // results kept exactly as reported
    expect(a.items[0].documents[0].testing.results[0]).toMatchObject({
      analyte: 'Lead',
      result: '< 0.5',
      specification: '≤ 10 ppm',
    });
    expect(b.lotNumber).toBe('DB205');
    expect(b.items[0]).toMatchObject({
      status: DocumentStatus.NOT_PROVIDED,
      provided: false,
    });
    // and not shown as a product-wide document either
    expect(passport.sections.flatMap((s) => s.otherDocuments)).toEqual([]);

    const forSecond = await compliance.documentsForBatch(ARTIST, second.id);
    expect(forSecond.batch).toEqual([]);
    expect(
      (await stock.getBatch(ARTIST, first.id)).documents.batch,
    ).toHaveLength(1);
  });

  it('Scenario 3: a review records the reviewer, date, method and status', async () => {
    const product = await pigment('Reviewed pigment');
    const doc = await upload(product.id, {
      docType: 'heavy-metal-testing',
      evidenceKind: EvidenceKind.LABORATORY_REPORT,
      title: 'Heavy metals 2026',
    });
    await compliance.attachFile(ARTIST, ARTIST, doc.id, pdf);

    // never verified without saying how
    await expect(
      compliance.review(ARTIST, ARTIST, doc.id, {
        status: ReviewStatus.VERIFIED,
      } as any),
    ).rejects.toThrow('Say how it was verified');

    const reviewed = await compliance.review(ARTIST, 'reviewer-1', doc.id, {
      status: ReviewStatus.VERIFIED,
      method: 'Confirmed the report number with the lab by email',
      notes: 'Matches lab records',
    } as any);

    expect(reviewed.status).toBe(DocumentStatus.VERIFIED);
    expect(reviewed.statusLabel).toBe('Verified against issuer');
    expect(reviewed.lastReview).toMatchObject({
      by: 'reviewer-1',
      at: expect.any(Date),
      method: 'Confirmed the report number with the lab by email',
    });
    expect(reviewed.history.map((h) => [h.action, h.toStatus ?? null])).toEqual(
      [
        ['uploaded', 'uploaded'],
        ['file', null],
        ['status', 'verified'],
      ],
    );

    // editing what a reviewed document says sends it back for review
    const edited = await compliance.update(ARTIST, ARTIST, doc.id, {
      evidenceKind: EvidenceKind.LABORATORY_REPORT,
      title: 'Heavy metals 2026 (corrected)',
    } as any);
    expect(edited.status).toBe(DocumentStatus.PENDING_REVIEW);
    expect(edited.history.at(-2)).toMatchObject({
      action: 'edited',
      notes: 'Changed: title',
    });
  });

  it('Scenario 4: a product with no safety documents shows each one as not provided', async () => {
    const product = await pigment('Undocumented pigment');
    const passport = await compliance.passport(ARTIST, product.id);

    const safety = passport.sections.find((s) => s.id === 'safety');
    expect(safety.items.map((i) => [i.label, i.statusLabel])).toEqual([
      ['Heavy metal testing', 'Not provided'],
      ['Microbiological testing', 'Not provided'],
      ['Safety substantiation', 'Not provided'],
    ]);
    expect(passport.completeness).toEqual({
      provided: 0,
      requested: 9,
      label: 'Product documentation: 0 of 9 requested items provided',
    });
    expect(passport.disclaimer).toBe(COMPLIANCE_DISCLAIMER);
    // individual statuses, not one overall badge
    expect(JSON.stringify(passport)).not.toMatch(
      /fda.?(approved|compliant)|safety score/i,
    );
  });

  it('Scenario 5: a treatment keeps the batch, expiration and the documents on file then', async () => {
    const product = await pigment('Used pigment');
    const batch = await receive(product.id, 'DB777');
    const coa = await upload(product.id, {
      batchId: batch.id,
      docType: 'certificate-of-analysis',
      evidenceKind: EvidenceKind.LABORATORY_REPORT,
      title: 'COA DB777',
    });
    await upload(product.id, { title: 'Ingredients' });
    const appointment = await appointments.create({
      id: randomUUID(),
      artistId: ARTIST,
      customerId: randomUUID(),
      date: new Date(),
      services: [],
      deleted: false,
    });

    const used = await usage.record(ARTIST, ARTIST, appointment.id, {
      requestId: randomUUID(),
      batchId: batch.id,
      quantity: '0.5',
    } as any);

    expect(used.snapshot).toMatchObject({
      productName: 'Used pigment',
      manufacturerName: 'Perma Blend',
      lotNumber: 'DB777',
      expirationDate: '2028-06-30',
    });
    expect(used.snapshot.documents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: coa.id,
          level: 'batch',
          status: 'uploaded',
        }),
        expect.objectContaining({ title: 'Ingredients', level: 'product' }),
      ]),
    );

    // still there after the product is archived
    await catalog.setArchived(ARTIST, product.id, true);
    const history = await usage.listForCustomer(ARTIST, appointment.customerId);
    expect(history[0].snapshot.documents).toHaveLength(2);
  });

  it('Scenario 6: a recalled batch shows in the passport and warns when receiving it', async () => {
    const product = await pigment('Recalled pigment');
    const batch = await receive(product.id, 'R-1');
    await stock.hold(ARTIST, ARTIST, batch.id, {
      status: 'recalled',
      reason: 'Manufacturer notice',
    });

    const passport = await compliance.passport(ARTIST, product.id);
    expect(passport.batches[0]).toMatchObject({
      status: 'recalled',
      hold: expect.objectContaining({ status: 'recalled' }),
    });

    const check = await compliance.receivingCheck(ARTIST, product.id, {
      lotNumber: 'r-1',
    });
    expect(check.warnings.map((w) => w.code)).toContain('batch_recalled');
  });

  it('Scenario 7: a certificate past its expiration shows as Expired, with its history kept', async () => {
    const product = await pigment('Expiring cert');
    const doc = await upload(product.id, {
      docType: 'gmp-documentation',
      evidenceKind: EvidenceKind.THIRD_PARTY_CERTIFICATION,
      title: 'GMP certificate',
      issueDate: '2023-01-01',
      expirationDate: '2024-01-01',
    });
    await compliance.review(ARTIST, ARTIST, doc.id, {
      status: ReviewStatus.REVIEWED,
    } as any);

    const shown = await compliance.get(ARTIST, doc.id);
    expect(shown.status).toBe(DocumentStatus.EXPIRED);
    expect(shown.history.map((h) => h.toStatus)).toEqual([
      'uploaded',
      'reviewed',
    ]);

    const check = await compliance.receivingCheck(ARTIST, product.id);
    expect(
      check.warnings.find((w) => w.code === 'documents_expired')?.message,
    ).toBe('Expired: GMP certificate.');
  });

  // ---------------------------------------------------------------- rules

  it('replacing a document supersedes the old one and keeps it in history', async () => {
    const product = await pigment('Superseded');
    const old = await upload(product.id, { title: 'Ingredients v1' });
    const replacement = await upload(product.id, {
      title: 'Ingredients v2',
      supersedesId: old.id,
    });

    const before = await compliance.get(ARTIST, old.id);
    expect(before).toMatchObject({
      status: 'superseded',
      supersededById: replacement.id,
    });
    expect(before.history.at(-1).notes).toBe('Replaced by "Ingredients v2"');

    const passport = await compliance.passport(ARTIST, product.id);
    const item = passport.sections
      .find((s) => s.id === 'ingredients')
      .items.find((i) => i.docType === 'ingredient-list');
    expect(item.documents.map((d) => d.title)).toEqual(['Ingredients v2']);
    expect(passport.superseded.map((d) => d.title)).toEqual(['Ingredients v1']);
  });

  it('keeps registration and approval apart', async () => {
    const product = await pigment('Registration');
    await expect(
      upload(product.id, {
        docType: 'fda-facility-registration',
        evidenceKind: EvidenceKind.GOVERNMENT_APPROVAL,
        title: 'Facility registration',
      }),
    ).rejects.toThrow(
      'FDA facility registration and product listing are not FDA approval.',
    );

    await expect(
      upload(product.id, {
        docType: 'fda-product-listing',
        evidenceKind: EvidenceKind.GOVERNMENT_REGISTRATION,
        title: 'Listing',
        regulatory: { program: 'VCRP' },
      }),
    ).rejects.toThrow('discontinued');

    const listing = await upload(product.id, {
      docType: 'fda-product-listing',
      evidenceKind: EvidenceKind.GOVERNMENT_REGISTRATION,
      title: 'MoCRA product listing',
      regulatory: { program: 'MoCRA product listing', reference: 'LST-123' },
    });
    expect(listing.caveat).toBe(
      'FDA facility registration and product listing are not FDA approval.',
    );
  });

  it('only allows batch-only documents on a batch', async () => {
    const product = await pigment('Levels');
    await expect(
      upload(product.id, {
        docType: 'certificate-of-analysis',
        evidenceKind: EvidenceKind.LABORATORY_REPORT,
        title: 'COA',
      }),
    ).rejects.toThrow('belongs to a specific batch');
  });

  it('rejects files that are not a PDF or photo', async () => {
    const product = await pigment('Files');
    const doc = await upload(product.id);
    await expect(
      compliance.attachFile(ARTIST, ARTIST, doc.id, {
        ...pdf,
        mimetype: 'application/zip',
      }),
    ).rejects.toThrow('Upload a PDF or a photo');
  });

  it('lets the artist change a category checklist, and counts against it', async () => {
    const product = await pigment('Custom checklist');
    await upload(product.id);
    await compliance.setChecklist(ARTIST, 'pmu-pigments', [
      { docType: 'ingredient-list', level: 'product' },
      { docType: 'heavy-metal-testing', level: 'product' },
    ]);
    const passport = await compliance.passport(ARTIST, product.id);
    expect(passport.completeness.label).toBe(
      'Product documentation: 1 of 2 requested items provided',
    );

    const reset = await compliance.resetChecklist(ARTIST, 'pmu-pigments');
    expect(reset.isDefault).toBe(true);
    expect(reset.items).toHaveLength(10);
  });

  it('warns before receiving when documents or manufacturer details are missing', async () => {
    const bare = await catalog.createProduct(ARTIST, ARTIST, {
      name: 'No manufacturer',
      categoryId: 'pmu-pigments',
      inventoryType: 'trackable',
      unit: 'ml',
    } as any);
    const check = await compliance.receivingCheck(ARTIST, bare.id, {
      lotNumber: 'NEW-1',
      expirationDate: '2020-01-01',
    });
    expect(check.warnings.map((w) => w.code)).toEqual([
      'no_ingredient_documentation',
      'missing_manufacturer_information',
      'recommended_documents_missing',
      'batch_expired',
      'no_batch_documentation',
    ]);
    expect(check.batchChecklist).toEqual([
      expect.objectContaining({
        docType: 'certificate-of-analysis',
        level: 'batch',
      }),
    ]);
  });
});
