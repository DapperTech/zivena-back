import { Metadata } from "../../shared/types/common";

export type LeadStage = "new" | "contacted" | "proposal" | "won" | "lost";
export type LeadSource = "websiteQuote" | "websiteContact" | "manual" | "referral";
export type LeadPriority = "low" | "medium" | "high";

export type LeadProductItem = {
  productId?: string;
  publicName?: string;
  publicSku?: string;
  sku: string;
  name: string;
  variantLabel?: string;
  quantity: number;
  technique?: string;
  requiresArtwork?: boolean;
  websiteArtworkPending?: boolean;
  variantId?: string;
  variant?: string;
  imageUrl?: string;
};

export type LeadAssignee = {
  userId?: string;
  uid: string;
  name: string;
  email?: string;
};

export type LeadEntity = {
  id: string;
  title: string;
  contactName: string;
  company?: string;
  email?: string;
  phone?: string;
  source: LeadSource;
  stage: LeadStage;
  boardPosition: string;
  boardSummary?: true;
  priority: LeadPriority;
  estimatedValue: number;
  currency: string;
  deadline?: Date;
  message?: string;
  notes?: string;
  products: LeadProductItem[];
  assignedTo?: LeadAssignee;
  archivedAt?: Date;
  metadata: Metadata;
  lastActivityAt: Date;
  createdAt: Date;
  updatedAt: Date;
};
