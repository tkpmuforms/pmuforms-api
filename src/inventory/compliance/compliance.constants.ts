/**
 * What kinds of compliance documents exist, how they're grouped, and which
 * ones each default category asks for.
 *
 * Wording matters here: nothing in this file (or anything built on it) may
 * describe a product as FDA approved, certified safe or legally compliant
 * because documents were uploaded. The app records evidence and who
 * reviewed it; it doesn't make legal or safety determinations.
 */

export enum ComplianceSection {
  MANUFACTURER = 'manufacturer',
  INGREDIENTS = 'ingredients',
  SAFETY = 'safety',
  MANUFACTURING = 'manufacturing',
  REGULATORY = 'regulatory',
  BATCH = 'batch',
}

export const SECTION_LABELS: Record<ComplianceSection, string> = {
  [ComplianceSection.MANUFACTURER]: 'Manufacturer information',
  [ComplianceSection.INGREDIENTS]: 'Ingredient information',
  [ComplianceSection.SAFETY]: 'Safety documentation',
  [ComplianceSection.MANUFACTURING]: 'Manufacturing & quality',
  [ComplianceSection.REGULATORY]: 'FDA & regulatory documentation',
  [ComplianceSection.BATCH]: 'Batch documentation',
};

export type DocumentLevel = 'product' | 'batch';

/** What the evidence is. These are never interchangeable. */
export enum EvidenceKind {
  MANUFACTURER_STATEMENT = 'manufacturer-statement',
  THIRD_PARTY_CERTIFICATION = 'third-party-certification',
  LABORATORY_REPORT = 'laboratory-report',
  GOVERNMENT_REGISTRATION = 'government-registration',
  // only where a government actually approves the product (e.g. drugs)
  GOVERNMENT_APPROVAL = 'government-approval',
  OTHER = 'other',
}

export const EVIDENCE_LABELS: Record<EvidenceKind, string> = {
  [EvidenceKind.MANUFACTURER_STATEMENT]: 'Manufacturer self-attestation',
  [EvidenceKind.THIRD_PARTY_CERTIFICATION]: 'Third-party certification',
  [EvidenceKind.LABORATORY_REPORT]: 'Laboratory report',
  [EvidenceKind.GOVERNMENT_REGISTRATION]: 'Government registration or listing',
  [EvidenceKind.GOVERNMENT_APPROVAL]: 'Government approval',
  [EvidenceKind.OTHER]: 'Other',
};

/** Set by people. "Not provided" and "Expired" are worked out, not stored. */
export enum ReviewStatus {
  UPLOADED = 'uploaded',
  PENDING_REVIEW = 'pending-review',
  REVIEWED = 'reviewed',
  VERIFIED = 'verified',
  REJECTED = 'rejected',
  SUPERSEDED = 'superseded',
}

/** What a document or checklist item shows as. */
export enum DocumentStatus {
  NOT_PROVIDED = 'not-provided',
  UPLOADED = 'uploaded',
  PENDING_REVIEW = 'pending-review',
  REVIEWED = 'reviewed',
  VERIFIED = 'verified',
  REJECTED = 'rejected',
  EXPIRED = 'expired',
  SUPERSEDED = 'superseded',
}

export const STATUS_LABELS: Record<DocumentStatus, string> = {
  [DocumentStatus.NOT_PROVIDED]: 'Not provided',
  [DocumentStatus.UPLOADED]: 'Uploaded',
  [DocumentStatus.PENDING_REVIEW]: 'Pending review',
  [DocumentStatus.REVIEWED]: 'Reviewed',
  [DocumentStatus.VERIFIED]: 'Verified against issuer',
  [DocumentStatus.REJECTED]: 'Rejected',
  [DocumentStatus.EXPIRED]: 'Expired',
  [DocumentStatus.SUPERSEDED]: 'Superseded',
};

// statuses that count as the item being on file
export const PROVIDED_STATUSES = [
  DocumentStatus.UPLOADED,
  DocumentStatus.PENDING_REVIEW,
  DocumentStatus.REVIEWED,
  DocumentStatus.VERIFIED,
];

