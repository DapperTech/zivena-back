import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { authGuard } from "../../middlewares/authGuard";
import { requireRole } from "../../middlewares/requireRole";
import { validate } from "../../middlewares/validate";
import { QuotationController } from "./quotation.controller";
import {
  createQuotationSchema,
  emptyRequestSchema,
  generateQuotationSchema,
  listQuotationsSchema,
  notifyQuotationSchema,
  publicQuotationSchema,
  publicSelectionSchema,
  quotationPublicLinkSchema,
  quotationByIdSchema,
  supplierPricesSchema,
  updateQuotationSchema
} from "./quotation.dto";
import { SupplierPricingController } from "../supplierPricing/supplierPricing.controller";
import { SupplierPricingService } from "../supplierPricing/supplierPricing.service";
import { QuotationRepository } from "./quotation.repository";
import { QuotationPublicService } from "./quotation.public";
import { QuotationService } from "./quotation.service";

const repository = new QuotationRepository();
const service = new QuotationService(repository);
const controller = new QuotationController(service, new QuotationPublicService(repository, service));
const supplierPricing = new SupplierPricingController(new SupplierPricingService(service));

const limited = (limit: number, windowMs: number) => rateLimit({
  windowMs,
  limit,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({ success: false, error: { code: "RATE_LIMITED", message: "Too many requests. Please try again later." } });
  }
});

/** Customer-facing routes, reached with the secret token of the public link. */
export const publicQuotationRoutes = Router();
publicQuotationRoutes.get("/:token", limited(120, 15 * 60 * 1000), validate(publicQuotationSchema), controller.publicView);
publicQuotationRoutes.post("/:token/selection", limited(10, 15 * 60 * 1000), validate(publicSelectionSchema), controller.publicSelection);

export const quotationRoutes = Router();

quotationRoutes.use(authGuard, requireRole("admin", "sales"));

quotationRoutes.get("/", validate(listQuotationsSchema), controller.list);
quotationRoutes.get("/pending-responses", validate(emptyRequestSchema), controller.pendingResponses);
quotationRoutes.post("/:id/selection-seen", validate(quotationByIdSchema), controller.selectionSeen);
quotationRoutes.post("/", validate(createQuotationSchema), controller.create);
quotationRoutes.post(
  "/:id/generate",
  validate(generateQuotationSchema),
  controller.generate
);
// Reads supplier costs for the lines; it never writes the quotation. The panel applies them with PATCH.
quotationRoutes.post("/:id/supplier-prices", limited(30, 15 * 60 * 1000), validate(supplierPricesSchema), supplierPricing.lookup);
quotationRoutes.post("/:id/public-link", validate(quotationPublicLinkSchema), controller.setPublicLink);
quotationRoutes.post("/:id/notify", validate(notifyQuotationSchema), controller.notifyCustomer);
quotationRoutes.post("/:id/revisions", validate(generateQuotationSchema), controller.revise);
quotationRoutes.get("/:id", validate(quotationByIdSchema), controller.getById);
quotationRoutes.patch("/:id", validate(updateQuotationSchema), controller.update);
quotationRoutes.delete("/:id", validate(quotationByIdSchema), controller.delete);
