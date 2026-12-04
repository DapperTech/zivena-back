import { createHash } from "node:crypto";
import mongoose from "mongoose";
import { ConflictAppError, NotFoundAppError, ValidationAppError } from "../../shared/errors/AppError";
import { orderObjectId, orders, suppliers } from "../operations/operations.store";
import type {
  AdvanceInput,
  ExpenseInput,
  JournalInput,
  ListQuery,
  PaymentInput,
  PurchaseInput,
  ReversalInput,
  SaleInput,
  SourceQuery
} from "./finance.dto";
import {
  accumulate,
  cents,
  emptyTotals,
  FinanceRecord,
  Kind,
  Payment,
  postings,
  statements,
  today
} from "./ledger";

const records = () => mongoose.connection.db!.collection<FinanceRecord>("erp_finance");
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const duplicate = (e: unknown) => e !== null && typeof e === "object" && "code" in e && e.code === 11000;
const pageSize = 25;

async function save(record: FinanceRecord, session?: mongoose.ClientSession) {
  if (session) {
    const existing = await records().findOne({ _id: record._id }, { session });
    if (existing?.requestHash === record.requestHash) return view(existing);
    if (existing) throw new ConflictAppError("El documento de origen ya está contabilizado.");
  }
  try {
    await records().insertOne(record, { session });
    return view(record);
  } catch (error) {
    if (!duplicate(error)) throw error;
    if (session) throw new ConflictAppError("El UUID o documento de origen ya está vinculado.");
    const existing = await records().findOne({ _id: record._id });
    if (existing?.requestHash === record.requestHash) return view(existing);
    throw new ConflictAppError("El origen o el folio ya tiene un registro financiero con otros datos.");
  }
}
function header(
  kind: Kind,
  input: { requestId: string; reference: string; issuedOn: string; fiscalRef?: string; dueOn?: string },
  actor: string
) {
  const { requestId, ...details } = input;
  return {
    kind,
    actor,
    issuedOn: input.issuedOn,
    ...(input.dueOn && { dueOn: input.dueOn }),
    ...(input.fiscalRef && { fiscalRef: input.fiscalRef.toUpperCase() }),
    lastMovementOn: input.issuedOn,
    reference: input.reference,
    createdAt: new Date(),
    payments: [],
    requestHash: hash(JSON.stringify(details))
  };
}
const view = (doc: FinanceRecord) => {
  const { _id, requestHash, ...fields } = doc;
  return { ...fields, id: _id };
};
async function withOrder<T>(
  id: string,
  operation: (
    order: import("../operations/operations.types").Order,
    session: mongoose.ClientSession
  ) => Promise<T>
): Promise<T> {
  return mongoose.connection.transaction(async (session) => {
    // Serialize issuance and advances for this order. Receipts racing an issuance cannot escape its application.
    const order = await orders().findOneAndUpdate(
      { _id: orderObjectId(id) },
      { $inc: { financeRevision: 1 } },
      { session, returnDocument: "after" }
    );
    if (!order) throw new NotFoundAppError("No se encontró el pedido.");
    return operation(order, session);
  });
}
async function advanceBalance(orderId: string, session: mongoose.ClientSession) {
  const [summary] = await records()
    .aggregate<{ amount: number; latest: string }>(
      [
        { $match: { orderId, kind: "advance" } },
        { $group: { _id: null, amount: { $sum: "$gross" }, latest: { $max: "$issuedOn" } } }
      ],
      { session }
    )
    .toArray();
  return summary ?? { amount: 0, latest: "" };
}
export async function advance(input: AdvanceInput, actor: string) {
  return withOrder(input.orderId, async (order, session) => {
    const gross = cents(input.gross);
    const record: FinanceRecord = {
      ...header("advance", input, actor),
      _id: "advance:" + hash(input.orderId + "|" + input.reference.toUpperCase()),
      orderId: input.orderId,
      sourceId: input.orderId,
      sourceFolio: order.folio,
      partyId: order.clientId,
      party: order.contact.company || order.contact.name,
      memo: "Anticipo · " + order.folio,
      currency: order.currency,
      gross,
      tax: 0,
      cost: 0,
      balance: 0
    };
    const previous = await records().findOne({ _id: record._id }, { session });
    if (previous?.requestHash === record.requestHash) return view(previous);
    if (await records().findOne({ _id: "sale:" + input.orderId }, { session }))
      throw new ConflictAppError("El pedido ya está facturado. Registra un cobro sobre la factura.");
    const pending = await advanceBalance(input.orderId, session);
    if (gross + pending.amount > cents(order.total))
      throw new ConflictAppError("Los anticipos superarían el total del pedido.");
    return save(record, session);
  });
}
export async function sale(input: SaleInput, actor: string) {
  return withOrder(input.orderId, async (order, session) => {
    const gross = cents(order.total),
      tax = cents(order.tax);
    if (!gross || tax > gross)
      throw new ValidationAppError("Revisa los importes del pedido antes de facturarlo.");
    const advances = await advanceBalance(input.orderId, session);
    if (advances.latest > input.issuedOn)
      throw new ConflictAppError("La factura debe ser de fecha igual o posterior a los anticipos aplicados.");
    const items = order.products.map((p) => ({
      sku: p.sku,
      name: p.name,
      quantity: p.quantity,
      unit: cents(p.unitPrice),
      total: cents(p.totalPrice)
    }));
    return save(
      {
        ...header("sale", input, actor),
        _id: "sale:" + input.orderId,
        sourceId: input.orderId,
        orderId: input.orderId,
        sourceFolio: order.folio,
        memo: "Venta · " + order.folio,
        party: order.contact.company || order.contact.name,
        partyId: order.clientId,
        currency: order.currency,
        gross,
        tax,
        cost: cents(input.cost),
        balance: gross - advances.amount,
        appliedAdvances: advances.amount,
        items
      },
      session
    );
  });
}
export async function purchaseLines(orderId: string, purchaseId: string) {
  const order = await orders().findOne({ _id: orderObjectId(orderId) });
  const selected = order?.purchases.find((p) => p.id === purchaseId);
  if (!order || !selected) throw new NotFoundAppError("No se encontró la compra del pedido.");
  const booked = await records()
    .find({ orderId, kind: "purchase" }, { projection: { sourceId: 1, purchaseIds: 1 } })
    .toArray();
  const used = new Set(booked.flatMap((doc) => doc.purchaseIds || [doc.sourceId || ""]));
  return order.purchases
    .filter(
      (p) =>
        !used.has(p.id) &&
        p.supplierId === selected.supplierId &&
        p.currency === selected.currency &&
        p.quantity === p.received
    )
    .map((p) => ({
      id: p.id,
      label: order.products[p.lineIndex].sku + " · " + order.products[p.lineIndex].name,
      quantity: p.quantity,
      gross: p.pricing?.grossCents ?? cents(p.quantity * p.unitCost),
      tax: p.pricing?.taxCents ?? null,
      currency: p.currency
    }));
}
export async function purchase(input: PurchaseInput, actor: string) {
  return withOrder(input.orderId, async (order, session) => {
    const ids = [...new Set([input.purchaseId, ...(input.additionalIds || [])])].sort();
    const lines = order.purchases.filter((p) => ids.includes(p.id));
    if (lines.length !== ids.length)
      throw new NotFoundAppError("No se encontraron todas las partidas del pedido.");
    const first = lines[0];
    if (
      lines.some(
        (p) => p.quantity !== p.received || p.supplierId !== first.supplierId || p.currency !== first.currency
      )
    )
      throw new ConflictAppError("Selecciona partidas recibidas del mismo proveedor y moneda.");
    const items = lines.map((p) => ({
      sku: order.products[p.lineIndex].sku,
      name: order.products[p.lineIndex].name,
      quantity: p.quantity,
      unit: cents(p.unitCost),
      total: p.pricing?.grossCents ?? cents(p.quantity * p.unitCost),
      unitBasis: p.pricing?.basis ?? "gross"
    }));
    const gross = items.reduce((sum, item) => sum + item.total, 0),
      tax = cents(input.tax);
    if (!gross || !Number.isSafeInteger(gross) || tax > gross)
      throw new ValidationAppError("Revisa el total y el impuesto incluido de la compra.");
    const knownTax = lines.reduce((sum, p) => sum + (p.pricing?.taxCents ?? 0), 0);
    const legacyGross = lines.reduce((sum, p, i) => sum + (p.pricing ? 0 : items[i].total), 0);
    if (tax < knownTax || tax > knownTax + legacyGross)
      throw new ValidationAppError("El IVA debe coincidir con el desglose registrado en las partidas de compra.");

    const record: FinanceRecord = {
      ...header(
        "purchase",
        { ...input, purchaseId: ids[0], additionalIds: ids.slice(1) } as PurchaseInput,
        actor
      ),
      _id: "purchase:" + ids[0],
      sourceId: ids[0],
      purchaseIds: ids,
      orderId: input.orderId,
      sourceFolio: order.folio,
      memo: "Compra · " + order.folio,
      party: first.supplierName,
      partyId: first.supplierId,
      currency: first.currency,
      gross,
      tax,
      cost: 0,
      balance: gross,
      items
    };
    const booked = await records().findOne(
      {
        orderId: input.orderId,
        kind: "purchase",
        $or: [{ purchaseIds: { $in: ids } }, { sourceId: { $in: ids } }]
      },
      { session }
    );
    if (booked?.requestHash === record.requestHash) return view(booked);
    if (booked) throw new ConflictAppError("Una de las partidas ya está vinculada a otra factura.");
    return save(record, session);
  });
}
export async function expense(input: ExpenseInput, actor: string) {
  const supplier = await suppliers().findOne({ _id: orderObjectId(input.supplierId) });
  if (!supplier) throw new NotFoundAppError("No se encontró el proveedor.");
  const gross = cents(input.gross);
  return save({
    ...header("expense", input, actor),
    _id: "expense:" + hash(input.supplierId + "|" + input.reference.toUpperCase()),
    memo: input.memo,
    party: supplier.name,
    partyId: input.supplierId,
    currency: input.currency,
    gross,
    tax: cents(input.tax),
    cost: 0,
    balance: gross
  });
}
export async function journal(input: JournalInput, actor: string) {
  return save({
    ...header(input.kind, input, actor),
    _id: "journal:" + input.requestId,
    memo: input.memo,
    party: "Zivena",
    partyId: null,
    currency: input.currency,
    gross: cents(input.gross),
    cost: 0,
    tax: 0,
    balance: 0
  });
}

