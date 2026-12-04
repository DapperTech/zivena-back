import { Router } from "express";
import { authGuard } from "../../middlewares/authGuard";
import { requireRole } from "../../middlewares/requireRole";
import { validate } from "../../middlewares/validate";
import {
  createLeadQuotationSchema,
  createLeadSchema,
  createWebsiteLeadSchema,
  leadByIdSchema,
  listLeadsSchema,
  updateLeadSchema
} from "./lead.dto";
import { LeadController } from "./lead.controller";
import { LeadRepository } from "./lead.repository";
import { LeadService } from "./lead.service";
import { QuotationRepository } from "../quotations/quotation.repository";
import { QuotationService } from "../quotations/quotation.service";
import { websiteLeadLimiter } from "./websiteLeadLimiter";

const repository = new LeadRepository();
const quotationService = new QuotationService(new QuotationRepository());
const service = new LeadService(repository, quotationService);
const controller = new LeadController(service);

export const leadRoutes = Router();

leadRoutes.post(
  "/website",
  authGuard,
  requireRole("admin", "sales"),
  websiteLeadLimiter,
  validate(createWebsiteLeadSchema),
  controller.createWebsite
);

leadRoutes.use(authGuard, requireRole("admin", "sales"));
leadRoutes.get("/", validate(listLeadsSchema), controller.list);
leadRoutes.get("/inbox", controller.inbox);
leadRoutes.get("/summary", controller.summary);
leadRoutes.get("/:id", validate(leadByIdSchema), controller.getById);
leadRoutes.post("/", validate(createLeadSchema), controller.create);
leadRoutes.post("/:id/quotation", validate(createLeadQuotationSchema), controller.createQuotation);
leadRoutes.post("/:id/claim", validate(leadByIdSchema), controller.claim);
leadRoutes.post("/:id/archive", requireRole("admin"), validate(leadByIdSchema), controller.archive);
leadRoutes.post("/:id/restore", requireRole("admin"), validate(leadByIdSchema), controller.restore);
leadRoutes.patch("/:id/changes", validate(updateLeadSchema), controller.update);
leadRoutes.patch("/:id", validate(updateLeadSchema), controller.update);
leadRoutes.delete("/:id", requireRole("admin"), validate(leadByIdSchema), controller.archive);
