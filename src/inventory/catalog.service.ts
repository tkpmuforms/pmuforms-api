import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { randomUUID } from 'node:crypto';
import {
  InventoryBatch,
  InventoryBatchDocument,
  ManufacturerDocument,
  Product,
  ProductCategoryDocument,
  ProductDocument,
  SupplierDocument,
} from 'src/database/schema';
import { InventoryType, ProductStatus } from 'src/enums';
import { batchStatus, isUsable } from './batch-status';
import { InventoryClockService } from './inventory-clock.service';
import { DEFAULT_CATEGORIES } from './inventory.constants';
import { ManufacturerDto, ProductDto, SupplierDto } from './dto';
import { fromCents, fromMilli, keyOf, toCents, toMilli } from './quantities';

export type StockStatus =
  | 'in-stock'
  | 'low-stock'
  | 'out-of-stock'
  | 'not-tracked';

const escapeRegex = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

type BatchSummary = Pick<
  InventoryBatch,
  | 'id'
  | 'productId'
  | 'currentQtyMilli'
  | 'expirationDate'
  | 'hold'
  | 'lotNumber'
>;

/**
 * Products and what they're organised by: categories, manufacturers and
 * suppliers. Editing a product never changes its stock.
 */
export interface ProductListFilters {
  q?: string;
  categoryId?: string;
  manufacturerId?: string;
  status?: ProductStatus | 'all';
  stockStatus?: StockStatus;
}

@Injectable()
export class CatalogService {
  constructor(
    @InjectModel('product-categories')
    private categoryModel: Model<ProductCategoryDocument>,
    @InjectModel('manufacturers')
    private manufacturerModel: Model<ManufacturerDocument>,
    @InjectModel('suppliers')
    private supplierModel: Model<SupplierDocument>,
    @InjectModel('products')
    private productModel: Model<ProductDocument>,
    @InjectModel('inventory-batches')
    private batchModel: Model<InventoryBatchDocument>,
    private readonly clock: InventoryClockService,
  ) {}

  // ------------------------------------------------------------ categories

  async listCategories(artistId: string) {
    const custom = await this.categoryModel
      .find({ artistId, isActive: true })
      .sort({ name: 1 })
      .lean();
    return [
      ...DEFAULT_CATEGORIES.map((c) => ({ ...c, isDefault: true })),
      ...custom.map((c) => ({ id: c.id, name: c.name, isDefault: false })),
    ];
  }

  async createCategory(artistId: string, name: string) {
    const nameKey = name.trim().toLowerCase();
    if (DEFAULT_CATEGORIES.some((c) => c.name.toLowerCase() === nameKey)) {
      throw new ConflictException('That category already exists');
    }
    try {
      const created = await this.categoryModel.create({
        id: randomUUID(),
        artistId,
        name: name.trim(),
        nameKey,
      });
      return { id: created.id, name: created.name, isDefault: false };
    } catch (error: any) {
      if (error?.code === 11000) {
        throw new ConflictException('That category already exists');
      }
      throw error;
    }
  }

  async categoryName(artistId: string, categoryId: string) {
    const builtIn = DEFAULT_CATEGORIES.find((c) => c.id === categoryId);
    if (builtIn) return builtIn.name;
    const custom = await this.categoryModel
      .findOne({ id: categoryId, artistId })
      .lean();
    if (!custom) throw new BadRequestException('Choose a product category');
    return custom.name;
  }

  // --------------------------------------------- manufacturers & suppliers

  async listManufacturers(artistId: string, includeArchived = false) {
    return this.manufacturerModel
      .find({ artistId, ...(!includeArchived && { archivedAt: null }) })
      .sort({ name: 1 })
      .lean();
  }

  async createManufacturer(artistId: string, dto: ManufacturerDto) {
    const created = await this.manufacturerModel.create({
      ...dto,
      id: randomUUID(),
      artistId,
    });
    return created.toObject();
  }

  async updateManufacturer(artistId: string, id: string, dto: ManufacturerDto) {
    const updated = await this.manufacturerModel
      .findOneAndUpdate({ id, artistId }, { $set: dto }, { new: true })
      .lean();
    if (!updated) throw new NotFoundException('Manufacturer not found');
    return updated;
  }

  async archiveManufacturer(artistId: string, id: string, archived: boolean) {
    const updated = await this.manufacturerModel
      .findOneAndUpdate(
        { id, artistId },
        { $set: { archivedAt: archived ? new Date() : null } },
        { new: true },
      )
      .lean();
    if (!updated) throw new NotFoundException('Manufacturer not found');
    return updated;
  }

  async listSuppliers(artistId: string, includeArchived = false) {
    return this.supplierModel
      .find({ artistId, ...(!includeArchived && { archivedAt: null }) })
      .sort({ name: 1 })
      .lean();
  }

  async createSupplier(artistId: string, dto: SupplierDto) {
    const created = await this.supplierModel.create({
      ...dto,
      id: randomUUID(),
      artistId,
    });
    return created.toObject();
  }

