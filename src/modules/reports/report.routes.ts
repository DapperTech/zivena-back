import { Router } from "express";
import { authGuard } from "../../middlewares/authGuard";
import { requireRole } from "../../middlewares/requireRole";
import { validate } from "../../middlewares/validate";
import { UnauthorizedAppError } from "../../shared/errors/AppError";
import { sendSuccess } from "../../shared/http/response";
import { SalesFilters, SalesQuery, salesExportSchema, salesReportSchema } from "./sales-report.dto";
import { salesExport, salesReport } from "./sales-report.repository";

export const reportRoutes = Router();

reportRoutes.use(authGuard, requireRole("admin", "sales"));

reportRoutes.get("/sales", validate(salesReportSchema), async (req, res) => {
  if (!req.user) throw new UnauthorizedAppError();
  res.setHeader("Cache-Control", "private, no-store");
  sendSuccess(res, await salesReport(req.query as unknown as SalesQuery, req.user));
});

reportRoutes.get("/sales/export", validate(salesExportSchema), async (req, res) => {
  if (!req.user) throw new UnauthorizedAppError();
  res.setHeader("Cache-Control", "private, no-store");
  sendSuccess(res, await salesExport(req.query as unknown as SalesFilters, req.user));
});
