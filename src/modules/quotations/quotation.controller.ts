import { BaseController } from "../../shared/controllers/BaseController";
import { UnauthorizedAppError } from "../../shared/errors/AppError";
import { QuotationPublicService } from "./quotation.public";
import { QuotationService } from "./quotation.service";

export class QuotationController extends BaseController {
  constructor(private readonly service: QuotationService, private readonly publicService?: QuotationPublicService) {
    super();
  }

  setPublicLink = this.execute(async (req, res) => {
    if (!req.user || !this.publicService) throw new UnauthorizedAppError();
    this.ok(res, await this.publicService.setLink(String(req.params.id), req.user, req.body));
  });

  notifyCustomer = this.execute(async (req, res) => {
    if (!req.user || !this.publicService) throw new UnauthorizedAppError();
    this.ok(res, await this.publicService.notifyCustomer(String(req.params.id), req.user, req.body));
  });

  publicView = this.execute(async (req, res) => {
    if (!this.publicService) throw new UnauthorizedAppError();
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Robots-Tag", "noindex");
    this.ok(res, await this.publicService.view(String(req.params.token)));
  });

  publicSelection = this.execute(async (req, res) => {
    if (!this.publicService) throw new UnauthorizedAppError();
    res.setHeader("Cache-Control", "no-store");
    this.ok(res, await this.publicService.submitSelection(String(req.params.token), req.body), 201);
  });

  list = this.execute(async (req, res) => {
    if (!req.user) throw new UnauthorizedAppError();
    const clientId = typeof req.query.clientId === "string" ? req.query.clientId : undefined;
    this.ok(res, req.query.view === "summary"
      ? await this.service.listSummaries(req.user, clientId)
      : await this.service.list(req.user, clientId));
  });

  pendingResponses = this.execute(async (req, res) => {
    if (!req.user) throw new UnauthorizedAppError();
    this.ok(res, await this.service.pendingResponses(req.user));
  });

  selectionSeen = this.execute(async (req, res) => {
    if (!req.user) throw new UnauthorizedAppError();
    this.ok(res, await this.service.markSelectionSeen(String(req.params.id), req.user));
  });

  getById = this.execute(async (req, res) => {
    if (!req.user) throw new UnauthorizedAppError();
    this.ok(res, await this.service.getById(String(req.params.id), req.user));
  });

  create = this.execute(async (req, res) => {
    if (!req.user) throw new UnauthorizedAppError();
    this.ok(res, await this.service.create(req.body, req.user), 201);
  });

  update = this.execute(async (req, res) => {
    if (!req.user) throw new UnauthorizedAppError();
    this.ok(res, await this.service.update(String(req.params.id), req.body, req.user));
  });

  generate = this.execute(async (req, res) => {
    if (!req.user) throw new UnauthorizedAppError();
    this.ok(res, await this.service.generate(String(req.params.id), req.user, req.body.expectedVersion, req.body.showPrices));
  });

  revise = this.execute(async (req, res) => {
    if (!req.user) throw new UnauthorizedAppError();
    this.ok(res, await this.service.revise(String(req.params.id), req.user, req.body.expectedVersion));
  });

  delete = this.execute(async (req, res) => {
    if (!req.user) throw new UnauthorizedAppError();
    await this.service.delete(String(req.params.id), req.user);
    this.ok(res, { deleted: true });
  });
}