  async updateSupplier(artistId: string, id: string, dto: SupplierDto) {
    const updated = await this.supplierModel
      .findOneAndUpdate({ id, artistId }, { $set: dto }, { new: true })
      .lean();
    if (!updated) throw new NotFoundException('Supplier not found');
    return updated;
  }

  async archiveSupplier(artistId: string, id: string, archived: boolean) {
    const updated = await this.supplierModel
      .findOneAndUpdate(
        { id, artistId },
        { $set: { archivedAt: archived ? new Date() : null } },
        { new: true },
      )
      .lean();
    if (!updated) throw new NotFoundException('Supplier not found');
    return updated;
  }

  // -------------------------------------------------------------- products

  async listProducts(artistId: string, filters: ProductListFilters = {}) {
    const products = await this.productModel
      .find(await this.productQuery(artistId, filters))
      .sort({ name: 1 })
      .lean();
    const presented = await this.presentProducts(artistId, products);
    return filters.stockStatus
      ? presented.filter((p) => p.stockStatus === filters.stockStatus)
      : presented;
  }

  /**
   * One page of products, and how many there are in all. Stock is worked out
   * only for the page shown, unless the stock filter needs it for every one.
   */
  async listProductsPage(
    artistId: string,
    filters: ProductListFilters & { page?: number; perPage?: number } = {},
  ) {
    const perPage = Math.min(
      Math.max(Math.floor(filters.perPage ?? 25), 1),
      100,
    );
    const page = Math.max(Math.floor(filters.page ?? 1), 1);
    const skip = (page - 1) * perPage;

    if (filters.stockStatus) {
      // stock status is only known once stock is worked out
      const all = await this.listProducts(artistId, filters);
      return {
        products: all.slice(skip, skip + perPage),
        total: all.length,
        page,
        perPage,
      };
    }

    const query = await this.productQuery(artistId, filters);
    const [rows, total] = await Promise.all([
      this.productModel
        .find(query)
        .sort({ name: 1, id: 1 })
        .skip(skip)
        .limit(perPage)
        .lean(),
      this.productModel.countDocuments(query),
    ]);
    return {
      products: await this.presentProducts(artistId, rows),
      total,
      page,
      perPage,
    };
  }

  private async productQuery(artistId: string, filters: ProductListFilters) {
    const query: Record<string, unknown> = { artistId };
    if (filters.status !== 'all') {
      query.status = filters.status ?? ProductStatus.ACTIVE;
    }
    if (filters.categoryId) query.categoryId = filters.categoryId;
    if (filters.manufacturerId) query.manufacturerId = filters.manufacturerId;

    if (filters.q?.trim()) {
      const pattern = new RegExp(escapeRegex(filters.q.trim()), 'i');
      const manufacturers = await this.manufacturerModel
        .find({ artistId, name: pattern })
        .select('id')
        .lean();
      query.$or = [
        { name: pattern },
        { brand: pattern },
        { sku: pattern },
        { keywords: pattern },
        { manufacturerId: { $in: manufacturers.map((m) => m.id) } },
      ];
    }
    return query;
  }

  async getProduct(artistId: string, productId: string) {
    const product = await this.findProduct(artistId, productId);
    const [presented] = await this.presentProducts(artistId, [product]);
    return presented;
  }

  async findProduct(artistId: string, productId: string) {
    const product = await this.productModel
      .findOne({ id: productId, artistId })
      .lean<Product>();
    if (!product) throw new NotFoundException('Product not found');
    return product;
  }

  async createProduct(artistId: string, performedBy: string, dto: ProductDto) {
    await this.categoryName(artistId, dto.categoryId);
    await this.checkReferences(artistId, dto);

    try {
      const created = await this.productModel.create({
        ...this.productFields(dto),
        id: randomUUID(),
        artistId,
        status: ProductStatus.ACTIVE,
        createdBy: performedBy,
      });
      return this.getProduct(artistId, created.id);
    } catch (error: any) {
      if (error?.code === 11000) {
        throw new ConflictException('Another product already has this SKU');
      }
      throw error;
    }
  }

  async updateProduct(artistId: string, productId: string, dto: ProductDto) {
    const product = await this.findProduct(artistId, productId);
    await this.categoryName(artistId, dto.categoryId);
    await this.checkReferences(artistId, dto);

    // a batch's quantities mean the product's unit, so the unit (and whether
    // the product is tracked at all) is fixed once there's stock history
    const hasBatches = await this.batchModel.exists({ artistId, productId });
    if (hasBatches && dto.unit !== product.unit) {
      throw new BadRequestException(
        "The unit can't change once stock has been received, as it would change what existing quantities mean.",
      );
    }
    if (hasBatches && dto.inventoryType !== product.inventoryType) {
      throw new BadRequestException(
        'This product has stock history, so it has to stay tracked.',
      );
    }

    try {
      await this.productModel.updateOne(
        { id: productId, artistId },
        { $set: this.productFields(dto) },
      );
    } catch (error: any) {
      if (error?.code === 11000) {
        throw new ConflictException('Another product already has this SKU');
      }
      throw error;
    }
    return this.getProduct(artistId, productId);
  }

