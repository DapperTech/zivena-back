import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";
import express from "express";
import mongoose, { Types } from "mongoose";
import type { AddressInfo } from "node:net";
import { FirebaseAuthProvider } from "../../providers/auth/firebaseAuthProvider";
import { errorHandler } from "../../middlewares/errorHandler";
import { env } from "../../config/env";
import { operationsRoutes } from "./operations.routes";

const uri = process.env.ERP_OPERATIONS_TEST_URI;
test(
  "operación HTTP con Mongo: aprobación histórica, accesos, compras parciales, salida y entrega",
  { skip: !uri },
  async (t) => {
    assert.match(uri!, /^mongodb:\/\/(localhost|127\.0\.0\.1):\d+\//);
    assert.equal(env.authBypass, false);
    const database = "zivena_erp_operations_test_" + new Types.ObjectId().toHexString();
    await mongoose.connect(uri!, { dbName: database, autoCreate: false, autoIndex: false });
    const db = mongoose.connection.db!;
    t.after(async () => {
      await db.dropDatabase();
      await mongoose.disconnect();
    });
    t.mock.method(FirebaseAuthProvider.prototype, "verifyIdToken", async (uid: string) => ({ uid }));
    await db.collection("users").insertMany(
      ["admin", "owner", "other"].map((uid) => ({
        uid,
        name: uid,
        email: uid + "@example.test",
        isActive: true,
        role: uid === "admin" ? "admin" : "sales"
      }))
    );
    const qid = new Types.ObjectId();
    const cid = new Types.ObjectId().toHexString();
    const line = {
      sku: "ZZ-01",
      name: "Termo azul",
      quantity: 10,
      unitPrice: 6,
      totalPrice: 60,
      technique: "Sin impresión",
      metadata: { variant: "Azul", unitCost: 3 }
    };
    const doc = {
      folio: "TEST-Q",
      clientId: cid,
      contact: { name: "Cliente prueba" },
      products: [line],
      currency: "MXN",
      subtotal: 60,
      tax: 0,
      taxRate: 0,
      total: 60
    };
    const quotation = {
      ...doc,
      revision: 2,
      status: "draft",
      assignedTo: { uid: "owner", name: "owner" },
      products: [{ ...line, name: "Revisión nueva" }],
      revisions: [{ number: 1, document: doc }],
      events: [{ status: "approved", at: new Date(), revision: 1 }]
    };
    await db.collection("quotations").insertOne({ _id: qid, ...quotation });
    const app = express();
    app.use(express.json(), operationsRoutes, errorHandler);
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    t.after(
      () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    );
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const call = async (path: string, role = "admin", body?: object, status = 200) => {
      const response = await fetch(base + path, {
        method: body ? "POST" : "GET",
        headers: { "Content-Type": "application/json", ...(role && { Authorization: "Bearer " + role }) },
        ...(body && { body: JSON.stringify(body) })
      });
      const json = (await response.json()) as { data: any; error?: { message: string } };
      assert.equal(response.status, status, path + " " + JSON.stringify(json.error));
      return json.data;
    };
    await call("/orders", "", undefined, 401);
    assert.equal((await call("/quotes", "other")).total, 0);
    assert.equal((await call("/quotes", "owner")).total, 1);
    const quotePath = "/quotes/" + qid;
    await call(quotePath + "/order", "owner", { revision: 2 }, 409);
    const stable = await Promise.all([
      call(quotePath + "/order", "owner", { revision: 1 }),
      call(quotePath + "/order", "owner", { revision: 1 })
    ]);
    assert.equal(stable[0].id, stable[1].id);
    assert.equal(stable[0].products[0].name, "Termo azul");
    assert.equal(stable[0].products[0].metadata.unitCost, undefined);
    assert.equal(stable[0].clientId, cid);
    assert.equal((await call("/quotes", "owner")).total, 0);
    const path = "/orders/" + qid;
    await call(path, "other", undefined, 404);
    await call("/suppliers", "owner", undefined, 403);
    await call("/inventory", "other", undefined, 403);
    await call(path + "/stage", "owner", { version: 0, status: "production" }, 403);
    const supplierId = new Types.ObjectId().toHexString();
    await call("/suppliers", "admin", { requestId: supplierId, name: "Proveedor de prueba" });
    await call("/suppliers", "admin", { requestId: supplierId, name: "Proveedor de prueba" });
    assert.equal((await call("/suppliers")).total, 1);
    const purchase = {
      version: 0,
      lineIndex: 0,
      supplierId,
      quantity: 10,
      unitCost: 2.5,
      currency: "MXN",
      expectedOn: "2027-01-05"
    };
    await call(path + "/purchases", "admin", { ...purchase, quantity: 11 }, 409);
    let order = await call(path + "/purchases", "admin", purchase);
    const receiptPath = path + "/purchases/" + order.purchases[0].id + "/receipts";
    await call(path + "/stage", "admin", { version: 1, status: "production" }, 409);
    order = await call(receiptPath, "admin", { version: 1, quantity: 4, reference: "R1" });
    await call(receiptPath, "admin", { version: 1, quantity: 4, reference: "R1" }, 409);
    await call(receiptPath, "admin", { version: 2, quantity: 7, reference: "R2" }, 409);
    assert.equal((await call("/inventory")).items[0].stock, 4);
    order = await call(receiptPath, "admin", { version: 2, quantity: 6, reference: "R2" });
    order = await call(path + "/followups", "owner", {
      version: 3,
      detail: "Confirmar guía",
      dueOn: "2025-01-01",
      followUpOn: "2025-01-01"
    });
    assert.equal(order.purchases.length, 0);
    const summary = await call("/summary", "owner");
    assert.equal(summary.overdue, 1);
    assert.equal(summary.followups, 1);
    order = await call(path + "/stage", "admin", { version: 4, status: "production" });
    const quality = {
      result: "pass",
      note: "",
      items: [{ lineIndex: 0, inspected: 10, print: "na", color: "ok" }]
    };
    await call(path + "/stage", "admin", { version: 5, status: "ready" }, 400);
    await call(
      path + "/stage",
      "admin",
      { version: 5, status: "ready", quality: { ...quality, items: [{ ...quality.items[0], inspected: 9 }] } },
      409
    );
    order = await call(path + "/stage", "admin", {
      version: 5,
      status: "ready",
      quality: {
        ...quality,
        result: "fail",
        note: "Color incorrecto",
        items: [{ ...quality.items[0], color: "issue" }]
      }
    });
    assert.equal(order.status, "production");
    assert.equal(order.inspections[0].actor, "admin");
    order = await call(path + "/stage", "admin", { version: 6, status: "ready", quality });
    assert.equal(order.status, "ready");
    const complaint = { kind: "damage", lineIndex: 0, quantity: 1, note: "Una pieza golpeada" };
    await call(path + "/incidents", "owner", { version: 7, ...complaint }, 409);
    await call(path + "/stage", "admin", { version: 7, status: "shipped" }, 400);
    order = await call(path + "/stage", "admin", {
      version: 7,
      status: "shipped",
      carrier: "Recoge cliente",
      tracking: "Salida 1",
      destination: "Mostrador"
    });
    assert.equal(order.lines[0].stock, 0);
    assert.equal((await call("/inventory")).total, 0);
    order = await call(path + "/stage", "admin", {
      version: 8,
      status: "delivered",
      recipient: "Compras de prueba"
    });
    assert.equal(order.delivery.recipient, "Compras de prueba");
    assert.equal((await call("/summary")).open, 0);
    order = await call(path + "/incidents", "owner", { version: 9, ...complaint });
    assert.equal(order.status, "delivered");
    assert.equal(order.total, 60);
    assert.equal((await call("/orders?openIncidents=true", "owner")).total, 1);
    const closePath = path + "/incidents/" + order.incidents[0].id + "/resolve";
    await call(closePath, "owner", { version: 10, note: "Resuelto" }, 403);
    order = await call(closePath, "admin", { version: 10, note: "Reposición acordada" });
    assert.equal(order.incidents[0].resolution.actor, "admin");
    assert.equal(order.lines[0].stock, 0);
    assert.equal((await call("/orders?openIncidents=true", "owner")).total, 0);
    assert.equal((await call(path, "admin")).events.length, 12);
    await call(path + "/assignee", "owner", { version: 11, uid: "other" }, 403);
    await call(path + "/assignee", "admin", { version: 11, uid: "missing" }, 404);
    await call(path + "/assignee", "admin", { version: 11, uid: "other" });
    await call(path, "owner", undefined, 404);
    assert.equal((await call(path, "other")).ownerName, "other");

    const legacyId = new Types.ObjectId();
    await db.collection("quotations").insertOne({ _id: legacyId, ...quotation, folio: "TEST-LEGACY" });
    await db.collection("orders").insertOne({ quotationId: legacyId, status: "paid" });
    await call("/quotes/" + legacyId + "/order", "admin", { revision: 1 }, 409);
    assert.equal((await call("/quotes", "owner")).total, 0);

    const legacySupplierId = new Types.ObjectId();
    await db.collection("providers").insertMany([
      {
        _id: legacySupplierId,
        name: "Importado",
        isActive: false,
        contact: { name: "Contacto", email: "compra@example.test", phone: "0123" }
      },
      { _id: new Types.ObjectId(), name: "Proveedor de prueba" }
    ]);
    const adopt = (...args: string[]) =>
      promisify(execFile)(process.execPath, ["--import", "tsx", "src/scripts/adoptErpSuppliers.ts", ...args], {
        env: { ...process.env, MONGO_URI: uri!, MONGO_DB_NAME: database, AUTH_BYPASS: "false" }
      });
    const preview = await adopt();
    assert.match(preview.stdout, /"needsReview":1/);
    assert.equal((await call("/suppliers")).total, 1);
    await adopt("--apply");
    const supplierRows = (await call("/suppliers")).items;
    const adopted = supplierRows.find((item: { id: string }) => item.id === legacySupplierId.toString());
    assert.equal(adopted.active, false);
    assert.equal(adopted.contact, "Contacto");
    assert.equal(adopted.phone, "0123");
    await db
      .collection("erp_suppliers")
      .updateOne({ _id: legacySupplierId }, { $set: { contact: "Actualizado" } });
    await adopt("--apply", "--id=" + legacySupplierId);
    assert.equal(
      (await db.collection("erp_suppliers").findOne({ _id: legacySupplierId }))?.contact,
      "Actualizado"
    );
  }
);
