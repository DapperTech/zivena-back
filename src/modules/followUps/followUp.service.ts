import { createHash } from "node:crypto";
import { PipelineStage, Types } from "mongoose";
import { AuthUser } from "../../shared/auth/types";
import { ConflictAppError, ForbiddenAppError, NotFoundAppError } from "../../shared/errors/AppError";
import { ClientModel } from "../clients/client.model";
import { LeadModel } from "../leads/lead.model";
import { UserModel } from "../users/user.model";
import { ChangeBody, CreateBody, ListQuery, Source } from "./followUp.schema";

type Person = { uid: string; name: string };
type Task = { id: string; title: string; createFingerprint: string; dueDate: string; assigneeUid: string; assigneeName: string; status: string; revision: number };
type Parent = { assignedTo?: Person; followUps?: Task[]; isActive?: boolean; archivedAt?: Date };
const isAdmin = (user: AuthUser) => user.roles?.includes("admin") === true;
const actor = (user: AuthUser): Person => ({ uid: user.uid, name: user.name || user.email || "Ejecutivo de ventas" });
const modelFor = (kind: Source["kind"]) => kind === "lead" ? LeadModel : ClientModel;
const pageSize = 30;

export function parentScope(kind: Source["kind"], user: AuthUser) {
  return kind === "lead" && !isAdmin(user) ? { "assignedTo.uid": user.uid } : {};
}

export function taskScope(kind: Source["kind"], user: AuthUser) {
  return kind === "client" && !isAdmin(user) ? { assigneeUid: user.uid } : {};
}

function inboxPipeline(kind: Source["kind"], filters: ListQuery, user: AuthUser): Array<PipelineStage.Match | PipelineStage.Unwind | PipelineStage.Project> {
  const owner = taskScope(kind, user).assigneeUid;
  return [
    { $match: { ...(filters.sourceId && { _id: new Types.ObjectId(filters.sourceId) }),
      ...parentScope(kind, user), followUps: { $elemMatch: { status: filters.status, ...taskScope(kind, user) } } } },
    { $unwind: "$followUps" },
    { $match: { "followUps.status": filters.status, ...(owner && { "followUps.assigneeUid": owner }) } },
    { $project: {
      _id: 0, kind: { $literal: kind }, sourceId: { $toString: "$_id" }, sourceName: kind === "lead" ? "$title" : "$name",
      id: "$followUps.id", title: "$followUps.title", dueDate: "$followUps.dueDate", status: "$followUps.status",
      revision: "$followUps.revision", history: "$followUps.history",
      assigneeName: kind === "lead" && filters.status === "pending" ? { $ifNull: ["$assignedTo.name", "$followUps.assigneeName"] } : "$followUps.assigneeName"
    } }
  ];
}

export async function listFollowUps(filters: ListQuery, user: AuthUser) {
  const kind = filters.kind ?? "lead";
  const pipeline: PipelineStage[] = inboxPipeline(kind, filters, user);
  if (!filters.kind) {
    pipeline.push({ $unionWith: { coll: ClientModel.collection.name, pipeline: inboxPipeline("client", filters, user) } });
  }
  pipeline.push({ $sort: { dueDate: filters.status === "pending" ? 1 : -1, sourceId: 1, id: 1 } },
    { $skip: (filters.page - 1) * pageSize }, { $limit: pageSize + 1 });
  const results = await modelFor(kind).aggregate(pipeline);
  return { rows: results.slice(0, pageSize), hasMore: results.length > pageSize };
}

async function readParent(source: Source, user: AuthUser, id: string): Promise<Parent> {
  const record = await modelFor(source.kind).findOne({ _id: source.sourceId, ...parentScope(source.kind, user) })
    .select({ assignedTo: 1, isActive: 1, archivedAt: 1, followUps: { $elemMatch: { id, ...taskScope(source.kind, user) } } })
    .lean<Parent>();
  if (!record) throw new NotFoundAppError("La ficha ya no está disponible para tu cuenta.");
  return record;
}

