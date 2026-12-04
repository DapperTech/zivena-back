import { Router } from "express";
import { z } from "zod";
import { authGuard } from "../../middlewares/authGuard";
import { requireRole } from "../../middlewares/requireRole";
import { validate } from "../../middlewares/validate";
import { UnauthorizedAppError } from "../../shared/errors/AppError";
import { sendSuccess } from "../../shared/http/response";
import { emptyBodySchema, emptyQuerySchema } from "../../shared/validation/commonSchemas";
import { changeBody, createBody, listQuery, ListQuery, sourceParams, taskParams } from "./followUp.schema";
import { changeFollowUp, createFollowUp, listFollowUps } from "./followUp.service";

export const followUpRoutes = Router();
followUpRoutes.use(authGuard, requireRole("admin", "sales"));

followUpRoutes.get("/", validate(z.object({ body: emptyBodySchema, params: emptyBodySchema, query: listQuery })), async (req, res) => {
  if (!req.user) throw new UnauthorizedAppError();
  res.setHeader("Cache-Control", "private, no-store");
  sendSuccess(res, await listFollowUps(req.query as unknown as ListQuery, req.user));
});
followUpRoutes.post("/:kind/:sourceId", validate(z.object({ body: createBody, params: sourceParams, query: emptyQuerySchema })), async (req, res) => {
  if (!req.user) throw new UnauthorizedAppError();
  sendSuccess(res, await createFollowUp(sourceParams.parse(req.params), req.body, req.user), 201);
});
followUpRoutes.patch("/:kind/:sourceId/:taskId", validate(z.object({ body: changeBody, params: taskParams, query: emptyQuerySchema })), async (req, res) => {
  if (!req.user) throw new UnauthorizedAppError();
  const params = taskParams.parse(req.params);
  sendSuccess(res, await changeFollowUp(params, params.taskId, req.body, req.user));
});