// which documents best represent a checklist item, best first
export const STATUS_RANK = [
  DocumentStatus.VERIFIED,
  DocumentStatus.REVIEWED,
  DocumentStatus.PENDING_REVIEW,
  DocumentStatus.UPLOADED,
  DocumentStatus.EXPIRED,
  DocumentStatus.REJECTED,
];

export interface DocumentType {
  id: string;
  label: string;
  section: ComplianceSection;
  levels: DocumentLevel[];
  // test reports carry lab, method, results, scope and limitations
  testing?: boolean;
  regulatory?: boolean;
  // evidence kinds that make sense for it; the first is the default
  evidence: EvidenceKind[];
  // shown with the document so it isn't read as more than it is
  caveat?: string;
}

const LAB = [
  EvidenceKind.LABORATORY_REPORT,
  EvidenceKind.MANUFACTURER_STATEMENT,
  EvidenceKind.OTHER,
];
const MAKER = [
  EvidenceKind.MANUFACTURER_STATEMENT,
  EvidenceKind.THIRD_PARTY_CERTIFICATION,
  EvidenceKind.OTHER,
];
const CERT = [
  EvidenceKind.THIRD_PARTY_CERTIFICATION,
  EvidenceKind.MANUFACTURER_STATEMENT,
  EvidenceKind.OTHER,
];

const TEST_CAVEAT =
  'Shows the results reported for what was tested. It is not a guarantee of safety for every person or skin type, and does not rule out allergic reactions.';
const MICRO_CAVEAT =
  'A microbiological test or sterility statement is not a guarantee that every container is sterile.';
const REGISTRATION_CAVEAT =
  'FDA facility registration and product listing are not FDA approval.';