export function settlementMatch(id: string, key: string, amount: number, date: string) {
  return {
    _id: id,
    kind: { $in: ["sale", "expense", "purchase"] as Kind[] },
    issuedOn: { $lte: date },
    lastMovementOn: { $lte: date },
    balance: { $gte: amount },
    "payments.key": { $ne: key }
  };
}
async function get(id: string) {
  const doc = await records().findOne({ _id: id });
  if (!doc) throw new NotFoundAppError("No se encontró el registro financiero.");
  return doc;
}
export async function pay(id: string, input: PaymentInput, actor: string) {
  const amount = cents(input.amount);
  const payment: Payment = {
    key: input.requestId,
    date: input.date,
    reference: input.reference,
    amount,
    actor
  };
  // Balance + payment + postings share one Mongo document. Both preconditions are evaluated at write time.
  const result = await records().findOneAndUpdate(
    settlementMatch(id, payment.key, amount, payment.date),
    { $set: { lastMovementOn: payment.date }, $inc: { balance: -amount }, $push: { payments: payment } },
    { returnDocument: "after" }
  );
  if (result) return view(result);
  const doc = await get(id);
  const previous = doc.payments.find((p) => p.key === payment.key);
  if (
    previous &&
    previous.date === payment.date &&
    previous.reference === payment.reference &&
    previous.amount === amount
  )
    return view(doc);
  throw new ConflictAppError("Revisa el saldo disponible, la fecha y los abonos registrados.");
}
export async function reverse(id: string, key: string, input: ReversalInput, actor: string) {
  const doc = await get(id);
  const payment = doc.payments.find((p) => p.key === key);
  if (!payment) throw new NotFoundAppError("No se encontró el movimiento.");
  if (input.date < payment.date)
    throw new ValidationAppError("El reverso debe ser de la fecha del abono o posterior.");
  const result = await records().findOneAndUpdate(
    {
      _id: id,
      lastMovementOn: { $lte: input.date },
      payments: { $elemMatch: { key, reversal: { $exists: false } } }
    },
    {
      $inc: { balance: payment.amount },
      $set: { lastMovementOn: input.date, "payments.$.reversal": { ...input, actor } }
    },
    { returnDocument: "after" }
  );
  if (result) return view(result);
  const current = await get(id);
  const reversal = current.payments.find((p) => p.key === key)?.reversal;
  if (reversal?.reason === input.reason && reversal.date === input.date) return view(current);
  throw new ConflictAppError(
    "Revisa los reversos registrados y usa una fecha igual o posterior al último movimiento."
  );
}
export async function fiscal(id: string, ref: string) {
  const normalized = ref.toUpperCase();
  const result = await records()
    .findOneAndUpdate(
      {
        _id: id,
        kind: { $in: ["sale", "purchase", "expense"] },
        $or: [{ fiscalRef: { $exists: false } }, { fiscalRef: normalized }]
      },
      { $set: { fiscalRef: normalized } },
      { returnDocument: "after" }
    )
    .catch((error) => {
      if (duplicate(error)) throw new ConflictAppError("El UUID fiscal ya está vinculado a otro documento.");
      throw error;
    });
  if (result) return view(result);
  await get(id);
  throw new ConflictAppError("El documento ya tiene otra referencia fiscal o no admite comprobantes.");
}
export async function list(input: ListQuery) {
  const filters: mongoose.mongo.Filter<FinanceRecord> = input.kind ? { kind: input.kind } : {};
  if (input.state === "open" || input.state === "overdue") filters.balance = { $gt: 0 };
  if (input.state === "overdue") filters.dueOn = { $lt: today() };
  if (input.state === "closed") {
    filters.balance = 0;
    filters.dueOn = { $type: "string" };
  }
  if (input.search) {
    const term = new RegExp(escaped(input.search), "i");
    filters.$or = [{ reference: term }, { party: term }, { sourceFolio: term }, { fiscalRef: term }];
  }
  const [rows, total] = await Promise.all([
    records()
      .find(filters)
      .sort({ issuedOn: -1, _id: 1 })
      .skip((input.page - 1) * pageSize)
      .limit(pageSize)
      .toArray(),
    records().countDocuments(filters)
  ]);
  return { items: rows.map(view), page: input.page, pageSize, total };
}
export async function detail(id: string) {
  const record = await get(id);
  return { ...view(record), postings: postings(record).sort((a, b) => a.date.localeCompare(b.date)) };
}
export async function reports(from: string, to: string) {
  const grouped = new Map<string, ReturnType<typeof emptyTotals>>();
  const cursor = records().find({ issuedOn: { $lte: to } });
  try {
    for await (const doc of cursor) {
      const totals = grouped.get(doc.currency) ?? emptyTotals();
      accumulate(totals, doc, from, to);
      grouped.set(doc.currency, totals);
    }
  } finally {
    await cursor.close();
  }
  return [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, totals]) => ({ currency, ...statements(totals) }));
}
export async function sources(input: SourceQuery) {
  const regex = new RegExp(escaped(input.search), "i"),
    skip = (input.page - 1) * pageSize;
  if (input.type === "expense") {
    const docs = await suppliers()
      .find({ active: true, name: regex })
      .sort({ name: 1, _id: 1 })
      .skip(skip)
      .limit(pageSize + 1)
      .toArray();
    return {
      items: docs.slice(0, pageSize).map((d) => ({ id: d._id.toHexString(), label: d.name })),
      next: docs.length > pageSize
    };
  }
  const isPurchase = input.type === "purchase";
  const pipeline: mongoose.mongo.Document[] = [];
  if (isPurchase)
    pipeline.push(
      { $unwind: "$purchases" },
      { $match: { $expr: { $eq: ["$purchases.received", "$purchases.quantity"] } } }
    );
  pipeline.push(
    {
      $match: {
        $or: [
          { folio: regex },
          { "contact.name": regex },
          { "contact.company": regex },
          ...(isPurchase ? [{ "purchases.supplierName": regex }] : [])
        ]
      }
    },
    {
      $set: {
        recordId: { $concat: [input.type + ":", isPurchase ? "$purchases.id" : { $toString: "$_id" }] }
      }
    },
    isPurchase
      ? {
          $lookup: {
            from: "erp_finance",
            localField: "purchases.id",
            foreignField: "purchaseIds",
            as: "booked",
            pipeline: [{ $project: { _id: 1 } }]
          }
        }
      : {
          $lookup: {
            from: "erp_finance",
            localField: "recordId",
            foreignField: "_id",
            as: "booked",
            pipeline: [{ $project: { _id: 1 } }]
          }
        },
    { $match: { "booked.0": { $exists: false } } },
    { $sort: { createdAt: -1, recordId: 1 } },
    { $skip: skip },
    { $limit: pageSize + 1 },
    {
      $project: {
        _id: 0,
        orderId: { $toString: "$_id" },
        id: isPurchase ? "$purchases.id" : { $toString: "$_id" },
        label: {
          $concat: [
            "$folio",
            " · ",
            isPurchase ? "$purchases.supplierName" : { $ifNull: ["$contact.company", "$contact.name"] },
            ...(isPurchase ? [" · ", { $arrayElemAt: ["$products.sku", "$purchases.lineIndex"] }] : [])
          ]
        },
        currency: isPurchase ? "$purchases.currency" : "$currency",
        gross: isPurchase ? {
          $ifNull: [
            { $divide: ["$purchases.pricing.grossCents", 100] },
            { $multiply: ["$purchases.quantity", "$purchases.unitCost"] }
          ]
        } : "$total",
        tax: isPurchase ? { $divide: ["$purchases.pricing.taxCents", 100] } : "$tax"
      }
    }
  );
  const docs = await orders().aggregate(pipeline).toArray();
  return { items: docs.slice(0, pageSize), next: docs.length > pageSize };
}

