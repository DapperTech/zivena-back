import { BaseController } from "../../shared/controllers/BaseController";
import { UnauthorizedAppError } from "../../shared/errors/AppError";
import type { SupplierPricingService } from "./supplierPricing.service";

export class SupplierPricingController extends BaseController {
  constructor(private readonly service: SupplierPricingService) {
    super();
  }

  lookup = this.execute(async (req, res) => {
    if (!req.user) throw new UnauthorizedAppError();
    res.setHeader("Cache-Control", "no-store");
    this.ok(res, await this.service.lookup(String(req.params.id), req.body, req.user));
  });
}
