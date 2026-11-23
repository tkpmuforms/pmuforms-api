import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { InventoryType, ProductStatus } from 'src/enums';

// The artist's own product categories. The defaults (PMU Pigments, ...)
// live in code, see src/inventory/inventory.constants.ts.
@Schema({ timestamps: true })
export class ProductCategory {
  @Prop({ required: true })
  id: string;

  @Prop({ required: true })
  artistId: string;

  @Prop({ required: true })
  name: string;

  // lower-cased name, so "Serums" and "serums" are one category
  @Prop({ required: true })
  nameKey: string;

  @Prop({ default: true })
  isActive: boolean;
}

export type ProductCategoryDocument = HydratedDocument<ProductCategory>;
export const ProductCategorySchema =
  SchemaFactory.createForClass(ProductCategory);
ProductCategorySchema.index({ artistId: 1, nameKey: 1 }, { unique: true });

@Schema({ _id: false })
export class ResponsiblePerson {
  @Prop()
  name?: string;

  @Prop()
  address?: string;

  @Prop()
  contact?: string;
}

@Schema({ timestamps: true })
export class Manufacturer {
  @Prop({ required: true })
  id: string;

  @Prop({ required: true })
  artistId: string;

  @Prop({ required: true })
  name: string;

  @Prop()
  address?: string;

  @Prop()
  country?: string;

  @Prop()
  website?: string;

  @Prop()
  contact?: string;

  @Prop()
  supportEmail?: string;

  // e.g. an FDA facility registration number, where one applies
  @Prop()
  registrationInfo?: string;

  @Prop({ type: ResponsiblePerson })
  responsiblePerson?: ResponsiblePerson;

  @Prop({ type: Date })
  archivedAt?: Date;
}

export type ManufacturerDocument = HydratedDocument<Manufacturer>;
export const ManufacturerSchema = SchemaFactory.createForClass(Manufacturer);
ManufacturerSchema.index({ artistId: 1, name: 1 });

@Schema({ timestamps: true })
export class Supplier {
  @Prop({ required: true })
  id: string;

  @Prop({ required: true })
  artistId: string;

  @Prop({ required: true })
  name: string;

  @Prop()
  contact?: string;

  @Prop()
  email?: string;

  @Prop()
  phone?: string;

  @Prop()
  website?: string;

  @Prop()
  notes?: string;

  @Prop({ type: Date })
  archivedAt?: Date;
}

export type SupplierDocument = HydratedDocument<Supplier>;
export const SupplierSchema = SchemaFactory.createForClass(Supplier);
SupplierSchema.index({ artistId: 1, name: 1 });

@Schema({ _id: false })
export class Ingredient {
  @Prop({ required: true })
  name: string;

  // optional identifiers, recorded where the manufacturer supplies them
  @Prop()
  casNumber?: string;

  @Prop()
  ciNumber?: string;

  @Prop()
  pigmentIdentifier?: string;

  @Prop()
  colorAdditiveInfo?: string;

  @Prop()
  function?: string;
}

@Schema({ timestamps: true })
export class Product {
  @Prop({ required: true })
  id: string;

  @Prop({ required: true })
  artistId: string;

  @Prop({ required: true })
  name: string;

  @Prop()
  sku?: string;

  // upper-cased, trimmed SKU, unique per artist
  @Prop()
  skuKey?: string;

  @Prop()
  barcode?: string;

  @Prop()
  brand?: string;

  @Prop({ required: true })
  categoryId: string;

  @Prop()
  manufacturerId?: string;

  @Prop()
  description?: string;

  @Prop()
  productType?: string;

  @Prop({ type: [String], default: [] })
  keywords: string[];

  @Prop({
    required: true,
    enum: Object.values(InventoryType),
    default: InventoryType.TRACKABLE,
  })
  inventoryType: InventoryType;

  // e.g. 'ml'; a batch's quantities are always in its product's unit
  @Prop({ required: true })
  unit: string;

  @Prop()
  costPerUnitCents?: number;

  @Prop()
  defaultSupplierId?: string;

  @Prop()
  imageUrl?: string;

  @Prop()
  countryOfManufacture?: string;

  // below this total, the product shows as low stock
  @Prop()
  lowStockThresholdMilli?: number;

  @Prop({ type: [Ingredient], default: [] })
  ingredients: Ingredient[];

  @Prop({
    required: true,
    enum: Object.values(ProductStatus),
    default: ProductStatus.ACTIVE,
  })
  status: ProductStatus;

  @Prop({ type: Date })
  archivedAt?: Date;

  @Prop({ required: true })
  createdBy: string;

  createdAt: Date;
  updatedAt: Date;
}

export type ProductDocument = HydratedDocument<Product>;
export const ProductSchema = SchemaFactory.createForClass(Product);
ProductSchema.index({ artistId: 1, status: 1, name: 1 });
ProductSchema.index(
  { artistId: 1, skuKey: 1 },
  { unique: true, partialFilterExpression: { skuKey: { $type: 'string' } } },
);
