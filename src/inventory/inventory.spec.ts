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
import { InventoryTxnType, ProductUsageStatus } from 'src/enums';
import { CatalogService } from './catalog.service';
import { ComplianceService } from './compliance/compliance.service';
import { FirebaseService } from 'src/firebase/firebase.service';
import { InventoryClockService } from './inventory-clock.service';
import { InventoryLedgerService } from './inventory-ledger.service';
import { StockService } from './stock.service';
import { UsageService } from './usage.service';

jest.setTimeout(120_000);

// Real MongoDB 7 (standalone, like production), so the atomic updates,
// unique indexes and races are exercised for real.
describe('inventory (against MongoDB)', () => {
  let mongo: MongoMemoryServer;
  let moduleRef: TestingModule;
  let catalog: CatalogService;
  let stock: StockService;
  let usage: UsageService;
  let appointments: Model<any>;
  let customers: Model<any>;
  let services: Model<any>;
  let batches: Model<any>;
  let usages: Model<any>;

  const ARTIST = 'artist-1';

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create({ binary: { version: '7.0.14' } });
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongo.getUri(), { dbName: 'inventory-test' }),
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
        { provide: FirebaseService, useValue: {} },
        StockService,
        UsageService,
      ],
    }).compile();

    catalog = moduleRef.get(CatalogService);
    stock = moduleRef.get(StockService);
    usage = moduleRef.get(UsageService);
    appointments = moduleRef.get(getModelToken('appointments'));
    customers = moduleRef.get(getModelToken('customers'));
    services = moduleRef.get(getModelToken('services'));
    batches = moduleRef.get(getModelToken('inventory-batches'));
    usages = moduleRef.get(getModelToken('product-usages'));
    // unique indexes must exist before the duplicate tests
    await Promise.all([batches.syncIndexes(), usages.syncIndexes()]);
    await moduleRef.get(getModelToken('products')).syncIndexes();
  });

  afterAll(async () => {
    await moduleRef?.close();
    await mongo?.stop();
  });

  // ------------------------------------------------------------- helpers

  const newProduct = (overrides: Record<string, unknown> = {}) =>
    catalog.createProduct(ARTIST, ARTIST, {
      name: 'Perma Blend Dark Brown',
      categoryId: 'pmu-pigments',
      inventoryType: 'trackable',
      unit: 'ml',
      ...overrides,
    } as any);

  const receive = (
    productId: string,
    overrides: Record<string, unknown> = {},
  ) =>
    stock.receive(ARTIST, ARTIST, {
      productId,
      lotNumber: 'DB104',
      expirationDate: '2028-06-30',
      quantity: '10',
      ...overrides,
    } as any);

  const newAppointment = async (overrides: Record<string, unknown> = {}) => {
    const customerId = randomUUID();
    await customers.create({
      id: customerId,
      name: 'Jane Smith',
      email: 'jane@example.com',
    });
    await services.updateOne(
      { id: 11 },
      { $set: { service: 'Microblading' } },
      { upsert: true },
    );
    const appointment = await appointments.create({
      id: randomUUID(),
      artistId: ARTIST,
      customerId,
      date: new Date('2026-11-21T15:00:00Z'),
      services: [11],
      deleted: false,
      ...overrides,
    });
    return appointment.toObject();
  };

  const use = (
    appointmentId: string,
    batchId: string,
    quantity: string,
    requestId = randomUUID(),
  ) =>
    usage.record(ARTIST, ARTIST, appointmentId, {
      requestId,
      batchId,
      quantity,
    } as any);

  // ------------------------------------------------- the end-to-end path

  it('receives 10 ml, uses 0.5 ml on a client, and traces the batch back to them', async () => {
    const product = await newProduct();
    expect(product).toMatchObject({
      stockStatus: 'out-of-stock',
      batchCount: 0,
    });

    const batch = await receive(product.id, { lotNumber: 'DB2026-104' });
    expect(batch).toMatchObject({
      lotNumber: 'DB2026-104',
      expirationDate: '2028-06-30',
      originalQty: '10',
      currentQty: '10',
      status: 'available',
    });

    const appointment = await newAppointment();
    const used = await use(appointment.id, batch.id, '0.5');
    expect(used).toMatchObject({
      status: ProductUsageStatus.ACTIVE,
      quantity: '0.5',
      unit: 'ml',
      customerId: appointment.customerId,
      appointmentId: appointment.id,
      providerId: ARTIST,
      // one service on the appointment, so it's filled in
      serviceId: 11,
      snapshot: expect.objectContaining({
        productName: 'Perma Blend Dark Brown',
        lotNumber: 'DB2026-104',
        expirationDate: '2028-06-30',
        serviceName: 'Microblading',
      }),
    });

    const after = await stock.getBatch(ARTIST, batch.id);
    expect(after).toMatchObject({
      currentQty: '9.5',
      originalQty: '10',
      usedQty: '0.5',
      lotNumber: 'DB2026-104',
      expirationDate: '2028-06-30',
    });
    // the ledger: received, then used, newest first
    expect(
      after.transactions.map((t) => [t.type, t.quantity, t.newQty]),
    ).toEqual([
      [InventoryTxnType.USED_ON_CLIENT, '-0.5', '9.5'],
      [InventoryTxnType.RECEIVED, '10', '10'],
    ]);
    // the client's treatment record
    const onAppointment = await usage.listForAppointment(
      ARTIST,
      appointment.id,
    );
    expect(onAppointment).toHaveLength(1);
    // recall search: the batch finds the client
    expect(after.usages).toEqual([
      expect.objectContaining({
        customerName: 'Jane Smith',
        appointmentId: appointment.id,
        lotNumber: 'DB2026-104',
        quantity: '0.5',
        treatment: 'Microblading',
      }),
    ]);
    expect((await catalog.getProduct(ARTIST, product.id)).availableQty).toBe(
      '9.5',
    );
  });

  // ---------------------------------------------------------- receiving

  it('keeps a second lot of the same product as its own batch', async () => {
    const product = await newProduct({ name: 'Two lots' });
    await receive(product.id, { lotNumber: 'DB104' });
    await receive(product.id, { lotNumber: 'DB205', quantity: '15' });

    const list = await stock.listBatches(ARTIST, { productId: product.id });
    expect(list.map((b) => [b.lotNumber, b.currentQty])).toEqual([
      ['DB104', '10'],
      ['DB205', '15'],
    ]);
    expect((await catalog.getProduct(ARTIST, product.id)).availableQty).toBe(
      '25',
    );
  });

  it('warns about a lot already in stock, and adds to it only when confirmed', async () => {
    const product = await newProduct({ name: 'Duplicate lot' });
    const first = await receive(product.id, { lotNumber: 'DB104' });

    // same lot, typed differently
    await expect(
      receive(product.id, { lotNumber: ' db104 ' }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'duplicate_lot',
        batch: expect.objectContaining({ id: first.id }),
      }),
    });

    const topped = await receive(product.id, {
      lotNumber: 'DB104',
      quantity: '5',
      addToBatchId: first.id,
    });
    expect(topped).toMatchObject({ originalQty: '15', currentQty: '15' });

    // a different expiration means it isn't really the same lot
    await expect(
      receive(product.id, {
        lotNumber: 'DB104',
        expirationDate: '2029-01-31',
        addToBatchId: first.id,
      }),
    ).rejects.toThrow(/expires 2028-06-30/);
  });

  it('keeps lot numbers exactly as entered, leading zeros included', async () => {
    const product = await newProduct({ name: 'Leading zeros' });
    const batch = await receive(product.id, { lotNumber: '000123-a' });
    expect(batch.lotNumber).toBe('000123-a');
  });

  it('rejects bad quantities and dates', async () => {
    const product = await newProduct({ name: 'Validation' });
    await expect(receive(product.id, { quantity: '0' })).rejects.toThrow(
      'above zero',
    );
    await expect(receive(product.id, { quantity: '-1' })).rejects.toThrow();
    await expect(receive(product.id, { quantity: '1.2345' })).rejects.toThrow(
      'up to 3 decimal places',
    );
    await expect(
      receive(product.id, { expirationDate: '2028-02-30' }),
    ).rejects.toThrow('Expiration date must be a date');
  });

  it('treats a retried receive as one receipt', async () => {
    const product = await newProduct({ name: 'Retried receive' });
    const requestId = randomUUID();
    const [a, b] = await Promise.allSettled([
      receive(product.id, { requestId }),
      receive(product.id, { requestId }),
    ]);
    const ok = [a, b].filter((r) => r.status === 'fulfilled');
    expect(ok.length).toBeGreaterThanOrEqual(1);
    const list = await stock.listBatches(ARTIST, { productId: product.id });
    expect(list).toHaveLength(1);
    expect(list[0].currentQty).toBe('10');
  });

  // ---------------------------------------------------- using on clients

  it('records several products and several batches of one product separately', async () => {
    const pigment = await newProduct({ name: 'Dark Brown Pigment' });
    const numbing = await newProduct({
      name: 'Topical Anesthetic',
      categoryId: 'topical-anesthetics',
    });
    const lotA = await receive(pigment.id, { lotNumber: 'DB104' });
    const lotB = await receive(pigment.id, { lotNumber: 'DB205' });
    const numb = await receive(numbing.id, {
      lotNumber: 'TA2026-22',
      expirationDate: '2027-03-31',
    });
    const appointment = await newAppointment();

    await use(appointment.id, lotA.id, '0.3');
    await use(appointment.id, lotB.id, '0.2');
    await use(appointment.id, numb.id, '2');

    const recorded = await usage.listForAppointment(ARTIST, appointment.id);
    expect(recorded.map((u) => [u.snapshot.lotNumber, u.quantity])).toEqual([
      ['DB104', '0.3'],
      ['DB205', '0.2'],
      ['TA2026-22', '2'],
    ]);
    expect((await stock.getBatch(ARTIST, lotA.id)).currentQty).toBe('9.7');
    expect((await stock.getBatch(ARTIST, lotB.id)).currentQty).toBe('9.8');
  });

  it('does decimal math exactly', async () => {
    const product = await newProduct({ name: 'Decimals' });
    const batch = await receive(product.id, { quantity: '0.3' });
    const appointment = await newAppointment();
    await use(appointment.id, batch.id, '0.1');
    await use(appointment.id, batch.id, '0.2');
    // 0.3 - 0.1 - 0.2 is exactly 0, not 5.5e-17
    const after = await stock.getBatch(ARTIST, batch.id);
    expect(after.currentQty).toBe('0');
    expect(after.status).toBe('depleted');
  });

  it('blocks an expired batch with an expiration warning', async () => {
    const product = await newProduct({ name: 'Expired' });
    const batch = await receive(product.id, { expirationDate: '2020-01-31' });
    const appointment = await newAppointment();

    await expect(use(appointment.id, batch.id, '1')).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'batch_unusable',
        message: 'This batch has expired and cannot be used.',
      }),
    });
    expect((await stock.getBatch(ARTIST, batch.id)).currentQty).toBe('10');
  });

  it('refuses more than the batch holds, and changes nothing', async () => {
    const product = await newProduct({ name: 'Insufficient' });
    const batch = await receive(product.id, { quantity: '2' });
    const appointment = await newAppointment();
    const requestId = randomUUID();

    await expect(
      use(appointment.id, batch.id, '3', requestId),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'insufficient_stock',
        message: 'Not enough stock in this batch. 2 ml available.',
      }),
    });

    const after = await stock.getBatch(ARTIST, batch.id);
    expect(after.currentQty).toBe('2');
    expect(after.transactions).toHaveLength(1);
    // no usage shows on the treatment
    expect(await usage.listForAppointment(ARTIST, appointment.id)).toEqual([]);
    expect(
      ((await usages.findOne({ id: requestId }).lean()) as any)?.status,
    ).toBe(ProductUsageStatus.FAILED);
  });

  it('never oversells when uses race each other', async () => {
    const product = await newProduct({ name: 'Race' });
    const batch = await receive(product.id, { quantity: '5' });
    const appointment = await newAppointment();

    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () => use(appointment.id, batch.id, '1')),
    );

    const succeeded = results.filter((r) => r.status === 'fulfilled').length;
    expect(succeeded).toBe(5);
    const after = await stock.getBatch(ARTIST, batch.id);
    expect(after.currentQty).toBe('0');
    // ledger and quantity agree
    const used = after.transactions.filter(
      (t) => t.type === InventoryTxnType.USED_ON_CLIENT,
    );
    expect(used).toHaveLength(5);
    expect(await usage.listForAppointment(ARTIST, appointment.id)).toHaveLength(
      5,
    );
  });

  it('records a double-tapped save once', async () => {
    const product = await newProduct({ name: 'Double tap' });
    const batch = await receive(product.id);
    const appointment = await newAppointment();
    const requestId = randomUUID();

    await Promise.allSettled([
      use(appointment.id, batch.id, '1', requestId),
      use(appointment.id, batch.id, '1', requestId),
    ]);
    await use(appointment.id, batch.id, '1', requestId);

    expect((await stock.getBatch(ARTIST, batch.id)).currentQty).toBe('9');
    expect(await usage.listForAppointment(ARTIST, appointment.id)).toHaveLength(
      1,
    );
  });

  it('only accepts a service that is on the appointment', async () => {
    const product = await newProduct({ name: 'Service check' });
    const batch = await receive(product.id);
    const appointment = await newAppointment({ services: [11, 12] });

    await expect(
      usage.record(ARTIST, ARTIST, appointment.id, {
        requestId: randomUUID(),
        batchId: batch.id,
        quantity: '1',
        serviceId: 99,
      } as any),
    ).rejects.toThrow("That service isn't part of this appointment");

    // two services: left blank unless chosen
    const used = await use(appointment.id, batch.id, '1');
    expect(used.serviceId).toBeNull();
  });

  it("can't use another artist's batch", async () => {
    const product = await newProduct({ name: 'Scoped' });
    const batch = await receive(product.id);
    const theirs = await appointments.create({
      id: randomUUID(),
      artistId: 'someone-else',
      customerId: 'c',
      date: new Date(),
      services: [],
      deleted: false,
    });
    await expect(
      usage.record('someone-else', 'someone-else', theirs.id, {
        requestId: randomUUID(),
        batchId: batch.id,
        quantity: '1',
      } as any),
    ).rejects.toThrow('Batch not found');
  });

  // ------------------------------------------------ corrections & audit

  it('takes a usage back, returning its stock and keeping both entries', async () => {
    const product = await newProduct({ name: 'Reverse' });
    const batch = await receive(product.id);
    const appointment = await newAppointment();
    const used = await use(appointment.id, batch.id, '1.5');

    const reversed = await usage.reverse(ARTIST, ARTIST, used.id, {});
    expect(reversed.status).toBe(ProductUsageStatus.REVERSED);

    const after = await stock.getBatch(ARTIST, batch.id);
    expect(after.currentQty).toBe('10');
    expect(after.transactions.map((t) => t.type)).toEqual([
      InventoryTxnType.USAGE_REVERSED,
      InventoryTxnType.USED_ON_CLIENT,
      InventoryTxnType.RECEIVED,
    ]);
    expect(after.usages).toEqual([]);
  });

  it('asks for a reason to change products once the appointment is complete', async () => {
    const product = await newProduct({ name: 'Completed' });
    const batch = await receive(product.id);
    const appointment = await newAppointment({ completedAt: new Date() });
    const used = await use(appointment.id, batch.id, '1');

    await expect(usage.reverse(ARTIST, ARTIST, used.id, {})).rejects.toThrow(
      'Add a reason',
    );
    const reversed = await usage.reverse(ARTIST, ARTIST, used.id, {
      reason: 'Recorded the wrong lot',
    });
    expect(reversed.reversal).toMatchObject({
      reason: 'Recorded the wrong lot',
    });
  });

  it('records who adjusted stock, when, by how much and why', async () => {
    const product = await newProduct({ name: 'Adjust' });
    const batch = await receive(product.id);

    await stock.adjust(ARTIST, ARTIST, batch.id, {
      type: InventoryTxnType.WASTED,
      direction: 'remove',
      quantity: '0.75',
      reason: 'Dropped the bottle',
    } as any);

    const after = await stock.getBatch(ARTIST, batch.id);
    expect(after.currentQty).toBe('9.25');
    expect(after.discardedQty).toBe('0.75');
    expect(after.transactions[0]).toMatchObject({
      type: InventoryTxnType.WASTED,
      quantity: '-0.75',
      previousQty: '10',
      newQty: '9.25',
      performedBy: ARTIST,
      reason: 'Dropped the bottle',
      at: expect.any(Date),
    });
    const { transactions } = await stock.listTransactions(ARTIST, {
      batchId: batch.id,
      type: InventoryTxnType.WASTED,
    });
    expect(transactions).toHaveLength(1);
  });

  // ------------------------------------------------------ holds & recall

  it('blocks a recalled batch for good and still lists who received it', async () => {
    const product = await newProduct({ name: 'Recall' });
    const batch = await receive(product.id);
    const appointment = await newAppointment();
    await use(appointment.id, batch.id, '1');

    const recalled = await stock.hold(ARTIST, ARTIST, batch.id, {
      status: 'recalled',
      reason: 'Manufacturer recall notice',
    });
    expect(recalled.status).toBe('recalled');
    expect(recalled.hold).toMatchObject({
      by: ARTIST,
      reason: 'Manufacturer recall notice',
    });
    expect(recalled.usages).toHaveLength(1);

    await expect(use(appointment.id, batch.id, '1')).rejects.toThrow(
      'This batch has been recalled and cannot be used.',
    );
    await expect(
      stock.release(ARTIST, ARTIST, batch.id, 'oops'),
    ).rejects.toThrow("can't be released");
  });

  it('can quarantine a batch and release it again', async () => {
    const product = await newProduct({ name: 'Quarantine' });
    const batch = await receive(product.id);
    const appointment = await newAppointment();

    await stock.hold(ARTIST, ARTIST, batch.id, {
      status: 'quarantined',
      reason: 'Seal looked broken',
    });
    await expect(use(appointment.id, batch.id, '1')).rejects.toThrow(
      'quarantined',
    );

    await stock.release(ARTIST, ARTIST, batch.id, 'Checked with supplier');
    await expect(use(appointment.id, batch.id, '1')).resolves.toMatchObject({
      status: ProductUsageStatus.ACTIVE,
    });
  });

  // ---------------------------------------------------- catalog rules

  it('keeps history readable after a product is archived, and stops new use', async () => {
    const product = await newProduct({ name: 'Archive me' });
    const batch = await receive(product.id);
    const appointment = await newAppointment();
    await use(appointment.id, batch.id, '1');

    await catalog.setArchived(ARTIST, product.id, true);

    const history = await usage.listForCustomer(ARTIST, appointment.customerId);
    expect(history[0].snapshot.productName).toBe('Archive me');
    await expect(use(appointment.id, batch.id, '1')).rejects.toThrow(
      'archived',
    );
  });

  it("won't change a product's unit once it has stock", async () => {
    const product = await newProduct({ name: 'Unit lock' });
    await receive(product.id);
    await expect(
      catalog.updateProduct(ARTIST, product.id, {
        name: 'Unit lock',
        categoryId: 'pmu-pigments',
        inventoryType: 'trackable',
        unit: 'g',
      } as any),
    ).rejects.toThrow("The unit can't change");
  });

  it('keeps SKUs unique per artist', async () => {
    await newProduct({ name: 'SKU one', sku: 'pb-db-01' });
    await expect(
      newProduct({ name: 'SKU two', sku: 'PB-DB-01 ' }),
    ).rejects.toThrow('Another product already has this SKU');
  });

  // --------------------------------------------- interrupted saves

  it('settles a save interrupted after its stock was taken', async () => {
    const product = await newProduct({ name: 'Interrupted' });
    const batch = await receive(product.id);
    const appointment = await newAppointment();
    const used = await use(appointment.id, batch.id, '1');
    // pretend the process died before marking it active
    await usages.updateOne(
      { id: used.id },
      {
        $set: {
          status: ProductUsageStatus.PENDING,
          updatedAt: new Date(Date.now() - 10 * 60_000),
        },
      },
      { timestamps: false },
    );
    // and another that died before its stock was taken
    await usages.create({
      ...(await usages.findOne({ id: used.id }).lean()),
      _id: undefined,
      id: randomUUID(),
      ledgerEntryId: 'use-never-applied',
      status: ProductUsageStatus.PENDING,
      updatedAt: new Date(Date.now() - 10 * 60_000),
    });
    await usages.collection.updateMany(
      { status: ProductUsageStatus.PENDING },
      { $set: { updatedAt: new Date(Date.now() - 10 * 60_000) } },
    );

    await usage.reconcile();

    const rows = await usages.find({ appointmentId: appointment.id }).lean();
    expect(rows.map((r: any) => r.status).sort()).toEqual([
      ProductUsageStatus.ACTIVE,
      ProductUsageStatus.FAILED,
    ]);
    expect((await stock.getBatch(ARTIST, batch.id)).currentQty).toBe('9');
  });

  it('knows when an appointment has products recorded', async () => {
    const product = await newProduct({ name: 'Delete block' });
    const batch = await receive(product.id);
    const appointment = await newAppointment();
    expect(await usage.hasActiveUsage(ARTIST, appointment.id)).toBe(false);
    const used = await use(appointment.id, batch.id, '1');
    expect(await usage.hasActiveUsage(ARTIST, appointment.id)).toBe(true);
    await usage.reverse(ARTIST, ARTIST, used.id, {});
    expect(await usage.hasActiveUsage(ARTIST, appointment.id)).toBe(false);
  });

  it('counts the overview', async () => {
    const overview = await stock.overview(ARTIST);
    expect(overview.activeProducts).toBeGreaterThan(0);
    expect(overview.expiredBatches).toBeGreaterThanOrEqual(1);
    expect(overview.heldBatches).toBeGreaterThanOrEqual(1);
  });

  it('pages the product list, keeping filters and the total', async () => {
    const PAGER = 'artist-pager';
    for (let i = 1; i <= 7; i++) {
      await catalog.createProduct(PAGER, PAGER, {
        name: `Pigment ${String(i).padStart(2, '0')}`,
        categoryId: 'pmu-pigments',
        inventoryType: 'trackable',
        unit: 'ml',
      } as any);
    }
    await catalog.createProduct(PAGER, PAGER, {
      name: 'Numbing Cream',
      categoryId: 'pmu-pigments',
      inventoryType: 'trackable',
      unit: 'g',
    } as any);

    const first = await catalog.listProductsPage(PAGER, {
      page: 1,
      perPage: 3,
    });
    expect(first.total).toBe(8);
    expect(first.products.map((p) => p.name)).toEqual([
      'Numbing Cream',
      'Pigment 01',
      'Pigment 02',
    ]);

    const last = await catalog.listProductsPage(PAGER, {
      page: 3,
      perPage: 3,
    });
    expect(last.products.map((p) => p.name)).toEqual([
      'Pigment 06',
      'Pigment 07',
    ]);

    const searched = await catalog.listProductsPage(PAGER, {
      q: 'pigment',
      page: 2,
      perPage: 5,
    });
    expect(searched.total).toBe(7);
    expect(searched.products).toHaveLength(2);

    // stock status is worked out per product, then paged
    const outOfStock = await catalog.listProductsPage(PAGER, {
      stockStatus: 'out-of-stock',
      page: 2,
      perPage: 5,
    });
    expect(outOfStock.total).toBe(8);
    expect(outOfStock.products.map((p) => p.name)).toEqual([
      'Pigment 05',
      'Pigment 06',
      'Pigment 07',
    ]);

    // nonsense paging is kept in bounds
    const odd = await catalog.listProductsPage(PAGER, {
      page: -4,
      perPage: 10_000,
    });
    expect(odd.page).toBe(1);
    expect(odd.perPage).toBe(100);
  });
});
