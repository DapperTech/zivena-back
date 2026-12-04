import { z } from "zod";
import { emptyBodySchema } from "../../shared/validation/commonSchemas";

const filters = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
  owner: z.string().trim().min(1).max(128).optional(),
  source: z.enum(["manual", "website"]).optional()
});

const orderedDates = ({ from, to }: z.infer<typeof filters>) => from <= to;

export const salesReportSchema = z.object({
  body: emptyBodySchema,
  params: emptyBodySchema,
  query: filters.extend({
    page: z.coerce.number().int().min(1).max(1_000_000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20)
  }).refine(orderedDates, { path: ["to"], message: "End date must follow start date" })
});

export const salesExportSchema = salesReportSchema.extend({
  query: filters.refine(orderedDates, { path: ["to"], message: "End date must follow start date" })
});

export type SalesQuery = z.infer<typeof salesReportSchema>["query"];
export type SalesFilters = z.infer<typeof filters>;
