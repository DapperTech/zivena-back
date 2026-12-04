import { z } from "zod";
import { today } from "./ledger";

const money = z
  .number()
  .nonnegative()
  .max(9999999999.99)
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 0.0002, "Se permiten dos decimales.");
const date = z.iso.date();
const effectiveDate = date.refine((v) => v <= today(), "La fecha contable debe ser de hoy o anterior.");
const objectId = z.string().regex(/^[\da-f]{24}$/);
const text = z.string().trim().min(1).max(180);
const key = z.uuid();
const currency = z.string().regex(/^[A-Z]{3}$/);
const docDates = {
  requestId: key,
  issuedOn: effectiveDate,
  dueOn: date,
  reference: text,
  fiscalRef: z.uuid().optional()
};
const ordered = (v: { issuedOn: string; dueOn: string }) => v.issuedOn <= v.dueOn;
export const advanceSchema = z.strictObject({
  requestId: key,
  orderId: objectId,
  issuedOn: effectiveDate,
  gross: money.positive(),
  reference: text
});
export type AdvanceInput = z.infer<typeof advanceSchema>;
export const saleSchema = z
  .strictObject({ ...docDates, orderId: objectId, cost: money })
  .refine(ordered, "El vencimiento precede a la emisión.");
export const purchaseSchema = z
  .strictObject({
    ...docDates,
    orderId: objectId,
    purchaseId: objectId,
    additionalIds: z.array(objectId).max(499).optional(),
    tax: money
  })
  .refine(ordered, "El vencimiento precede a la emisión.");
export const expenseSchema = z
  .strictObject({
    ...docDates,
    supplierId: objectId,
    gross: money.positive(),
    currency,
    tax: money,
    memo: text
  })
  .refine(ordered, "El vencimiento precede a la emisión.")
  .refine((v) => v.tax <= v.gross, "El impuesto supera al total.");
export const journalSchema = z.strictObject({
  requestId: key,
  kind: z.enum(["capital", "loan", "openingInventory", "cost"]),
  issuedOn: effectiveDate,
  currency,
  gross: money.positive(),
  reference: text,
  memo: text
});
export const paymentSchema = z.strictObject({
  requestId: key,
  date: effectiveDate,
  amount: money.positive(),
  reference: text
});
export const reversalSchema = z.strictObject({ date: effectiveDate, reason: text });
export const fiscalSchema = z.strictObject({ fiscalRef: z.uuid() });
export const listSchema = z.object({
  page: z.coerce.number().int().min(1).max(1000000).default(1),
  kind: z
    .enum(["advance", "sale", "purchase", "expense", "capital", "loan", "openingInventory", "cost"])
    .optional(),
  state: z.enum(["open", "overdue", "closed"]).optional(),
  search: z.string().trim().max(80).optional()
});
export const reportSchema = z
  .object({ from: date, to: date })
  .refine(
    (v) => v.from <= v.to && v.to <= today(),
    "El período debe terminar hoy o antes y respetar el orden de fechas."
  );
export const purchaseLinesSchema = z.object({ orderId: objectId, purchaseId: objectId });
export const sourceSchema = z.object({
  type: z.enum(["sale", "purchase", "expense"]),
  search: z.string().trim().max(80).default(""),
  page: z.coerce.number().int().positive().max(1000000).default(1)
});
export type SaleInput = z.infer<typeof saleSchema>;
export type PurchaseInput = z.infer<typeof purchaseSchema>;
export type ExpenseInput = z.infer<typeof expenseSchema>;
export type JournalInput = z.infer<typeof journalSchema>;
export type PaymentInput = z.infer<typeof paymentSchema>;
export type ReversalInput = z.infer<typeof reversalSchema>;
export type SourceQuery = z.infer<typeof sourceSchema>;
export type ListQuery = z.infer<typeof listSchema>;
