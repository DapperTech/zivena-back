import { z } from "zod";
import {
  emptyBodySchema,
  emptyQuerySchema,
  idParamsSchema,
  metadataSchema,
  objectIdSchema
} from "../../shared/validation/commonSchemas";

const optionalText = (max: number) => z.string().trim().max(max).optional();
const optionalDate = z.iso.date().transform((value) => new Date(value))
  .or(z.iso.datetime({ offset: true }).transform((value) => new Date(value))).nullable().optional();
const versionSchema = z.number().int().nonnegative();

const addressSchema = z.object({
  street: optionalText(140),
  externalNumber: optionalText(30),
  internalNumber: optionalText(30),
  neighborhood: optionalText(140),
  city: optionalText(120),
  state: optionalText(120),
  country: optionalText(120),
  postalCode: optionalText(12),
  references: optionalText(260)
});

const quotationContactSchema = z.object({
  name: z.string().trim().min(2).max(160),
  company: optionalText(180),
  email: z.string().trim().email().optional(),
  phone: optionalText(40)
});

const quotationAssigneeSchema = z.object({
  userId: optionalText(120),
  uid: z.string().trim().min(2).max(160),
  name: z.string().trim().min(2).max(140),
  email: z.string().trim().email().optional()
});

const lineIdSchema = z.string().trim().regex(/^[A-Za-z0-9_-]{1,40}$/);

const quotationGroupSchema = z.object({
  id: lineIdSchema,
  title: z.string().trim().min(1).max(120),
  description: optionalText(400).nullable(),
  selection: z.enum(["single", "multiple"]).default("multiple")
});

const quotationItemPricingSchema = z.object({
  unitCost: z.number().finite().nonnegative().max(100_000_000).nullable().optional(),
  source: optionalText(120).nullable(),
  reference: optionalText(500).nullable(),
  updatedAt: optionalDate,
  productUnitCost: z.number().finite().nonnegative().max(100_000_000).nullable().optional(),
  printingUnitCost: z.number().finite().nonnegative().max(100_000_000).nullable().optional(),
  minimumCharge: z.number().finite().nonnegative().max(100_000_000).nullable().optional(),
  quantity: z.number().int().min(1).max(10_000_000).nullable().optional(),
  technique: optionalText(200).nullable(),
  status: z.enum(["priced", "partial", "manual"]).nullable().optional(),
  message: optionalText(300).nullable()
});

const quotationItemSchema = z.object({
  lineId: lineIdSchema.optional(),
  groupId: lineIdSchema.nullable().optional(),
  pricing: quotationItemPricingSchema.optional(),
  productId: optionalText(120),
  sku: z.string().trim().min(1).max(120),
  name: z.string().trim().min(2).max(240),
  imageUrl: z.string().trim().url().optional(),
  technique: optionalText(140),
  catalogSelection: z.object({
    variant: z.string().trim().min(1).max(120).nullable().optional(),
    color: z.string().trim().min(1).max(160).nullable().optional(),
    technique: z.string().trim().min(1).max(140).nullable().optional()
  }).optional(),
  requiresArtwork: z.boolean().nullable().optional(),
  quantity: z.number().int().min(1).max(10_000_000),
  unitPrice: z.number().finite().nonnegative().max(100_000_000),
  metadata: metadataSchema.optional()
});

const editableQuotationSchema = z.object({
  clientId: objectIdSchema.nullable().optional(),
  contact: quotationContactSchema,
  products: z.array(quotationItemSchema).min(1).max(100),
  address: addressSchema.optional(),
  groups: z.array(quotationGroupSchema).max(20),
  showPrices: z.boolean(),
  status: z
    .enum(["draft", "generated", "sent", "approved", "rejected", "expired"]),
  taxRate: z.number().finite().min(0).max(100),
  currency: z.string().trim().length(3),
  expiresAt: optionalDate,
  notes: optionalText(8000).nullable(),
  terms: optionalText(4000).nullable(),
  assignedTo: quotationAssigneeSchema.optional(),
  metadata: metadataSchema.removeDefault()
});

export const createQuotationSchema = z.object({
  body: editableQuotationSchema.extend({
    status: z.literal("draft").default("draft"),
    taxRate: editableQuotationSchema.shape.taxRate.default(16),
    groups: editableQuotationSchema.shape.groups.default([]),
    showPrices: editableQuotationSchema.shape.showPrices.default(true),
    currency: editableQuotationSchema.shape.currency.default("MXN"),
    metadata: metadataSchema
  }),
  params: emptyBodySchema,
  query: emptyQuerySchema
});

export const updateQuotationSchema = z.object({
  body: editableQuotationSchema.partial().extend({ expectedVersion: versionSchema }),
  params: idParamsSchema,
  query: emptyQuerySchema
});

export const listQuotationsSchema = z.object({
  body: emptyBodySchema,
  params: emptyBodySchema,
  query: z.object({ clientId: objectIdSchema.optional(), view: z.literal("summary").optional() })
});

export const quotationByIdSchema = z.object({
  body: emptyBodySchema,
  params: idParamsSchema,
  query: emptyQuerySchema
});

export const generateQuotationSchema = z.object({
  body: z.object({ expectedVersion: versionSchema, showPrices: z.boolean().optional() }),
  params: idParamsSchema,
  query: emptyQuerySchema
});

export const quotationPublicLinkSchema = z.object({
  body: z.object({ expectedVersion: versionSchema, enabled: z.boolean().default(true), regenerate: z.boolean().default(false) }),
  params: idParamsSchema,
  query: emptyQuerySchema
});

export const notifyQuotationSchema = z.object({
  body: z.object({ expectedVersion: versionSchema, message: optionalText(600) }),
  params: idParamsSchema,
  query: emptyQuerySchema
});

const publicTokenParamsSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{20,64}$/) });

export const publicQuotationSchema = z.object({
  body: emptyBodySchema,
  params: publicTokenParamsSchema,
  query: emptyQuerySchema
});

export const publicSelectionSchema = z.object({
  body: z.object({
    revision: z.number().int().positive(),
    items: z.array(z.object({
      lineId: lineIdSchema,
      quantity: z.number().int().min(1).max(10_000_000).optional()
    })).min(1).max(100),
    comment: optionalText(2000),
    contactName: optionalText(160)
  }),
  params: publicTokenParamsSchema,
  query: emptyQuerySchema
});

export const supplierPricesSchema = z.object({
  body: z.object({
    lines: z.array(z.object({
      lineId: lineIdSchema,
      techniqueId: z.string().trim().regex(/^\d{1,10}$/).nullable().optional(),
      colors: z.number().int().min(1).max(12).optional(),
      positions: z.number().int().min(1).max(12).optional(),
      quantity: z.number().int().min(1).max(1_000_000).optional()
    })).max(100).optional(),
    markupPercent: z.number().finite().min(0).max(1000).optional()
  }),
  params: idParamsSchema,
  query: emptyQuerySchema
});

export type CreateQuotationDto = z.infer<typeof createQuotationSchema>["body"];
export type UpdateQuotationDto = z.infer<typeof updateQuotationSchema>["body"];
export type QuotationItemDto = z.infer<typeof quotationItemSchema>;
export type QuotationGroupDto = z.infer<typeof quotationGroupSchema>;
export type PublicSelectionDto = z.infer<typeof publicSelectionSchema>["body"];

export const emptyRequestSchema = z.object({
  body: emptyBodySchema,
  params: emptyBodySchema,
  query: emptyQuerySchema
});
