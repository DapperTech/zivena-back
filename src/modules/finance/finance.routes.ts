import { Router } from "express";
import { z } from "zod";
import { authGuard } from "../../middlewares/authGuard";
import { requireRole } from "../../middlewares/requireRole";
import { ValidationAppError } from "../../shared/errors/AppError";
import { sendSuccess } from "../../shared/http/response";
import {
  advanceSchema,
  expenseSchema,
  fiscalSchema,
  journalSchema,
  listSchema,
  paymentSchema,
  purchaseLinesSchema,
  purchaseSchema,
  reportSchema,
  reversalSchema,
  saleSchema,
  sourceSchema
} from "./finance.dto";
import * as store from "./finance.store";

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new ValidationAppError(
      result.error.issues.map((i) => i.path.join(".") + " " + i.message).join(" · ")
    );
  return result.data;
}
export const financeRoutes = Router();
export const financePermission = requireRole("admin");
financeRoutes.use(authGuard, financePermission, (_req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  next();
});
financeRoutes.get("/sources", async (req, res) =>
  sendSuccess(res, await store.sources(parse(sourceSchema, req.query)))
);
financeRoutes.get("/purchase-lines", async (req, res) => {
  const input = parse(purchaseLinesSchema, req.query);
  sendSuccess(res, await store.purchaseLines(input.orderId, input.purchaseId));
});
financeRoutes.get("/reports", async (req, res) => {
  const { from, to } = parse(reportSchema, req.query);
  sendSuccess(res, await store.reports(from, to));
});
financeRoutes.get("/journal", async (req, res) => {
  const { from, to } = parse(reportSchema, req.query);
  const page = parse(z.coerce.number().int().min(1).max(1000000).default(1), req.query.page);
  sendSuccess(res, await store.journalPage(from, to, page));
});
financeRoutes.get("/records", async (req, res) =>
  sendSuccess(res, await store.list(parse(listSchema, req.query)))
);
financeRoutes.get("/records/:id", async (req, res) => sendSuccess(res, await store.detail(req.params.id)));
financeRoutes.post("/advances", async (req, res) =>
  sendSuccess(res, await store.advance(parse(advanceSchema, req.body), req.user!.uid), 201)
);
financeRoutes.post("/sales", async (req, res) =>
  sendSuccess(res, await store.sale(parse(saleSchema, req.body), req.user!.uid), 201)
);
financeRoutes.post("/purchases", async (req, res) =>
  sendSuccess(res, await store.purchase(parse(purchaseSchema, req.body), req.user!.uid), 201)
);
financeRoutes.post("/expenses", async (req, res) =>
  sendSuccess(res, await store.expense(parse(expenseSchema, req.body), req.user!.uid), 201)
);
financeRoutes.post("/journal", async (req, res) =>
  sendSuccess(res, await store.journal(parse(journalSchema, req.body), req.user!.uid), 201)
);
financeRoutes.post("/records/:id/payments", async (req, res) =>
  sendSuccess(res, await store.pay(req.params.id, parse(paymentSchema, req.body), req.user!.uid))
);
financeRoutes.post("/records/:id/payments/:key/reverse", async (req, res) =>
  sendSuccess(
    res,
    await store.reverse(req.params.id, req.params.key, parse(reversalSchema, req.body), req.user!.uid)
  )
);
financeRoutes.put("/records/:id/fiscal-reference", async (req, res) =>
  sendSuccess(res, await store.fiscal(req.params.id, parse(fiscalSchema, req.body).fiscalRef))
);