export const DOCUMENT_TYPES: DocumentType[] = [
  // manufacturer
  {
    id: 'manufacturer-documentation',
    label: 'Manufacturer documentation',
    section: ComplianceSection.MANUFACTURER,
    levels: ['product'],
    evidence: MAKER,
  },
  {
    id: 'safety-data-sheet',
    label: 'Safety data sheet (SDS)',
    section: ComplianceSection.MANUFACTURER,
    levels: ['product'],
    evidence: MAKER,
  },
  // ingredients
  {
    id: 'ingredient-list',
    label: 'Ingredient list',
    section: ComplianceSection.INGREDIENTS,
    levels: ['product', 'batch'],
    evidence: MAKER,
  },
  // safety
  {
    id: 'heavy-metal-testing',
    label: 'Heavy metal testing',
    section: ComplianceSection.SAFETY,
    levels: ['product', 'batch'],
    testing: true,
    evidence: LAB,
    caveat: TEST_CAVEAT,
  },
  {
    id: 'microbiological-testing',
    label: 'Microbiological testing',
    section: ComplianceSection.SAFETY,
    levels: ['product', 'batch'],
    testing: true,
    evidence: LAB,
    caveat: MICRO_CAVEAT,
  },
  {
    id: 'sterility-documentation',
    label: 'Sterility / sterilization documentation',
    section: ComplianceSection.SAFETY,
    levels: ['product', 'batch'],
    testing: true,
    evidence: [...LAB, EvidenceKind.THIRD_PARTY_CERTIFICATION],
    caveat: MICRO_CAVEAT,
  },
  {
    id: 'irritation-testing',
    label: 'Irritation testing',
    section: ComplianceSection.SAFETY,
    levels: ['product'],
    testing: true,
    evidence: LAB,
    caveat: TEST_CAVEAT,
  },
  {
    id: 'sensitization-testing',
    label: 'Sensitization testing',
    section: ComplianceSection.SAFETY,
    levels: ['product'],
    testing: true,
    evidence: LAB,
    caveat: TEST_CAVEAT,
  },
  {
    id: 'allergy-assessment',
    label: 'Allergy-related assessment',
    section: ComplianceSection.SAFETY,
    levels: ['product'],
    testing: true,
    evidence: LAB,
    caveat: TEST_CAVEAT,
  },
  {
    id: 'toxicological-assessment',
    label: 'Toxicological assessment',
    section: ComplianceSection.SAFETY,
    levels: ['product'],
    testing: true,
    evidence: LAB,
    caveat: TEST_CAVEAT,
  },
  {
    id: 'stability-testing',
    label: 'Stability testing',
    section: ComplianceSection.SAFETY,
    levels: ['product', 'batch'],
    testing: true,
    evidence: LAB,
  },
  {
    id: 'safety-substantiation',
    label: 'Safety substantiation',
    section: ComplianceSection.SAFETY,
    levels: ['product'],
    evidence: [
      EvidenceKind.MANUFACTURER_STATEMENT,
      ...LAB.slice(0, 1),
      EvidenceKind.OTHER,
    ],
    caveat: TEST_CAVEAT,
  },
  {
    id: 'other-safety',
    label: 'Other safety documentation',
    section: ComplianceSection.SAFETY,
    levels: ['product', 'batch'],
    testing: true,
    evidence: LAB,
  },
  // manufacturing & quality
  {
    id: 'gmp-documentation',
    label: 'Good Manufacturing Practice (GMP) documentation',
    section: ComplianceSection.MANUFACTURING,
    levels: ['product'],
    evidence: CERT,
  },
  {
    id: 'manufacturing-certification',
    label: 'Manufacturing certification',
    section: ComplianceSection.MANUFACTURING,
    levels: ['product'],
    evidence: CERT,
  },
  {
    id: 'quality-management',
    label: 'Quality management documentation',
    section: ComplianceSection.MANUFACTURING,
    levels: ['product'],
    evidence: CERT,
  },
  {
    id: 'facility-information',
    label: 'Manufacturing facility information',
    section: ComplianceSection.MANUFACTURING,
    levels: ['product'],
    evidence: MAKER,
  },
  {
    id: 'quality-control-report',
    label: 'Quality control report',
    section: ComplianceSection.MANUFACTURING,
    levels: ['product', 'batch'],
    evidence: LAB,
  },
  {
    id: 'contamination-prevention',
    label: 'Contamination prevention procedures',
    section: ComplianceSection.MANUFACTURING,
    levels: ['product'],
    evidence: MAKER,
  },
  {
    id: 'manufacturing-audit',
    label: 'Manufacturing audit documentation',
    section: ComplianceSection.MANUFACTURING,
    levels: ['product'],
    evidence: CERT,
  },
  // regulatory
  {
    id: 'fda-facility-registration',
    label: 'FDA facility registration (where applicable)',
    section: ComplianceSection.REGULATORY,
    levels: ['product'],
    regulatory: true,
    evidence: [
      EvidenceKind.GOVERNMENT_REGISTRATION,
      EvidenceKind.MANUFACTURER_STATEMENT,
    ],
    caveat: REGISTRATION_CAVEAT,
  },
  {
    id: 'fda-product-listing',
    label: 'FDA cosmetic product listing (where applicable)',
    section: ComplianceSection.REGULATORY,
    levels: ['product'],
    regulatory: true,
    evidence: [
      EvidenceKind.GOVERNMENT_REGISTRATION,
      EvidenceKind.MANUFACTURER_STATEMENT,
    ],
    caveat: REGISTRATION_CAVEAT,
  },
  {
    id: 'government-approval',
    label: 'Government approval or clearance (only where it actually applies)',
    section: ComplianceSection.REGULATORY,
    levels: ['product'],
    regulatory: true,
    evidence: [EvidenceKind.GOVERNMENT_APPROVAL],
    caveat:
      'Most cosmetics, including PMU pigments, are not approved by the FDA. Use this only for products, such as prescription drugs, that a government actually approves.',
  },
  {
    id: 'package-insert',
    label: 'Package insert / prescribing information',
    section: ComplianceSection.REGULATORY,
    levels: ['product'],
    evidence: MAKER,
  },
  {
    id: 'responsible-person',
    label: 'Responsible person information',
    section: ComplianceSection.REGULATORY,
    levels: ['product'],
    regulatory: true,
    evidence: [EvidenceKind.MANUFACTURER_STATEMENT, EvidenceKind.OTHER],
  },
  {
    id: 'adverse-event-contact',
    label: 'Adverse event contact information',
    section: ComplianceSection.REGULATORY,
    levels: ['product'],
    regulatory: true,
    evidence: [EvidenceKind.MANUFACTURER_STATEMENT, EvidenceKind.OTHER],
  },
  {
    id: 'regulatory-correspondence',
    label: 'Regulatory correspondence',
    section: ComplianceSection.REGULATORY,
    levels: ['product'],
    regulatory: true,
    evidence: [EvidenceKind.OTHER, EvidenceKind.GOVERNMENT_REGISTRATION],
  },
  // batch
  {
    id: 'certificate-of-analysis',
    label: 'Certificate of Analysis (COA)',
    section: ComplianceSection.BATCH,
    levels: ['batch'],
    testing: true,
    evidence: LAB,
  },
  {
    id: 'batch-manufacturing-record',
    label: 'Batch manufacturing record reference',
    section: ComplianceSection.BATCH,
    levels: ['batch'],
    evidence: MAKER,
  },
  {
    id: 'batch-release',
    label: 'Batch release documentation',
    section: ComplianceSection.BATCH,
    levels: ['batch'],
    evidence: MAKER,
  },
];

