import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import mongoose from "mongoose";

// This script owns its generated database and accounts. Only loopback services are accepted.
const dbName = "zivena_erp_smoke_" + randomUUID().replaceAll("-", "");
const mongoUri = process.env.ERP_SMOKE_MONGO_URI || "mongodb://127.0.0.1:47119/?replicaSet=rsZivena";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/(?:\?replicaSet=[\w-]+)?$/.test(mongoUri))
  throw new Error("ERP_SMOKE_MONGO_URI debe apuntar a un replica set local.");
const authHost = "127.0.0.1:9099";
Object.assign(process.env, {
  MONGO_URI: mongoUri,
  MONGO_DB_NAME: dbName,
  NODE_ENV: "test",
  AUTH_BYPASS: "false",
  FIREBASE_PROJECT_ID: "demo-zivena-erp",
  FIREBASE_AUTH_EMULATOR_HOST: authHost,
  FIREBASE_CHECK_REVOKED: "false",
  DNS_SERVERS: ""
});
const require = createRequire(import.meta.url);
const { createApp } = require("../dist/app/createApp.js");
const { today } = require("../dist/modules/finance/ledger.js");
const accounts = [];
let server, url;
const runId = randomUUID();
const day = today();
const ops = "/erp/operations";
const emulator = "http://" + authHost + "/identitytoolkit.googleapis.com/v1/accounts:";

async function user(role) {
  const email = role + "-" + runId + "@example.test";
  const response = await fetch(emulator + "signUp?key=demo-api-key", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: randomUUID(), returnSecureToken: true })
  });
  assert.equal(response.status, 200, "inicia el emulador de Firebase Auth de demo-zivena-erp");
  const { localId: uid, idToken: token } = await response.json();
  accounts.push(token);
  await mongoose.connection.db
    .collection("users")
    .insertOne({ uid, name: "QA " + role, email, role, isActive: true });
  return token;
}

async function api(path, token, method = "GET", body, options = {}) {
  const bytes = Buffer.isBuffer(body);
  const response = await fetch(url + path, {
    method,
    headers: {
      ...(token && { Authorization: "Bearer " + token }),
      ...(body !== undefined && { "Content-Type": bytes ? "application/octet-stream" : "application/json" }),
      ...options.headers
    },
    body: bytes ? body : body === undefined ? undefined : JSON.stringify(body)
  });
  const json = await response.json();
  if (options.status)
    assert.equal(response.status, options.status, method + " " + path + " " + JSON.stringify(json.error || ""));
  else assert.ok(response.ok, method + " " + path + " " + JSON.stringify(json.error));
  return json.data;
}

