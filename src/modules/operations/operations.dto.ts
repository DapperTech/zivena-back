import { z } from "zod";
import { ValidationAppError } from "../../shared/errors/AppError";
import { stages } from "./operations.types";

const required = (length: number) => z.string().trim().min(1).max(length);
const short = (length: number) => z.string().trim().max(length).default("");
const version = z.int().nonnegative();
const quantity = z.int().min(1).max(100000000);
const id = z.string().regex(/^[a-f\d]{24}$/i);
const day = z.iso.date();

export const paging = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  search: short(100),
  status: z.enum(stages).optional(),
  openIncidents: z.enum(["true", "false"]).optional()
});
export const convertBody = z.object({ revision: z.int().positive(), dueOn: day.nullable().optional() }).strict();
export const followupBody = z
  .object({ version, detail: required(1000), followUpOn: day.nullable(), dueOn: day.nullable() })
  .strict();
export const purchaseBody = z
  .object({
    version,
    lineIndex: z.int().nonnegative(),
    supplierId: id,
    quantity,
    unitCost: z.number().min(0).max(10000000).multipleOf(0.01),
    pricing: z.strictObject({
      basis: z.enum(["net", "gross"]),
      taxRate: z.number().min(0).max(100).multipleOf(0.01)
    }).optional(),
    currency: z.string().regex(/^[A-Z]{3}$/),
    expectedOn: day
  })
  .strict();
export const receiveBody = z.object({ version, quantity, reference: required(200) }).strict();
export const stageBody = z.discriminatedUnion("status", [
  z.object({ version, status: z.literal("production") }).strict(),
  z
    .object({
      version,
      status: z.literal("ready"),
      quality: z
        .object({
          result: z.enum(["pass", "fail"]),
          note: short(1000),
          items: z
            .array(
              z
                .object({
                  lineIndex: z.int().nonnegative(),
                  inspected: quantity,
                  print: z.enum(["ok", "issue", "na"]),
                  color: z.enum(["ok", "issue"])
                })
                .strict()
            )
            .min(1)
            .max(500)
        })
        .strict()
    })
    .strict(),
  z
    .object({
      version,
      status: z.literal("shipped"),
      carrier: required(120),
      tracking: required(150),
      destination: required(450)
    })
    .strict(),
  z.object({ version, status: z.literal("delivered"), recipient: required(120) }).strict()
]);
export const assignmentBody = z.object({ version, uid: required(180) }).strict();
export const incidentBody = z
  .object({
    version,
    kind: z.enum(["shortage", "damage", "decoration"]),
    lineIndex: z.int().nonnegative(),
    quantity,
    note: required(1000)
  })
  .strict();
export const resolveIncidentBody = z.object({ version, note: required(1000) }).strict();
const supplierFields = {
  name: required(180),
  contact: short(150),
  email: z.union([z.email().max(160), z.literal("")]).default(""),
  phone: short(50),
  specialty: short(200),
  terms: short(300)
};
export const supplierBody = z.object({ ...supplierFields, requestId: id }).strict();
export const supplierUpdate = z.object({ ...supplierFields, version, active: z.boolean() }).strict();
export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new ValidationAppError("Revisa los datos del formulario.", result.error.flatten());
  return result.data;
}
