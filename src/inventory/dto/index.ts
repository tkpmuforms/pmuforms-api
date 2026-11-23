import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { InventoryTxnType } from 'src/enums';

// Quantities and money arrive as strings ("0.5", "12.50") or numbers and are
// parsed exactly in the service (see quantities.ts), never as floats.
type Amount = string | number;

export class CategoryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name: string;
}

class ResponsiblePersonDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  contact?: string;
}

export class ManufacturerDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  country?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  website?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  contact?: string;

  @IsOptional()
  @IsEmail()
  supportEmail?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  registrationInfo?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => ResponsiblePersonDto)
  responsiblePerson?: ResponsiblePersonDto;
}

export class SupplierDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  contact?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  phone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  website?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

class IngredientDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  casNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  ciNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  pigmentIdentifier?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  colorAdditiveInfo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  function?: string;
}

export class ProductDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name: string;

  @IsString()
  @IsNotEmpty()
  categoryId: string;

  @IsIn(['trackable', 'non-stock'])
  inventoryType: 'trackable' | 'non-stock';

  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  unit: string;

  @IsOptional()
  @IsString()
  manufacturerId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  brand?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  sku?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  barcode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  productType?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  keywords?: string[];

  @IsOptional()
  costPerUnit?: Amount;

  @IsOptional()
  @IsString()
  defaultSupplierId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  imageUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  countryOfManufacture?: string;

  @IsOptional()
  lowStockThreshold?: Amount;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => IngredientDto)
  ingredients?: IngredientDto[];
}

export class ReceiveStockDto {
  @IsString()
  @IsNotEmpty()
  productId: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  lotNumber: string;

  @IsString()
  expirationDate: string;

  @IsNotEmpty()
  quantity: Amount;

  @IsOptional()
  @IsString()
  supplierId?: string;

  @IsOptional()
  @IsString()
  purchaseDate?: string;

  @IsOptional()
  @IsString()
  receivedDate?: string;

  @IsOptional()
  unitCost?: Amount;

  @IsOptional()
  totalCost?: Amount;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  referenceId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  // set after a duplicate_lot warning, to add to that existing lot
  @IsOptional()
  @IsString()
  addToBatchId?: string;

  // makes a retried submit a no-op
  @IsOptional()
  @IsUUID()
  requestId?: string;
}

// what artists can record by hand; the rest come from receiving and usage
export const MANUAL_TXN_TYPES = [
  InventoryTxnType.ADJUSTMENT,
  InventoryTxnType.WASTED,
  InventoryTxnType.RETURNED_TO_SUPPLIER,
  InventoryTxnType.CORRECTION,
] as const;

export class AdjustStockDto {
  @IsIn(MANUAL_TXN_TYPES)
  type: (typeof MANUAL_TXN_TYPES)[number];

  // positive adds, negative removes; wasted/returned always remove
  @IsNotEmpty()
  quantity: Amount;

  @IsIn(['add', 'remove'])
  direction: 'add' | 'remove';

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @IsOptional()
  @IsUUID()
  requestId?: string;
}

export class HoldBatchDto {
  @IsIn(['quarantined', 'recalled'])
  status: 'quarantined' | 'recalled';

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason: string;
}

export class ReleaseBatchDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason: string;
}

export class RecordUsageDto {
  @IsUUID()
  requestId: string;

  @IsString()
  @IsNotEmpty()
  batchId: string;

  @IsNotEmpty()
  quantity: Amount;

  @IsOptional()
  @IsInt()
  serviceId?: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export class ReverseUsageDto {
  // required once the appointment is marked complete
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class InventorySettingsDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(365, { each: true })
  expiryWarningDays?: number[];

  @IsOptional()
  @IsBoolean()
  expiryAlerts?: boolean;

  @IsOptional()
  @IsBoolean()
  lowStockAlerts?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsEmail({}, { each: true })
  alertEmails?: string[];
}
