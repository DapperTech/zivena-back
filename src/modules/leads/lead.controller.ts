import { BaseController } from "../../shared/controllers/BaseController";
import { UnauthorizedAppError } from "../../shared/errors/AppError";
import { LeadService } from "./lead.service";

export class LeadController extends BaseController {
  constructor(private readonly service: LeadService) {
    super();
  }

  createWebsite = this.execute(async (req, res) => {
    this.ok(res, await this.service.createWebsite(req.body), 201);
  });

  submitWebsite = this.execute(async (req, res) => {
    this.ok(res, await this.service.submitWebsite(req.body), 201);
  });

  list = this.execute(async (req, res) => {
    if (!req.user) throw new UnauthorizedAppError();
    this.ok(res, await this.service.list(req.user, req.query.archived === "true", req.query.view === "board"));
  });

  inbox = this.execute(async (_req, res) => {
    this.ok(res, await this.service.inbox());
  });

  summary = this.execute(async (req, res) => {
    if (!req.user) throw new UnauthorizedAppError();
    this.ok(res, await this.service.summary(req.user));
  });

  claim = this.execute(async (req, res) => {
    if (!req.user) throw new UnauthorizedAppError();
    this.ok(res, await this.service.claim(String(req.params.id), req.user));
  });

  getById = this.execute(async (req, res) => {
    if (!req.user) throw new UnauthorizedAppError();
    this.ok(res, await this.service.getById(String(req.params.id), req.user));
  });

  create = this.execute(async (req, res) => {
    if (!req.user) throw new UnauthorizedAppError();
    this.ok(res, await this.service.create(req.body, req.user), 201);
  });

  createQuotation = this.execute(async (req, res) => {
    if (!req.user) throw new UnauthorizedAppError();
    this.ok(res, await this.service.createQuotation(String(req.params.id), req.user));
  });

  update = this.execute(async (req, res) => {
    if (!req.user) throw new UnauthorizedAppError();
    this.ok(res, await this.service.update(String(req.params.id), req.body, req.user));
  });

  archive = this.execute(async (req, res) => {
    if (!req.user) throw new UnauthorizedAppError();
    this.ok(res, await this.service.archive(String(req.params.id), req.user));
  });

  restore = this.execute(async (req, res) => {
    if (!req.user) throw new UnauthorizedAppError();
    this.ok(res, await this.service.archive(String(req.params.id), req.user, false));
  });
}
