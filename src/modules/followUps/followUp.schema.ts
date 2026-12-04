import { Schema } from "mongoose";
import { z } from "zod";
import { objectIdSchema } from "../../shared/validation/commonSchemas";

const historySchema = new Schema({
  action: { type: String, required: true, enum: ["created", "rescheduled", "completed", "cancelled"] },
  date: { type: Date, required: true },
  actorUid: { type: String, required: true },
  actorName: { type: String, required: true },
  dueDate: { type: String, required: true },
  note: String
}, { _id: false });

export const followUpSchema = new Schema({
  id: { type: String, required: true },
  createFingerprint: { type: String, required: true },
  title: { type: String, required: true },
  dueDate: { type: String, required: true },
  assigneeUid: { type: String, required: true },
  assigneeName: { type: String, required: true },
  status: { type: String, enum: ["pending", "completed", "cancelled"], required: true },
  revision: { type: Number, required: true },
  history: { type: [historySchema], required: true }
}, { _id: false });

const kind = z.enum(["lead", "client"]);
const status = z.enum(["pending", "completed", "cancelled"]);
export const sourceParams = z.object({ kind, sourceId: objectIdSchema });
export const taskParams = sourceParams.extend({ taskId: z.uuid() });
export const listQuery = z.object({
  kind: kind.optional(), sourceId: objectIdSchema.optional(), status: status.default("pending"),
  page: z.coerce.number().int().min(1).max(100000).default(1)
}).refine(data => Boolean(data.sourceId) === Boolean(data.kind));
export const createBody = z.strictObject({
  id: z.uuid(), title: z.string().trim().min(2).max(200), dueDate: z.iso.date(),
  assigneeUid: z.string().trim().min(1).max(160).optional()
});
export const changeBody = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("rescheduled"), dueDate: z.iso.date(), note: z.string().trim().min(1).max(600), revision: z.int().positive() }),
  z.strictObject({ action: z.literal("completed"), note: z.string().trim().max(600).optional(), revision: z.int().positive() }),
  z.strictObject({ action: z.literal("cancelled"), note: z.string().trim().min(1).max(600), revision: z.int().positive() })
]);
export type Source = z.infer<typeof sourceParams>;
export type ListQuery = z.infer<typeof listQuery>;
export type CreateBody = z.infer<typeof createBody>;
export type ChangeBody = z.infer<typeof changeBody>;
