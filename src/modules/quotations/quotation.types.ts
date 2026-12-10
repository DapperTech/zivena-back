import { Address, Metadata } from "../../shared/types/common";

export type QuotationStatus =
  | "draft"
  | "generated"
  | "sent"
  | "approved"
  | "rejected"
  | "expired";

export type QuotationSource = "manual" | "website";

export type QuotationContact = {
  name: string;
  company?: string;
  email?: string;
  phone?: string;
};

export type QuotationAssignee = {
  userId?: string;
  uid: string;
  name: string;
  email?: string;
};

export type QuotationItemPricing = {
  unitCost?: number | null;
  source?: string | null;
  reference?: string | null;
  updatedAt?: Date | null;
  /** Supplier cost breakdown per piece, before tax. */
  productUnitCost?: number | null;
  printingUnitCost?: number | null;
  minimumCharge?: number | null;
  /** Quantity the supplier cost was requested for; a different line quantity makes it stale. */
  quantity?: number | null;
  technique?: string | null;
  status?: "priced" | "partial" | "manual" | null;
  message?: string | null;
};

export type QuotationGroup = {
  id: string;
  title: string;
  description?: string;
  selection: "single" | "multiple";
};

export type QuotationPublication = {
  token: string;
  enabled: boolean;
  createdAt: Date;
  notifiedRevision?: number;
  notifiedAt?: Date;
  firstViewedAt?: Date;
  lastViewedAt?: Date;
  viewCount: number;
  lastSelectionAt?: Date;
  selectionSeenAt?: Date;
};

export type QuotationSelection = {
  id: string;
  revision: number;
  submittedAt: Date;
  items: Array<{ lineId: string; quantity?: number }>;
  comment?: string;
  contactName?: string;
};

export type QuotationItem = {
  lineId?: string;
  groupId?: string;
  pricing?: QuotationItemPricing;
  productId?: string;
  sku: string;
  name: string;
  imageUrl?: string;
  technique?: string;
  requiresArtwork?: boolean;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  metadata: Metadata;
};

export type QuotationEntity = {
  id: string;
  folio: string;
  clientId?: string;
  leadId?: string;
  source: QuotationSource;
  contact: QuotationContact;
  products: QuotationItem[];
  address?: Address;
  groups: QuotationGroup[];
  showPrices: boolean;
  publication?: QuotationPublication;
  selections: QuotationSelection[];
  status: QuotationStatus;
  subtotal: number;
  taxRate: number;
  tax: number;
  total: number;
  currency: string;
  expiresAt?: Date;
  notes?: string;
  terms?: string;
  assignedTo?: QuotationAssignee;
  generatedAt?: Date;
  version: number;
  revision: number;
  revisions: QuotationRevision[];
  events: QuotationEvent[];
  metadata: Metadata;
  createdAt: Date;
  updatedAt: Date;
};

export type QuotationRevision = {
  number: number;
  generatedAt: Date;
  generatedBy?: string;
  document: Pick<QuotationEntity,
    "folio" | "clientId" | "contact" | "products" | "address" | "subtotal" |
    "taxRate" | "tax" | "total" | "currency" | "expiresAt" | "notes" | "terms"> &
    Partial<Pick<QuotationEntity, "groups" | "showPrices">>;
};

export type QuotationEvent = {
  revision: number;
  status: QuotationStatus;
  at: Date;
  by?: string;
  estimatedAt?: true;
};