  /** Archived products leave the catalog; their history stays intact. */
  async setArchived(artistId: string, productId: string, archived: boolean) {
    await this.findProduct(artistId, productId);
    await this.productModel.updateOne(
      { id: productId, artistId },
      {
        $set: archived
          ? { status: ProductStatus.ARCHIVED, archivedAt: new Date() }
          : { status: ProductStatus.ACTIVE, archivedAt: null },
      },
    );
    return this.getProduct(artistId, productId);
  }

  private productFields(dto: ProductDto) {
    const sku = dto.sku?.trim();
    return {
      name: dto.name.trim(),
      categoryId: dto.categoryId,
      inventoryType: dto.inventoryType as InventoryType,
      unit: dto.unit.trim(),
      manufacturerId: dto.manufacturerId || undefined,
      brand: dto.brand?.trim() || undefined,
      sku: sku || undefined,
      skuKey: sku ? keyOf(sku) : undefined,
      barcode: dto.barcode?.trim() || undefined,
      description: dto.description,
      productType: dto.productType,
      keywords: dto.keywords ?? [],
      costPerUnitCents:
        dto.costPerUnit !== undefined && dto.costPerUnit !== ''
          ? toCents(dto.costPerUnit, 'Cost per unit')
          : undefined,
      defaultSupplierId: dto.defaultSupplierId || undefined,
      imageUrl: dto.imageUrl,
      countryOfManufacture: dto.countryOfManufacture,
      lowStockThresholdMilli:
        dto.lowStockThreshold !== undefined && dto.lowStockThreshold !== ''
          ? toMilli(dto.lowStockThreshold, 'Low stock level')
          : undefined,
      ingredients: dto.ingredients ?? [],
    };
  }

  // the manufacturer and supplier must be this artist's own
  private async checkReferences(artistId: string, dto: ProductDto) {
    if (
      dto.manufacturerId &&
      !(await this.manufacturerModel.exists({
        id: dto.manufacturerId,
        artistId,
      }))
    ) {
      throw new BadRequestException('Manufacturer not found');
    }
    if (
      dto.defaultSupplierId &&
      !(await this.supplierModel.exists({
        id: dto.defaultSupplierId,
        artistId,
      }))
    ) {
      throw new BadRequestException('Supplier not found');
    }
  }

  /** Products with their names resolved and stock totals worked out. */
  async presentProducts(artistId: string, products: Product[]) {
    if (!products.length) return [];
    const ids = products.map((p) => p.id);
    const [batches, categories, manufacturers, context] = await Promise.all([
      this.batchModel
        .find({ artistId, productId: { $in: ids } })
        .select('id productId currentQtyMilli expirationDate hold lotNumber')
        .lean<BatchSummary[]>(),
      this.listCategories(artistId),
      this.manufacturerModel
        .find({
          artistId,
          id: { $in: products.map((p) => p.manufacturerId).filter(Boolean) },
        })
        .select('id name')
        .lean(),
      this.clock.context(artistId),
    ]);

    return products.map((product) => {
      const own = batches.filter((b) => b.productId === product.id);
      let availableMilli = 0;
      let onHandMilli = 0;
      let earliest: string | null = null;
      for (const batch of own) {
        const status = batchStatus(batch, context.today, context.warningDays);
        onHandMilli += batch.currentQtyMilli;
        if (isUsable(status)) {
          availableMilli += batch.currentQtyMilli;
          if (!earliest || batch.expirationDate < earliest) {
            earliest = batch.expirationDate;
          }
        }
      }

      const tracked = product.inventoryType === InventoryType.TRACKABLE;
      const stockStatus: StockStatus = !tracked
        ? 'not-tracked'
        : availableMilli <= 0
          ? 'out-of-stock'
          : product.lowStockThresholdMilli !== undefined &&
              product.lowStockThresholdMilli !== null &&
              availableMilli <= product.lowStockThresholdMilli
            ? 'low-stock'
            : 'in-stock';

      return {
        ...product,
        categoryName:
          categories.find((c) => c.id === product.categoryId)?.name ?? null,
        manufacturerName:
          manufacturers.find((m) => m.id === product.manufacturerId)?.name ??
          null,
        costPerUnit:
          product.costPerUnitCents != null
            ? fromCents(product.costPerUnitCents)
            : null,
        lowStockThreshold:
          product.lowStockThresholdMilli != null
            ? fromMilli(product.lowStockThresholdMilli)
            : null,
        // usable stock: not expired, held or recalled
        availableQty: fromMilli(availableMilli),
        onHandQty: fromMilli(onHandMilli),
        batchCount: own.length,
        earliestExpiration: earliest,
        stockStatus,
      };
    });
  }
}
