import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { EvidenceKind, ReviewStatus } from './compliance.constants';

class TestResultDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  analyte: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  result: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  unit?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  detectionLimit?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  specification?: string;
}

export class TestingDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  laboratory?: string;

  @IsOptional()
  @IsString()
  testedDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  method?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => TestResultDto)
  results?: TestResultDto[];

  @IsOptional()
  @IsString()
  @MaxLength(3000)
  scope?: string;

  @IsOptional()
  @IsString()
  @MaxLength(3000)
  limitations?: string;
}

export class RegulatoryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  program?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  reference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  responsibleOrganization?: string;

  @IsOptional()
  @IsString()
  submittedDate?: string;

  @IsOptional()
  @IsString()
  lastUpdatedDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  verificationSource?: string;
}

/** The parts of a document anyone can edit later. */
export class DocumentDetailsDto {
  @IsIn(Object.values(EvidenceKind))
  evidenceKind: EvidenceKind;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  issuer?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  documentNumber?: string;

  @IsOptional()
  @IsString()
  issueDate?: string;

  @IsOptional()
  @IsString()
  expirationDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(3000)
  notes?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => TestingDto)
  testing?: TestingDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => RegulatoryDto)
  regulatory?: RegulatoryDto;
}

export class CreateDocumentDto extends DocumentDetailsDto {
  @IsString()
  @IsNotEmpty()
  productId: string;

  // leave out for a document about the product as a whole
  @IsOptional()
  @IsString()
  batchId?: string;

  @IsString()
  @IsNotEmpty()
  docType: string;

  // the document this one replaces
  @IsOptional()
  @IsString()
  supersedesId?: string;

  // makes a retried submit a no-op
  @IsOptional()
  @IsUUID()
  requestId?: string;
}

export const REVIEWABLE_STATUSES = [
  ReviewStatus.PENDING_REVIEW,
  ReviewStatus.REVIEWED,
  ReviewStatus.VERIFIED,
  ReviewStatus.REJECTED,
] as const;

export class ReviewDocumentDto {
  @IsIn(REVIEWABLE_STATUSES)
  status: (typeof REVIEWABLE_STATUSES)[number];

  // required for "verified": how authenticity was checked
  @IsOptional()
  @IsString()
  @MaxLength(500)
  method?: string;

  @IsOptional()
  @IsString()
  @MaxLength(3000)
  notes?: string;
}

class ChecklistItemDto {
  @IsString()
  @IsNotEmpty()
  docType: string;

  @IsIn(['product', 'batch'])
  level: 'product' | 'batch';
}

export class ChecklistDto {
  @IsArray()
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => ChecklistItemDto)
  items: ChecklistItemDto[];
}
