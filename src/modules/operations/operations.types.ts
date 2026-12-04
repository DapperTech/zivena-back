import type { Types } from "mongoose";
import type { PurchasePricing } from "./purchase-pricing";
import type { OrderArtwork } from "../artwork/artwork.types";
import type { QuotationEntity } from "../quotations/quotation.types";

export const stages = ["confirmed", "production", "ready", "shipped", "delivered"] as const;
export type Stage = (typeof stages)[number];

export interface Purchase {
  id: string;
  supplierId: string;
  supplierName: string;
  lineIndex: number;
  quantity: number;
  received: number;
  unitCost: number;
  pricing?: PurchasePricing;
  currency: string;
  expectedOn: string;
  createdAt: Date;
}

export interface OperationEvent {
  kind:
    | "confirmation"
    | "followup"
    | "purchase"
    | "receipt"
    | "stage"
    | "allocation"
    | "quality"
    | "incident"
    | "assignment";
  detail: string;
  at: Date;
  actor: string;
  purchaseId?: string;
  quantity?: number;
}

export interface Quality {
  result: "pass" | "fail";
  items: { lineIndex: number; inspected: number; print: "ok" | "issue" | "na"; color: "ok" | "issue" }[];
  note: string;
  at: Date;
  actor: string;
}

export interface Incident {
  id: string;
  lineIndex: number;
  quantity: number;
  kind: "shortage" | "damage" | "decoration";
  note: string;
  openedAt: Date;
  openedBy: string;
  status: "open" | "resolved";
  resolution?: { note: string; at: Date; actor: string };
}

export interface Order extends Pick<
  QuotationEntity,
  "contact" | "address" | "products" | "currency" | "total" | "subtotal" | "tax" | "taxRate" | "terms" | "notes"
> {
  _id: Types.ObjectId;
  folio: string;
  quotationFolio: string;
  quotationRevision: number;
  clientId: string | null;
  leadId: string | null;
  ownerUid: string | null;
  ownerName: string | null;
  status: Stage;
  version: number;
  dueOn: string | null;
  followUpOn: string | null;
  shipment: { carrier: string; tracking: string; destination: string; sentAt: Date } | null;
  delivery: { recipient: string; at: Date } | null;
  purchases: Purchase[];
  allocations?: { lineIndex: number; quantity: number; stockId: string; at: Date }[];
  inspections?: Quality[];
  incidents?: Incident[];
  events: OperationEvent[];
  artwork: OrderArtwork;
  createdAt: Date;
  updatedAt: Date;
}

export interface Supplier {
  _id: Types.ObjectId;
  name: string;
  contact: string;
  email: string;
  phone: string;
  specialty: string;
  terms: string;
  active: boolean;
  version: number;
  updatedAt: Date;
}
