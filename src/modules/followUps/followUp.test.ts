import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import test from "node:test";
import mongoose from "mongoose";
import { AuthUser } from "../../shared/auth/types";
import { ClientModel } from "../clients/client.model";
import { LeadModel } from "../leads/lead.model";
import { UserModel } from "../users/user.model";
import { changeBody, createBody, listQuery, Source } from "./followUp.schema";
import { changeFollowUp, createFollowUp, listFollowUps, parentScope, taskScope } from "./followUp.service";

const admin: AuthUser = { uid: "admin", name: "Administración", roles: ["admin"] };
const sales: AuthUser = { uid: "one", name: "Ventas Uno", roles: ["sales"] };
const other: AuthUser = { uid: "two", name: "Ventas Dos", roles: ["sales"] };

test("los vencimientos son fechas civiles válidas y los filtros apuntan a una sola ficha", () => {
  const payload = { id: randomUUID(), title: "Llamar", dueDate: "2028-02-29" };
  assert.ok(createBody.safeParse(payload).success);
  assert.ok(!createBody.safeParse({ ...payload, dueDate: "2027-02-29" }).success);
  assert.ok(!listQuery.safeParse({ sourceId: "f".repeat(24) }).success);
  assert.ok(!changeBody.safeParse({ action: "cancelled", revision: 1, note: " " }).success);
});

test("la identidad comercial define el acceso al padre o a la tarea", () => {
  assert.deepEqual(parentScope("lead", sales), { "assignedTo.uid": "one" });
  assert.deepEqual(taskScope("client", sales), { assigneeUid: "one" });
  assert.deepEqual(parentScope("lead", admin), {});
  assert.deepEqual(taskScope("client", admin), {});
});

const uri = process.env.ZIVENA_FOLLOW_UP_TEST_MONGO_URI;
test("Mongo: acceso, agenda, reintentos, revisiones, reasignación y archivo", { skip: !uri }, async () => {
  // Each integration run owns a fresh database, even when the Mongo instance is shared.
  const testDb = "zivena_erp_followups_test_" + randomUUID().replaceAll("-", "");
  await mongoose.connect(uri!, { dbName: testDb });
  try {
    const lead = await LeadModel.create({ title: "Muestra", contactName: "Cliente", assignedTo: { uid: sales.uid, name: sales.name } });
    const client = await ClientModel.create({ name: "Cliente sintético" });
    await UserModel.create({ uid: other.uid, name: other.name, email: "two@example.invalid", isActive: true });
    const leadSource: Source = { kind: "lead", sourceId: String(lead._id) };
    const clientSource: Source = { kind: "client", sourceId: String(client._id) };
    const first = { id: randomUUID(), title: "Confirmar prueba de color", dueDate: "2026-12-05" };
    const later = { id: randomUUID(), title: "Validar correo", dueDate: "2026-12-10" };
    const list = (user: AuthUser, status: "pending" | "completed" | "cancelled" = "pending") => listFollowUps({ status, page: 1 }, user);

    await assert.rejects(createFollowUp(leadSource, first, other));
    await Promise.all([createFollowUp(leadSource, first, sales), createFollowUp(leadSource, first, sales)]);
    await assert.rejects(createFollowUp(leadSource, { ...first, title: "Contenido distinto" }, sales));
    await createFollowUp(clientSource, { ...later, assigneeUid: other.uid }, admin);
    await assert.rejects(createFollowUp(clientSource, { ...later, id: randomUUID(), assigneeUid: other.uid }, sales));
    assert.deepEqual((await list(admin)).rows.map(row => row.id), [first.id, later.id]);
    assert.deepEqual((await list(sales)).rows.map(row => row.id), [first.id]);
    assert.deepEqual((await list(other)).rows.map(row => row.id), [later.id]);
    assert.ok(!(await LeadModel.findById(lead._id).lean() as any).followUps);
    await assert.rejects(changeFollowUp(clientSource, later.id, { action: "completed", revision: 1 }, sales));
    await changeFollowUp(leadSource, first.id, { action: "rescheduled", dueDate: "2026-12-12", note: "El cliente cambió su evento.", revision: 1 }, sales);
    await assert.rejects(changeFollowUp(leadSource, first.id, { action: "completed", revision: 1 }, sales));
    await LeadModel.updateOne({ _id: lead._id }, { $set: { assignedTo: { uid: other.uid, name: other.name } } });
    assert.equal((await list(sales)).rows.length, 0);
    assert.equal((await list(other)).rows[1].assigneeName, other.name);
    await assert.rejects(changeFollowUp(leadSource, first.id, { action: "completed", revision: 2 }, sales));
    const updates = await Promise.allSettled([
      changeFollowUp(leadSource, first.id, { action: "completed", revision: 2, note: "Aceptada" }, other),
      changeFollowUp(leadSource, first.id, { action: "completed", revision: 2, note: "Aceptada" }, other)
    ]);
    assert.equal(updates.filter(row => row.status === "fulfilled").length, 1);
    const closed = (await list(other, "completed")).rows[0];
    assert.deepEqual(closed.history.map((row: { action: string }) => row.action), ["created", "rescheduled", "completed"]);
    assert.equal(closed.history[2].actorName, other.name);
    await ClientModel.updateOne({ _id: client._id }, { $set: { isActive: false } });
    await assert.rejects(createFollowUp(clientSource, { ...later, id: randomUUID() }, admin));
    await changeFollowUp(clientSource, later.id, { action: "cancelled", revision: 1, note: "El evento concluyó." }, other);
    assert.equal((await list(admin, "cancelled")).rows.length, 1);
  } finally {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
