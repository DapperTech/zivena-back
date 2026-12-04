import { z } from "zod";
import { booleanQuerySchema } from "../../shared/validation/commonSchemas";

const facetValues = (valuePattern: RegExp) => z.union([
  z.string().max(4200).transform(value => value.split(",")),
  z.array(z.string()).max(300),
])
  .transform(values => [...new Set(values)])
  .pipe(z.array(z.string().regex(valuePattern)).max(300)).optional();

export const catalogQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(96).default(24),
  search: z.string().trim().max(100).default(""),
  category: z.string().trim().min(1).max(140).optional(),
  subcategory: z.string().trim().min(1).max(140).optional(),
  featured: booleanQuerySchema.optional(),
  isHot: booleanQuerySchema.optional(),
  facets: booleanQuerySchema.optional(),
  colors: facetValues(/^[a-z]{1,20}$/),
  capacities: facetValues(/^\d{1,8}(?:\.\d{1,5})?-(?:ml|oz)$/),
  sort: z.enum(["relevance", "name-asc", "name-desc", "sku"]).default("relevance"),
  view: z.enum(["summary", "detail"]).default("summary")
});

export type CatalogQuery = z.infer<typeof catalogQuerySchema>;

export const catalogRequestSchema = z.object({
  query: catalogQuerySchema,
  params: z.object({}),
  body: z.object({})
});

export const catalogIdRequestSchema = z.object({
  query: z.object({}),
  params: z.object({ id: z.string().min(1).max(120) }),
  body: z.object({})
});

export const catalogSlugRequestSchema = z.object({
  query: z.object({}),
  params: z.object({ slug: z.string().min(1).max(360).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) }),
  body: z.object({})
});

export const subcategoriesRequestSchema = z.object({
  query: z.object({ category: z.string().trim().min(1).max(140).optional() }),
  params: z.object({}),
  body: z.object({})
});
