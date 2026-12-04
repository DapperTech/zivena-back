import { createHash } from "node:crypto";
import { Router } from "express";
import mongoose, { type mongo } from "mongoose";
import { z } from "zod";
import { authGuard } from "../../middlewares/authGuard";
import { requireRole } from "../../middlewares/requireRole";
import { ConflictAppError, NotFoundAppError, ValidationAppError } from "../../shared/errors/AppError";
import { sendSuccess } from "../../shared/http/response";
import type { QuotationItem } from "../quotations/quotation.types";
import { orders, orderObjectId } from "../operations/operations.store";
import { parse } from "../operations/operations.dto";

const text = z.string().trim().min(1).max(180);
const common = { key: z.uuid(), quantity: z.int().min(1).max(10_000_000), reference: text };
const movement = z.discriminatedUnion("kind", [
  z.strictObject({
    ...common,
    kind: z.literal("opening"),
    sku: text,
    name: text,
    variant: z.string().trim().max(180)
  }),
  z.strictObject({
    ...common,
    kind: z.literal("add"),
    sku: text,
    name: text,
    variant: z.string().trim().max(180)
  }),
  z.strictObject({ ...common, kind: z.literal("remove"), stockId: z.hash("sha256") }),
  z.strictObject({
    ...common,
    kind: z.literal("reserve"),
    stockId: z.hash("sha256"),
    orderId: z.string().regex(/^[a-f\d]{24}$/i),
    lineIndex: z.int().nonnegative()
  })
]);
type Input = z.infer<typeof movement>;
type Stock = { _id: string; sku: string; name: string; variant: string; available: number; updatedAt: Date };
type Movement = {
  _id: string;
  fingerprint: string;
  stockId: string;
  sku: string;
  variant: string;
  kind: Input["kind"];
  delta: number;
  availableAfter: number;
  reference: string;
  actor: string;
  at: Date;
  orderId?: string;
  folio?: string;
  lineIndex?: number;
};
const stock = () => mongoose.connection.db!.collection<Stock>("erp_warehouse");
const log = () => mongoose.connection.db!.collection<Movement>("erp_warehouse_movements");
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const normalize = (v: string) => v.trim().normalize("NFC").toUpperCase();
export const stockKey = (sku: string, variant: string) =>
  hash(JSON.stringify([normalize(sku), normalize(variant)]));
export const variantKey = (item: Pick<QuotationItem, "metadata">) =>
  [item.metadata?.variantId, item.metadata?.variant, item.metadata?.variantLabel].find(
    (v): v is string => typeof v === "string" && Boolean(v.trim())
  ) || "";
const publicMovement = ({ fingerprint, ...value }: Movement) => value;
function replay(previous: Movement, fingerprint: string) {
  if (previous.fingerprint !== fingerprint)
    throw new ConflictAppError("Esta operación ya se usó con otros datos.");
  return publicMovement(previous);
}

