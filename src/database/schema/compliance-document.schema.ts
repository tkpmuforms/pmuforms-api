import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

@Schema({ _id: false })
export class StoredFile {
  // private storage path; opened only through short-lived signed links
  @Prop({ required: true })
  path: string;

  @Prop({ required: true })
  name: string;

  @Prop({ required: true })
  contentType: string;

  @Prop({ required: true })
  size: number;

  @Prop({ type: Date, required: true })
  uploadedAt: Date;

  @Prop({ required: true })
  uploadedBy: string;
}

/** One measured result, exactly as the lab reported it. */
@Schema({ _id: false })
export class TestResult {
  // e.g. "Lead", "Total aerobic count"
  @Prop({ required: true })
  analyte: string;

  // kept as text: "< 0.5", "Not detected", "1.2"
  @Prop({ required: true })
  result: string;

  @Prop()
  unit?: string;

  @Prop()
  detectionLimit?: string;

  // the lab's or manufacturer's stated specification, e.g. "≤ 10 ppm"
  @Prop()
  specification?: string;
}

@Schema({ _id: false })
export class TestingDetails {
  @Prop()
  laboratory?: string;

  @Prop()
  testedDate?: string;

  // test type or method, e.g. "ICP-MS", "USP <61>"
  @Prop()
  method?: string;

  @Prop({ type: [TestResult], default: [] })
  results: TestResult[];

  // what was and wasn't tested, as the report states it
  @Prop()
  scope?: string;

  @Prop()
  limitations?: string;
}

@Schema({ _id: false })
export class RegulatoryDetails {
  // e.g. "MoCRA facility registration", "MoCRA product listing"
  @Prop()
  program?: string;

  // registration or listing number
  @Prop()
  reference?: string;

  @Prop()
  responsibleOrganization?: string;

  @Prop()
  submittedDate?: string;

  @Prop()
  lastUpdatedDate?: string;

  // where the reference was checked, e.g. "FDA Cosmetics Direct"
  @Prop()
  verificationSource?: string;
}

/** Status changes and edits, oldest first. Only ever appended to. */
@Schema({ _id: false })
export class DocumentHistoryEntry {
  @Prop({ required: true })
  action: string; // 'uploaded' | 'status' | 'edited' | 'file' | 'superseded'

  @Prop()
  fromStatus?: string;

  @Prop()
  toStatus?: string;

  @Prop({ required: true })
  by: string;

  @Prop({ type: Date, required: true })
  at: Date;

  // how it was checked, e.g. "Called the lab", "Checked FDA listing"
  @Prop()
  method?: string;

  @Prop()
  notes?: string;
}

/**
 * A compliance document for a product, or for one batch of it. A batch's
 * documents never stand in for another batch's.
 */
@Schema({ timestamps: true })
export class ComplianceDocument {
  @Prop({ required: true })
  id: string;

  @Prop({ required: true })
  artistId: string;

  @Prop({ required: true })
  productId: string;

  // set: applies only to this batch. null: applies to the product as a whole
  @Prop({ type: String, default: null })
  batchId: string | null;

  @Prop({ required: true })
  docType: string;

  @Prop({ required: true })
  section: string;

  @Prop({ required: true })
  evidenceKind: string;

  @Prop({ required: true })
  title: string;

  @Prop()
  issuer?: string;

  @Prop()
  documentNumber?: string;

  @Prop()
  issueDate?: string;

  // not every document expires
  @Prop()
  expirationDate?: string;

  @Prop()
  notes?: string;

  @Prop({ type: StoredFile })
  file?: StoredFile;

  @Prop({ type: TestingDetails })
  testing?: TestingDetails;

  @Prop({ type: RegulatoryDetails })
  regulatory?: RegulatoryDetails;

  // set by people; "expired" and "not provided" are worked out
  @Prop({ required: true })
  reviewStatus: string;

  @Prop({ type: Object })
  lastReview?: { by: string; at: Date; method?: string; notes?: string };

  @Prop()
  supersedesId?: string;

  @Prop()
  supersededById?: string;

  @Prop({
    type: [SchemaFactory.createForClass(DocumentHistoryEntry)],
    default: [],
  })
  history: DocumentHistoryEntry[];

  @Prop({ required: true })
  uploadedBy: string;

  createdAt: Date;
  updatedAt: Date;
}

export type ComplianceDocumentDocument = HydratedDocument<ComplianceDocument>;
export const ComplianceDocumentSchema =
  SchemaFactory.createForClass(ComplianceDocument);
ComplianceDocumentSchema.index({ artistId: 1, id: 1 }, { unique: true });
ComplianceDocumentSchema.index({ artistId: 1, productId: 1, batchId: 1 });
ComplianceDocumentSchema.index({ artistId: 1, expirationDate: 1 });