try {
  await mongoose.connect(mongoUri, { dbName });
  execFileSync(process.execPath, ["dist/scripts/createErpIndexes.js", "--apply"], { stdio: "inherit" });
  server = createApp().listen(0, "127.0.0.1");
  await once(server, "listening");
  url = "http://127.0.0.1:" + server.address().port + "/api/v1";
  const admin = await user("admin"),
    sales = await user("sales");
  await api("/finance/records", null, "GET", undefined, { status: 401 });
  await api("/finance/records", sales, "GET", undefined, { status: 403 });
  const client = await api("/clients", admin, "POST", { name: "Cliente de prueba", company: "Ejemplo QA" });
  const task = await api("/follow-ups/client/" + client.id, admin, "POST", {
    id: randomUUID(),
    title: "Confirmar entrega",
    dueDate: day
  });
  assert.ok(task);
  let quote = await api("/quotations", admin, "POST", {
    clientId: client.id,
    contact: { name: "Ejemplo QA" },
    products: [{ sku: "QA-TERMO", name: "Termo de prueba", quantity: 10, unitPrice: 100, technique: "Serigrafía" }]
  });
  quote = await api("/quotations/" + quote.id + "/generate", admin, "POST", { expectedVersion: quote.version });
  quote = await api("/quotations/" + quote.id, admin, "PATCH", {
    expectedVersion: quote.version,
    status: "approved"
  });
  const approved = quote.revision;
  await api("/quotations/" + quote.id + "/revisions", admin, "POST", { expectedVersion: quote.version });
  const confirm = () =>
    api(ops + "/quotes/" + quote.id + "/order", admin, "POST", { revision: approved, dueOn: day });
  const [first, retry] = await Promise.all([confirm(), confirm()]);
  assert.equal(first.id, retry.id);
  assert.equal(first.total, 1160);
  assert.equal(first.clientId, client.id);
  const orderPath = ops + "/orders/" + first.id;
  await api(orderPath, sales, "GET", undefined, { status: 404 });
  const vendor = await api(ops + "/suppliers", admin, "POST", {
    requestId: new mongoose.Types.ObjectId().toString(),
    name: "Proveedor QA"
  });
  let order = await api(orderPath + "/purchases", admin, "POST", {
    version: first.version,
    lineIndex: 0,
    supplierId: vendor.id,
    quantity: 10,
    unitCost: 58,
    currency: "MXN",
    expectedOn: day
  });
  const po = order.purchases[0].id;
  const receipt = (qty) =>
    api(orderPath + "/purchases/" + po + "/receipts", admin, "POST", {
      version: order.version,
      quantity: qty,
      reference: "Remisión QA"
    });
  order = await receipt(4);
  const doc = (reference) => ({ requestId: randomUUID(), issuedOn: day, dueOn: day, reference });
  const billing = { ...doc("OC-QA"), orderId: first.id, purchaseId: po, tax: 80 };
  await api("/finance/purchases", admin, "POST", billing, { status: 409 });
  order = await receipt(6);
  await api(
    orderPath + "/stage",
    admin,
    "POST",
    { version: order.version, status: "production" },
    { status: 409 }
  );

  const artPath = "/artwork/orders/" + order.id,
    publicPath = "/artwork/portal/" + order.id;
  await api(artPath, sales, "GET", undefined, { status: 404 });
  const newLink = () =>
    api(artPath + "/link", admin, "POST", {}, { headers: { "If-Match": String(art.version) } });
  let art = await api(artPath, admin);
  const old = await newLink();
  art = old.order;
  const link = await newLink();
  art = link.order;
  const publicHeaders = { "X-Art-Key": link.token };
  await api(publicPath, null, "GET", undefined, { headers: { "X-Art-Key": old.token }, status: 404 });
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l7sAAAAASUVORK5CYII=",
    "base64"
  );
  const uploadHeaders = () => ({ "If-Match": String(art.version), "X-Art-Name": "qa.png" });
  art = await api(publicPath + "/logos", null, "POST", png, { headers: { ...uploadHeaders(), ...publicHeaders } });
  art = await api(artPath + "/proofs?line=0&logo=" + art.logos[0].id, admin, "POST", png, {
    headers: uploadHeaders()
  });
  const proof = art.proofs[0];
  const image = await fetch(url + publicPath + "/files/" + proof.id, { headers: publicHeaders });
  assert.equal(image.status, 200);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  const decision = { status: "approved", name: "Cliente de pruebas", note: "Autorizo versión 1" };
  const approve = (headers) =>
    api(publicPath + "/proofs/" + proof.id + "/decision", null, "POST", decision, headers);
  await approve({ headers: { ...publicHeaders, "If-Match": "0" }, status: 409 });
  art = await approve({ headers: { ...publicHeaders, "If-Match": String(art.version) } });
  assert.equal(art.approvedVersion, art.version);
  const quality = {
    result: "pass",
    note: "Conteo y muestra conformes",
    items: [{ lineIndex: 0, inspected: 10, print: "ok", color: "ok" }]
  };
  for (const transition of [
    { status: "production" },
    { status: "ready", quality },
    { status: "shipped", carrier: "QA", tracking: "QA-001", destination: "Oficina QA" },
    { status: "delivered", recipient: "Compras QA" }
  ]) {
    order = await api(orderPath + "/stage", admin, "POST", { version: order.version, ...transition });
  }
  await api(publicPath, null, "GET", undefined, { headers: publicHeaders, status: 404 });
  assert.equal(order.status, "delivered");
  assert.equal(order.lines[0].stock, 0);
  order = await api(orderPath + "/incidents", admin, "POST", {
    version: order.version,
    kind: "damage",
    lineIndex: 0,
    quantity: 1,
    note: "Revisar empaque"
  });
  const incident = order.incidents[0];
  order = await api(orderPath + "/incidents/" + incident.id + "/resolve", admin, "POST", {
    version: order.version,
    note: "Empaque revisado con el cliente"
  });
  assert.equal(order.incidents[0].status, "resolved");
  await api("/erp/warehouse", sales, "GET", undefined, { status: 403 });

  const vendorBill = await api("/finance/purchases", admin, "POST", billing);
  await api("/finance/advances", admin, "POST", {
    orderId: first.id,
    issuedOn: day,
    reference: "Anticipo QA",
    gross: 200,
    requestId: randomUUID()
  });
  const beforeBilling = (await api("/finance/reports?from=" + day + "&to=" + day, admin))[0];
  assert.equal(beforeBilling.income.sales, 0);
  assert.equal(beforeBilling.cashFlow.closing, 20000);
  const invoice = await api("/finance/sales", admin, "POST", {
    ...doc("FAC-QA"),
    orderId: first.id,
    cost: 500,
    fiscalRef: randomUUID()
  });
  assert.equal(invoice.balance, 96000);
  const cash = (id, amount) =>
    api("/finance/records/" + encodeURIComponent(id) + "/payments", admin, "POST", {
      amount,
      date: day,
      reference: "Transferencia QA",
      requestId: randomUUID()
    });
  assert.equal((await cash(invoice.id, 300)).balance, 66000);
  assert.equal((await cash(vendorBill.id, 180)).balance, 40000);
  const [report] = await api("/finance/reports?from=" + day + "&to=" + day, admin);
  assert.equal(report.income.profit, 50000);
  assert.equal(report.cashFlow.closing, 32000);
  assert.equal(report.balanceSheet.difference, 0);
  assert.equal(report.balanceSheet.assets, report.balanceSheet.liabilities + report.balanceSheet.equity);
  console.log(
    "PASS: autenticación, autorización, cliente, seguimiento, revisión aprobada, pedido único, recepción parcial y total, taller privado, aprobación, envío, entrega, cartera y estados."
  );
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  for (const idToken of accounts)
    await fetch(emulator + "delete?key=demo-api-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken })
    });
  if (mongoose.connection.name === dbName) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}
