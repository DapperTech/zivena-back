import { Router } from "express";
import { Types } from "mongoose";
import { authGuard } from "../../middlewares/authGuard";
import { requireRole } from "../../middlewares/requireRole";
import { sendSuccess } from "../../shared/http/response";
import { ConflictAppError, NotFoundAppError, ValidationAppError } from "../../shared/errors/AppError";
import {
  parse,
  paging,
  convertBody,
  followupBody,
  purchaseBody,
  receiveBody,
  stageBody,
  supplierBody,
  supplierUpdate,
  incidentBody,
  resolveIncidentBody,
  assignmentBody
} from "./operations.dto";
import { UserModel } from "../users/user.model";
import { pricePurchase } from "./purchase-pricing";
import { checkPurchase, checkQuality, checkReceipt, checkStage } from "./operations.rules";
import type { Incident } from "./operations.types";
import { approvedList, inventoryList, operationsSummary, orderList, supplierList } from "./operations.queries";
import {
  approvedQuote,
  confirmOrder,
  event,
  getOrder,
  presentOrder,
  updateOrder,
  visibleItems,
  withId
} from "./operations.service";
import { orderObjectId, suppliers } from "./operations.store";

export const operationsRoutes = Router();
const admin = requireRole("admin");
operationsRoutes.use(authGuard, requireRole("admin", "sales"), (_req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  next();
});