export async function postMovement(input: Input, actor: string) {
  const fingerprint = hash(JSON.stringify(input));
  const execute = async (session: mongo.ClientSession) => {
    const previous = await log().findOne({ _id: input.key }, { session });
    if (previous) return replay(previous, fingerprint);
    const at = new Date();
    const inbound = input.kind === "add" || input.kind === "opening";
    const stockId = inbound ? stockKey(input.sku, input.variant) : input.stockId;
    const delta = inbound ? input.quantity : -input.quantity;
    const options = { session, returnDocument: "after" as const };
    if (input.kind === "opening" && (await stock().findOne({ _id: stockId }, { session })))
      throw new ConflictAppError("La existencia inicial ya se registró para este SKU y variante.");
    const balance = inbound
      ? await stock().findOneAndUpdate(
          { _id: stockId },
          {
            $setOnInsert: { sku: input.sku, variant: input.variant, name: input.name },
            $inc: { available: delta },
            $set: { updatedAt: at }
          },
          { ...options, upsert: true }
        )
      : await stock().findOneAndUpdate(
          { _id: stockId, available: { $gte: input.quantity } },
          { $inc: { available: delta }, $set: { updatedAt: at } },
          options
        );
    if (!balance) throw new ConflictAppError("No hay suficientes piezas libres en esta variante.");
    let linked: { orderId?: string; folio?: string; lineIndex?: number } = {};
    if (input.kind === "reserve") {
      const order = await orders().findOne({ _id: orderObjectId(input.orderId) }, { session });
      if (!order) throw new NotFoundAppError("Pedido no encontrado.");
      const item = order.products[input.lineIndex];
      if (!item || stockKey(item.sku, variantKey(item)) !== stockId)
        throw new ValidationAppError("El SKU y la variante deben coincidir con la partida.");
      const committed = [...order.purchases, ...(order.allocations || [])]
        .filter((p) => p.lineIndex === input.lineIndex)
        .reduce((sum, p) => sum + p.quantity, 0);
      if (order.status !== "confirmed" || committed + input.quantity > item.quantity)
        throw new ConflictAppError("El pedido ya avanzó o la partida ya tiene abastecimiento suficiente.");
      const write = await orders().updateOne(
        { _id: order._id, version: order.version, status: "confirmed" },
        {
          $push: {
            allocations: { lineIndex: input.lineIndex, quantity: input.quantity, stockId, at },
            events: {
              kind: "allocation",
              detail: "Reserva de almacén · " + item.sku + " · " + input.reference,
              at,
              actor,
              quantity: input.quantity
            }
          },
          $inc: { version: 1 },
          $set: { updatedAt: at }
        },
        { session }
      );
      if (!write.matchedCount) throw new ConflictAppError("El pedido cambió. Actualiza sus partidas.");
      linked = { orderId: input.orderId, folio: order.folio, lineIndex: input.lineIndex };
    }
    const entry: Movement = {
      _id: input.key,
      fingerprint,
      stockId,
      sku: balance.sku,
      variant: balance.variant,
      kind: input.kind,
      delta,
      availableAfter: balance.available,
      reference: input.reference,
      actor,
      at,
      ...linked
    };
    await log().insertOne(entry, { session });
    return publicMovement(entry);
  };
  try {
    return await mongoose.connection.transaction(execute);
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
    const previous = await log().findOne({ _id: input.key });
    if (previous) return replay(previous, fingerprint);
    throw new ConflictAppError("El saldo cambió durante el registro. Actualiza antes de reintentar.");
  }
}

export const warehouseRoutes = Router();
warehouseRoutes.use(authGuard, requireRole("admin"), (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});
const page = z.coerce.number().int().min(1).max(100000).default(1);
warehouseRoutes.get("/", async (req, res) => {
  const query = parse(z.object({ search: z.string().trim().max(80).default(""), page }), req.query);
  const literal = new RegExp(query.search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  const rows = await stock()
    .find({ $or: [{ name: literal }, { sku: literal }, { variant: literal }] })
    .sort({ sku: 1, variant: 1, _id: 1 })
    .skip((query.page - 1) * 25)
    .limit(26)
    .toArray();
  sendSuccess(res, { items: rows.slice(0, 25), next: rows.length > 25 });
});
warehouseRoutes.get("/movements", async (req, res) => {
  const query = parse(z.object({ stockId: z.hash("sha256"), page }), req.query);
  const rows = await log()
    .find({ stockId: query.stockId })
    .sort({ at: -1, _id: 1 })
    .skip((query.page - 1) * 25)
    .limit(26)
    .toArray();
  sendSuccess(res, { items: rows.slice(0, 25).map(publicMovement), next: rows.length > 25 });
});
warehouseRoutes.post("/movements", async (req, res) =>
  sendSuccess(res, await postMovement(parse(movement, req.body), req.user!.uid), 201)
);