export const documentType = (id: string) =>
  DOCUMENT_TYPES.find((t) => t.id === id);

export interface ChecklistItem {
  docType: string;
  level: DocumentLevel;
}

const p = (docType: string): ChecklistItem => ({ docType, level: 'product' });
const b = (docType: string): ChecklistItem => ({ docType, level: 'batch' });

const COSMETIC = [
  p('ingredient-list'),
  p('safety-data-sheet'),
  p('safety-substantiation'),
  p('fda-facility-registration'),
  p('fda-product-listing'),
];
const PRESCRIPTION = [
  p('government-approval'),
  p('package-insert'),
  p('safety-data-sheet'),
  p('adverse-event-contact'),
];

/**
 * Recommended documents per default category. Missing items show as
 * "Not provided" and never block receiving or use. Artists can change
 * these per category.
 */
export const DEFAULT_CHECKLISTS: Record<string, ChecklistItem[]> = {
  'pmu-pigments': [
    p('ingredient-list'),
    p('safety-data-sheet'),
    p('heavy-metal-testing'),
    p('microbiological-testing'),
    p('safety-substantiation'),
    p('gmp-documentation'),
    p('fda-facility-registration'),
    p('fda-product-listing'),
    p('responsible-person'),
    b('certificate-of-analysis'),
  ],
  neuromodulators: [...PRESCRIPTION],
  'dermal-fillers': [...PRESCRIPTION],
  'injectable-medications': [...PRESCRIPTION],
  'topical-anesthetics': [
    p('ingredient-list'),
    p('safety-data-sheet'),
    p('package-insert'),
  ],
  skincare: [...COSMETIC],
  serums: [...COSMETIC],
  microneedling: [...COSMETIC, p('sterility-documentation')],
  'medical-supplies': [
    p('sterility-documentation'),
    p('manufacturer-documentation'),
  ],
  'needles-cartridges': [
    p('sterility-documentation'),
    b('sterility-documentation'),
  ],
  other: [],
};

export const COMPLIANCE_DISCLAIMER =
  'This passport organizes the documentation on file and who reviewed it. It is not FDA approval, a safety certification or a determination of legal compliance.';

export const FDA_RESOURCES = [
  {
    title: 'Modernization of Cosmetics Regulation Act of 2022 (MoCRA)',
    url: 'https://www.fda.gov/cosmetics/cosmetics-laws-regulations/modernization-cosmetics-regulation-act-2022-mocra',
  },
  {
    title: 'Registration & listing of cosmetic product facilities and products',
    url: 'https://www.fda.gov/cosmetics/registration-listing-cosmetic-product-facilities-and-products',
  },
  {
    title: 'Tattoos & permanent makeup: fact sheet',
    url: 'https://www.fda.gov/cosmetics/cosmetic-products/tattoos-permanent-makeup-fact-sheet',
  },
  {
    title: 'Color additives',
    url: 'https://www.fda.gov/industry/color-additives',
  },
  {
    title: 'Reporting adverse events (MedWatch)',
    url: 'https://www.fda.gov/safety/medwatch-fda-safety-information-and-adverse-event-reporting-program',
  },
  {
    title: 'Recalls, market withdrawals & safety alerts',
    url: 'https://www.fda.gov/safety/recalls-market-withdrawals-safety-alerts',
  },
];

// accepted uploads
export const DOCUMENT_MIME_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
];
export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;
