import { z } from "zod";
import { isLeadPosition } from "./lead-position";
import {
  emptyBodySchema,
  emptyQuerySchema,
  idParamsSchema,
  metadataSchema,
  objectIdSchema
} from "../../shared/validation/commonSchemas";

const leadProductSchema = z.object({
  productId: z.string().trim().max(120).optional(),
  sku: z.string().trim().min(1).max(120),
  name: z.string().trim().min(2).max(240),
  quantity: z.number().int().min(1),
  technique: z.string().trim().max(140).optional(),
  requiresArtwork: z.boolean().optional(),
  variantId: z.string().trim().min(1).max(120).optional(),
  variant: z.string().trim().min(1).max(120).optional(),
  imageUrl: z.string().url().optional()
});

const leadAssigneeSchema = z.object({
  userId: z.string().trim().max(120).optional(),
  uid: z.string().trim().min(2).max(160),
  name: z.string().trim().min(2).max(140),
  email: z.string().email().optional()
});

const leadFieldsSchema = z.object({
  title: z.string().trim().min(2).max(180),
  contactName: z.string().trim().min(2).max(140),
  company: z.string().trim().max(180).optional(),
  email: z.string().email().optional(),
  phone: z.string().trim().max(40).optional(),
  source: z.enum(["manual", "referral"]),
  stage: z.enum(["new", "contacted", "proposal", "won", "lost"]),
  priority: z.enum(["low", "medium", "high"]),
  estimatedValue: z.number().nonnegative(),
  currency: z.string().trim().length(3),
  deadline: z.coerce.date().optional(),
  message: z.string().trim().max(4000).optional(),
  notes: z.string().trim().max(8000).optional(),
  products: z.array(leadProductSchema),
  assignedTo: leadAssigneeSchema.optional(),
  metadata: metadataSchema.removeDefault()
});

const manualLeadPayloadSchema = leadFieldsSchema.extend({
  source: leadFieldsSchema.shape.source.default("manual"),
  stage: leadFieldsSchema.shape.stage.default("new"),
  priority: leadFieldsSchema.shape.priority.default("medium"),
  estimatedValue: leadFieldsSchema.shape.estimatedValue.default(0),
  currency: leadFieldsSchema.shape.currency.default("MXN"),
  products: leadFieldsSchema.shape.products.default([]),
  metadata: metadataSchema
});

const websiteLeadPayloadSchema = z.object({
  name: z.string().trim().min(2).max(140),
  company: z.string().trim().max(180).optional(),
  email: z.string().email(),
  phone: z.string().trim().min(7).max(40),
  deadline: z.coerce.date().optional(),
  message: z.string().trim().max(4000).optional(),
  products: z.array(leadProductSchema).min(1)
});

const leadUpdatePayloadSchema = leadFieldsSchema
  .omit({ source: true })
  .partial()
  .extend({
    lastActivityAt: z.coerce.date().optional(),
    boardPosition: z.string().max(512).optional(),
    expectedUpdatedAt: z.coerce.date().optional()
  });

export const listLeadsSchema = z.object({
  body: emptyBodySchema,
  params: emptyBodySchema,
  query: z.object({ archived: z.enum(["true", "false"]).optional(), view: z.literal("board").optional() })
});

export const createWebsiteLeadSchema = z.object({
  body: websiteLeadPayloadSchema,
  params: emptyBodySchema,
  query: emptyQuerySchema
});

export const createLeadSchema = z.object({
  body: manualLeadPayloadSchema,
  params: emptyBodySchema,
  query: emptyQuerySchema
});

export const updateLeadSchema = z.object({
  body: leadUpdatePayloadSchema,
  params: idParamsSchema,
  query: emptyQuerySchema
}).superRefine(({ body, params }, ctx) => {
  if (body.boardPosition !== undefined && (!body.stage || !body.expectedUpdatedAt || !isLeadPosition(body.boardPosition, params.id))) {
    ctx.addIssue({ code: "custom", path: ["body", "boardPosition"], message: "Invalid lead board position" });
  }
});

export const leadByIdSchema = z.object({
  body: emptyBodySchema,
  params: idParamsSchema,
  query: emptyQuerySchema
});

export const createLeadQuotationSchema = leadByIdSchema.extend({
  params: z.object({ id: objectIdSchema })
});

export type WebsiteLeadDto = z.infer<typeof createWebsiteLeadSchema>["body"];
export type CreateLeadDto = z.infer<typeof createLeadSchema>["body"];
export type UpdateLeadDto = z.infer<typeof updateLeadSchema>["body"];
