import { Types, type mongo } from "mongoose";
import type { AuthUser } from "../../shared/auth/types";
import { ConflictAppError, NotFoundAppError } from "../../shared/errors/AppError";
import { QuotationService } from "../quotations/quotation.service";
import type { QuotationItem } from "../quotations/quotation.types";
import { OrderModel as LegacyOrder } from "../orders/order.model";
import { QuotationRepository } from "../quotations/quotation.repository";
import { approvedIssue, lineQuantities } from "./operations.rules";
import { artworkRequirements, lineArtworkIntent } from "../artwork/requirements";
import { orderObjectId, orders, orderScope } from "./operations.store";
import type { Order, OperationEvent } from "./operations.types";

const quotations = new QuotationService(new QuotationRepository());

export const event = (kind: OperationEvent["kind"], detail: string, user: AuthUser): OperationEvent => ({
  kind,
  detail,
  at: new Date(),
  actor: user.name ?? user.email ?? user.uid
});

export function visibleItems(products: QuotationItem[], user: AuthUser) {
  if (user.roles?.includes("admin")) return products;
  const keys = ["variant", "variantLabel", "variantId", "publicSku", "publicName"];
  return products.map((product) => ({
    ...product,
    metadata: Object.fromEntries(
      keys.filter((key) => typeof product.metadata?.[key] === "string").map((key) => [key, product.metadata[key]])
    )
  }));
}

export function presentOrder(order: Order, user: AuthUser) {
  const { _id, artwork, purchases, events, ...data } = order;
  const artLines = artworkRequirements(order);
  const admin = user.roles?.includes("admin");
  return {
    ...data,
    id: String(_id),
    products: visibleItems(order.products, user).map((item, index) => ({ ...item, requiresArtwork: artLines[index].required })),
    lines: lineQuantities(order),
    purchases: admin ? purchases : [],
    events: admin ? events : events.filter((entry) => entry.kind !== "purchase"),
    artwork: {
      version: artwork.version,
      approvedVersion: artLines.some(line => line.required) && artLines.every(line => !line.required || line.approved)
        ? artwork.version : null,
      pendingLines: artLines.flatMap((line, index) => line.required && !line.approved ? [index] : [])
    }
  };
}

export async function getOrder(id: string, user: AuthUser) {
  const projection = { "artwork.portal": 0 as const };
  const found = await orders().findOne({ _id: orderObjectId(id), ...orderScope(user) }, { projection });
  if (!found) throw new NotFoundAppError("Pedido no encontrado.");
  return found;
}

export async function approvedQuote(id: string, user: AuthUser) {
  orderObjectId(id);
  const quotation = await quotations.getById(id, user);
  return { quotation, ...approvedIssue(quotation) };
}

export async function confirmOrder(id: string, revision: number, dueOn: string | null, user: AuthUser) {
  const { quotation, revision: approvedRevision, document } = await approvedQuote(id, user);
  const existing = await orders().findOne({ _id: orderObjectId(id) });
  if (existing) return getOrder(id, user);
  if (await LegacyOrder.exists({ quotationId: orderObjectId(id), status: { $ne: "cancelled" } })) {
    throw new ConflictAppError(
      "Esta cotización ya tiene un pedido histórico. Revisa el historial antes de iniciar una operación nueva."
    );
  }
  if (revision !== approvedRevision)
    throw new ConflictAppError("Cambió la revisión aprobada. Actualiza la cotización.");
  if (document.products.some(item => item.groupId)) {
    throw new ConflictAppError("La revisión aprobada todavía tiene opciones de kit. Conviértelas en partidas y emite una revisión antes de confirmar el pedido.");
  }
  const now = new Date();
  const order: Order = {
    _id: orderObjectId(id),
    folio: "PED-" + quotation.folio,
    quotationFolio: quotation.folio,
    quotationRevision: revision,
    clientId: document.clientId?.toString() ?? null,
    leadId: quotation.leadId ?? null,
    contact: document.contact,
    address: document.address,
    products: document.products.map(item => ({ ...item, requiresArtwork: lineArtworkIntent(item, document.notes) })),
    currency: document.currency,
    taxRate: document.taxRate,
    subtotal: document.subtotal,
    tax: document.tax,
    total: document.total,
    notes: document.notes,
    terms: document.terms,
    ownerUid: quotation.assignedTo?.uid ?? null,
    ownerName: quotation.assignedTo?.name ?? null,
    status: "confirmed",
    version: 0,
    dueOn,
    followUpOn: null,
    shipment: null,
    delivery: null,
    purchases: [],
    artwork: { version: 0, proofs: [], approvedVersion: null },
    events: [event("confirmation", "Pedido confirmado desde la revisión " + revision, user)],
    createdAt: now,
    updatedAt: now
  };
  try {
    await orders().insertOne(order);
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
    return getOrder(id, user);
  }
  return order;
}

export async function updateOrder(
  order: Order,
  version: number,
  user: AuthUser,
  changes: Partial<
    Pick<
      Order,
      | "purchases"
      | "status"
      | "shipment"
      | "delivery"
      | "dueOn"
      | "followUpOn"
      | "incidents"
      | "inspections"
      | "ownerUid"
      | "ownerName"
    >
  >,
  entry: OperationEvent,
  extraFilter: mongo.Filter<Order> = {}
) {
  if (version !== order.version)
    throw new ConflictAppError("El pedido cambió. Actualiza la ficha antes de continuar.");
  const saved = await orders().findOneAndUpdate(
    { _id: order._id, ...orderScope(user), version, status: order.status, ...extraFilter },
    { $set: { ...changes, updatedAt: entry.at }, $push: { events: entry }, $inc: { version: 1 } },
    { returnDocument: "after", projection: { "artwork.portal": 0 } }
  );
  if (!saved) throw new ConflictAppError("El pedido cambió. Actualiza la ficha antes de continuar.");
  return presentOrder(saved, user);
}

export const withId = <T extends { _id: Types.ObjectId }>(record: T) => {
  const { _id, ...rest } = record;
  return { ...rest, id: String(_id) };
};