export async function journalPage(from: string, to: string, page: number) {
  // A stable payment key identifies the posting even if a reversal is recorded during pagination.
  const events = {
    $reduce: {
      input: "$payments",
      initialValue: [{ date: "$issuedOn", key: "issue", reverse: false }],
      in: {
        $concatArrays: [
          "$$value",
          [{ date: "$$this.date", key: "$$this.key", reverse: false }],
          {
            $cond: [
              { $ifNull: ["$$this.reversal", false] },
              [{ date: "$$this.reversal.date", key: "$$this.key", reverse: true }],
              []
            ]
          }
        ]
      }
    }
  };
  const picks = await records()
    .aggregate<{ _id: string; event: { key: string; reverse: boolean } }>(
      [
        { $match: { issuedOn: { $lte: to } } },
        { $project: { event: events } },
        { $unwind: "$event" },
        { $match: { "event.date": { $gte: from, $lte: to } } },
        { $sort: { "event.date": -1, _id: 1, "event.key": 1, "event.reverse": 1 } },
        { $skip: (page - 1) * pageSize },
        { $limit: pageSize + 1 }
      ],
      { allowDiskUse: true }
    )
    .toArray();
  const keys = picks.slice(0, pageSize);
  const documents = await records()
    .find({ _id: { $in: keys.map((p) => p._id) } })
    .toArray();
  const byId = new Map(documents.map((doc) => [doc._id, doc]));
  return {
    items: keys.map((p) => {
      const doc = byId.get(p._id)!;
      const selected = doc.payments.filter((payment) => payment.key === p.event.key);
      const events = postings({ ...doc, payments: selected });
      const entry = p.event.key === "issue" ? events[0] : events[p.event.reverse ? 2 : 1];
      return { ...entry, id: doc._id, reference: doc.reference, currency: doc.currency, party: doc.party };
    }),
    next: picks.length > pageSize
  };
}