export async function createFollowUp(source: Source, payload: CreateBody, user: AuthUser) {
  if (payload.assigneeUid && (source.kind === "lead" || !isAdmin(user))) {
    throw new ForbiddenAppError("La asignación de esta ficha determina al responsable.");
  }
  const parent = await readParent(source, user, payload.id);
  const fingerprint = createHash("sha256").update(JSON.stringify([user.uid, payload.title, payload.dueDate, payload.assigneeUid ?? null])).digest("hex");
  const replay = (record: Parent) => {
    if (record.followUps?.[0]?.createFingerprint !== fingerprint) {
      throw new ConflictAppError("La ficha cambió. Actualiza la bandeja antes de continuar.");
    }
    return { id: payload.id };
  };
  if (parent.followUps?.length) return replay(parent);
  if (parent.archivedAt || parent.isActive === false) throw new ConflictAppError("Restaura la ficha antes de programar otro seguimiento.");
  let owner = parent.assignedTo ?? actor(user);
  if (payload.assigneeUid) {
    const candidate = await UserModel.findOne({ uid: payload.assigneeUid, isActive: true }).select("uid name").lean<Person>();
    if (!candidate) throw new ConflictAppError("Selecciona un responsable activo.");
    owner = candidate;
  }
  const now = new Date();
  const task = {
    id: payload.id, title: payload.title, createFingerprint: fingerprint, dueDate: payload.dueDate, assigneeUid: owner.uid,
    assigneeName: owner.name, status: "pending", revision: 1, history: [{
      action: "created", date: now, dueDate: payload.dueDate, actorUid: user.uid, actorName: actor(user).name
    }]
  };
  const activeParent = source.kind === "lead" ? { archivedAt: null, "assignedTo.uid": parent.assignedTo?.uid ?? null } : { isActive: { $ne: false } };
  const result = await modelFor(source.kind).updateOne({
    _id: source.sourceId, ...parentScope(source.kind, user), ...activeParent, "followUps.id": { $ne: payload.id }
  }, { $push: { followUps: task }, ...(source.kind === "lead" && { $set: { lastActivityAt: now } }) });
  if (result.modifiedCount !== 1) return replay(await readParent(source, user, payload.id));
  return { id: payload.id };
}

export async function changeFollowUp(source: Source, id: string, payload: ChangeBody, user: AuthUser) {
  const parent = await readParent(source, user, id);
  const task = parent.followUps?.[0];
  if (!task) throw new NotFoundAppError("El seguimiento ya no está disponible.");
  if (task.status !== "pending" || task.revision !== payload.revision) throw new ConflictAppError("El seguimiento cambió. Consulta su estado actual.");
  const dueDate = payload.action === "rescheduled" ? payload.dueDate : task.dueDate;
  if (payload.action === "rescheduled" && dueDate === task.dueDate) throw new ConflictAppError("Elige un vencimiento distinto.");
  const now = new Date();
  const update = await modelFor(source.kind).updateOne({
    _id: source.sourceId, ...parentScope(source.kind, user),
    ...(source.kind === "lead" && { "assignedTo.uid": parent.assignedTo?.uid ?? null }),
    followUps: { $elemMatch: { id, revision: payload.revision, status: "pending", ...taskScope(source.kind, user) } }
  }, {
    $set: { "followUps.$.status": payload.action === "rescheduled" ? "pending" : payload.action, "followUps.$.dueDate": dueDate,
      ...(source.kind === "lead" && { lastActivityAt: now, "followUps.$.assigneeName": parent.assignedTo?.name ?? task.assigneeName, "followUps.$.assigneeUid": parent.assignedTo?.uid ?? task.assigneeUid }) },
    $inc: { "followUps.$.revision": 1 },
    $push: { "followUps.$.history": { action: payload.action, date: now, actorUid: user.uid, actorName: actor(user).name, dueDate, note: payload.note || undefined } }
  });
  if (update.modifiedCount !== 1) throw new ConflictAppError("Otro usuario modificó la ficha. Consulta su estado actual.");
  return { id };
}