operationsRoutes.get("/summary", async (req, res) => {
  sendSuccess(res, await operationsSummary(req.user!));
});
operationsRoutes.get("/orders", async (req, res) => {
  sendSuccess(res, await orderList(parse(paging, req.query), req.user!));
});
operationsRoutes.get("/orders/:id", async (req, res) => {
  sendSuccess(res, presentOrder(await getOrder(String(req.params.id), req.user!), req.user!));
});
operationsRoutes.get("/quotes", async (req, res) => {
  sendSuccess(res, await approvedList(parse(paging, req.query), req.user!));
});
operationsRoutes.get("/quotes/:id", async (req, res) => {
  const { quotation, revision, document } = await approvedQuote(String(req.params.id), req.user!);
  sendSuccess(res, {
    id: quotation.id,
    folio: document.folio,
    revision,
    contact: document.contact,
    products: visibleItems(document.products, req.user!),
    currency: document.currency,
    total: document.total
  });
});
operationsRoutes.post("/quotes/:id/order", async (req, res) => {
  const input = parse(convertBody, req.body);
  const order = await confirmOrder(String(req.params.id), input.revision, input.dueOn ?? null, req.user!);
  sendSuccess(res, presentOrder(order, req.user!));
});
operationsRoutes.post("/orders/:id/assignee", admin, async (req, res) => {
  const input = parse(assignmentBody, req.body);
  const order = await getOrder(String(req.params.id), req.user!);
  const member = await UserModel.findOne({ uid: input.uid, isActive: true }).select("uid name").lean();
  if (!member) throw new NotFoundAppError("La cuenta seleccionada no está activa.");
  if (order.ownerUid === member.uid) throw new ConflictAppError("La cuenta ya tiene asignado el pedido.");
  const entry = event(
    "assignment",
    "Responsable actualizado de " + (order.ownerName ?? "Sin responsable") + " a " + member.name,
    req.user!
  );
  sendSuccess(
    res,
    await updateOrder(order, input.version, req.user!, { ownerUid: member.uid, ownerName: member.name }, entry)
  );
});
operationsRoutes.post("/orders/:id/followups", async (req, res) => {
  const input = parse(followupBody, req.body);
  const order = await getOrder(String(req.params.id), req.user!);
  if (order.status === "delivered") throw new ConflictAppError("El pedido ya fue entregado.");
  sendSuccess(
    res,
    await updateOrder(
      order,
      input.version,
      req.user!,
      {
        dueOn: input.dueOn,
        followUpOn: input.followUpOn
      },
      event("followup", input.detail, req.user!)
    )
  );
});
operationsRoutes.post("/orders/:id/stage", admin, async (req, res) => {
  const input = parse(stageBody, req.body);
  const order = await getOrder(String(req.params.id), req.user!);
  checkStage(order, input.status);
  if (input.status === "ready") {
    checkQuality(order, input.quality);
    const passed = input.quality.result === "pass";
    const entry = event(
      "quality",
      passed ? "Calidad aprobada. Pedido listo para envío" : "Calidad rechazada: " + input.quality.note,
      req.user!
    );
    const inspection = { ...input.quality, actor: entry.actor, at: entry.at };
    sendSuccess(
      res,
      await updateOrder(
        order,
        input.version,
        req.user!,
        {
          status: passed ? "ready" : "production",
          inspections: [...(order.inspections ?? []), inspection]
        },
        entry,
        { "artwork.version": order.artwork.version }
      )
    );
    return;
  }
  const labels = {
    production: "Producción iniciada",
    shipped: "Salida de almacén y envío del pedido",
    delivered: "Entrega confirmada"
  };
  const entry = event("stage", labels[input.status], req.user!);
  const changes = {
    status: input.status,
    ...(input.status === "shipped" && {
      shipment: {
        carrier: input.carrier,
        tracking: input.tracking,
        destination: input.destination,
        sentAt: entry.at
      }
    }),
    ...(input.status === "delivered" && {
      delivery: { recipient: input.recipient, at: entry.at },
      followUpOn: null
    })
  };
  // Artwork has its own edit counter. Compare both fields in the same write that locks production.
  const gate =
    input.status === "production"
      ? { "artwork.version": order.artwork.version, "artwork.approvedVersion": order.artwork.approvedVersion }
      : {};
  sendSuccess(res, await updateOrder(order, input.version, req.user!, changes, entry, gate));
});
operationsRoutes.get("/suppliers", admin, async (req, res) => {
  sendSuccess(res, await supplierList(parse(paging, req.query)));
});
operationsRoutes.post("/suppliers", admin, async (req, res) => {
  const { requestId, ...fields } = parse(supplierBody, req.body);
  const doc = await suppliers().findOneAndUpdate(
    { _id: orderObjectId(requestId) },
    { $setOnInsert: { ...fields, version: 0, active: true, updatedAt: new Date() } },
    { upsert: true, returnDocument: "after" }
  );
  sendSuccess(res, withId(doc!));
});
operationsRoutes.put("/suppliers/:id", admin, async (req, res) => {
  const { version, ...fields } = parse(supplierUpdate, req.body);
  const saved = await suppliers().findOneAndUpdate(
    { _id: orderObjectId(String(req.params.id)), version },
    { $set: { ...fields, updatedAt: new Date() }, $inc: { version: 1 } },
    { returnDocument: "after" }
  );
  if (!saved) throw new ConflictAppError("El proveedor cambió. Actualiza el directorio.");
  sendSuccess(res, withId(saved));
});
operationsRoutes.post("/orders/:id/purchases", admin, async (req, res) => {
  const input = parse(purchaseBody, req.body);
  const order = await getOrder(String(req.params.id), req.user!);
  checkPurchase(order, input.lineIndex, input.quantity);
  const supplier = await suppliers().findOne({ _id: orderObjectId(input.supplierId), active: true });
  if (!supplier) throw new NotFoundAppError("Selecciona un proveedor activo.");
  const entry = event(
    "purchase",
    "Orden de compra para " + supplier.name + " · " + order.products[input.lineIndex].sku,
    req.user!
  );
  const purchase = {
    id: new Types.ObjectId().toString(),
    supplierId: String(supplier._id),
    supplierName: supplier.name,
    lineIndex: input.lineIndex,
    quantity: input.quantity,
    unitCost: input.unitCost,
    ...(input.pricing && { pricing: pricePurchase(input.quantity, input.unitCost, input.pricing) }),
    currency: input.currency,
    received: 0,
    expectedOn: input.expectedOn,
    createdAt: entry.at
  };
  sendSuccess(
    res,
    await updateOrder(
      order,
      input.version,
      req.user!,
      { purchases: [...order.purchases, purchase] },
      { ...entry, purchaseId: purchase.id, quantity: purchase.quantity }
    )
  );
});
operationsRoutes.post("/orders/:id/purchases/:purchaseId/receipts", admin, async (req, res) => {
  const input = parse(receiveBody, req.body);
  const order = await getOrder(String(req.params.id), req.user!);
  const purchase = order.purchases.find((entry) => entry.id === req.params.purchaseId);
  checkReceipt(order, purchase, input.quantity);
  const changes = order.purchases.map((entry) =>
    entry.id === purchase.id ? { ...entry, received: entry.received + input.quantity } : entry
  );
  const receipt = event(
    "receipt",
    "Entrada de " +
      input.quantity +
      " piezas · " +
      order.products[purchase.lineIndex].sku +
      " · " +
      input.reference,
    req.user!
  );
  sendSuccess(
    res,
    await updateOrder(
      order,
      input.version,
      req.user!,
      { purchases: changes },
      { ...receipt, purchaseId: purchase.id, quantity: input.quantity }
    )
  );
});
operationsRoutes.post("/orders/:id/incidents", async (req, res) => {
  const input = parse(incidentBody, req.body);
  const order = await getOrder(String(req.params.id), req.user!);
  if (order.status !== "shipped" && order.status !== "delivered")
    throw new ConflictAppError("Registra incidencias después del envío.");
  const product = order.products[input.lineIndex];
  if (!product || input.quantity > product.quantity)
    throw new ValidationAppError("Revisa la partida y el número de piezas afectadas.");
  const entry = event("incident", "Incidencia abierta · " + product.sku + " · " + input.note, req.user!);
  const incident: Incident = {
    id: new Types.ObjectId().toHexString(),
    kind: input.kind,
    note: input.note,
    lineIndex: input.lineIndex,
    quantity: input.quantity,
    openedAt: entry.at,
    openedBy: entry.actor,
    status: "open"
  };
  sendSuccess(
    res,
    await updateOrder(
      order,
      input.version,
      req.user!,
      { incidents: [...(order.incidents ?? []), incident] },
      entry
    )
  );
});
operationsRoutes.post("/orders/:id/incidents/:incidentId/resolve", admin, async (req, res) => {
  const input = parse(resolveIncidentBody, req.body);
  const order = await getOrder(String(req.params.id), req.user!);
  const found = order.incidents?.find((item) => item.id === req.params.incidentId);
  if (!found) throw new NotFoundAppError("Incidencia no encontrada.");
  if (found.status !== "open") throw new ConflictAppError("La incidencia ya se resolvió.");
  const entry = event("incident", "Incidencia resuelta · " + input.note, req.user!);
  const incidents = order.incidents!.map((item) =>
    item.id === found.id
      ? {
          ...item,
          status: "resolved" as const,
          resolution: { note: input.note, actor: entry.actor, at: entry.at }
        }
      : item
  );
  sendSuccess(res, await updateOrder(order, input.version, req.user!, { incidents }, entry));
});
operationsRoutes.get("/inventory", admin, async (req, res) => {
  sendSuccess(res, await inventoryList(parse(paging, req.query)));
});
