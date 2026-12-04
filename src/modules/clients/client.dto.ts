import { z } from "zod";
import { emptyBodySchema, emptyQuerySchema, metadataSchema, objectIdSchema } from "../../shared/validation/commonSchemas";

const addressSchema = z.object({
  street: z.string().max(140).optional(),
  externalNumber: z.string().max(30).optional(),
  internalNumber: z.string().max(30).optional(),
  neighborhood: z.string().max(140).optional(),
  city: z.string().max(120).optional(),
  state: z.string().max(120).optional(),
  country: z.string().max(120).optional(),
  postalCode: z.string().max(12).optional(),
  references: z.string().max(260).optional()
});

const fiscalDataSchema = z.object({
  businessName: z.string().max(180).optional(),
  taxId: z.string().max(40).optional(),
  taxRegime: z.string().max(120).optional()
});

const clientIdParams = z.object({ id: objectIdSchema });

const clientPayloadSchema = z.object({
  name: z.string().trim().min(2).max(160),
  company: z.string().trim().max(180).nullable().optional(),
  email: z.string().trim().email().nullable().optional(),
  addresses: z.array(addressSchema),
  phone: z.string().trim().max(40).nullable().optional(),
  fiscalData: fiscalDataSchema,
  metadata: metadataSchema.removeDefault(),
  isActive: z.boolean()
});

export const createClientSchema = z.object({
  body: clientPayloadSchema.extend({
    addresses: clientPayloadSchema.shape.addresses.default([]),
    fiscalData: fiscalDataSchema.default({}),
    metadata: metadataSchema,
    isActive: z.boolean().default(true)
  }),
  params: emptyBodySchema,
  query: emptyQuerySchema
});

export const updateClientSchema = z.object({
  body: clientPayloadSchema.partial().extend({ expectedUpdatedAt: z.coerce.date().optional() }),
  params: clientIdParams,
  query: emptyQuerySchema
});

export const clientByIdSchema = z.object({
  body: emptyBodySchema,
  params: clientIdParams,
  query: emptyQuerySchema
});

export type CreateClientDto = z.infer<typeof createClientSchema>["body"];
export type UpdateClientDto = z.infer<typeof updateClientSchema>["body"];
