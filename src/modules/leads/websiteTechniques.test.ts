import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import mongoose, { Types } from "mongoose";
import { createApp } from "../../app/createApp";
import { personalizationTechniques } from "../products/personalizationTechniques";
import { lineArtworkIntent } from "../artwork/requirements";
import { QuotationRepository } from "../quotations/quotation.repository";
import { QuotationService } from "../quotations/quotation.service";

const source = { sku: "M 80120", name: "Porta Pasaporte Livigno", publicName: "Accesorio Boreal" };
const componentChoices = ["Láser en Placa Metálica", "Serigrafía en Cubierta"];

test("el detalle combina ambas fuentes y conserva el componente, las medidas y los nombres compuestos", () => {
  assert.deepEqual(personalizationTechniques({
    ...source, additionalAttributes: [
      { name: "Técnica de Impresión", value: componentChoices.join(" / ") },
      { name: "Área de Impresión", value: "3 x 5 cm / cubierta" }
    ],
    specifications: [{ attributes: [{ name: "TÉCNICAS", value:
      "LASER EN PLACA METALICA, VINIL DTF UV FULL COLOR AREA GRANDE 8X5; Grabado 1/2 | Estampado 8,5 cm\nN/A" }] }]
  }), [...componentChoices, "VINIL DTF UV FULL COLOR AREA GRANDE 8X5", "Grabado 1/2", "Estampado 8,5 cm"]);
  assert.deepEqual(personalizationTechniques({
    ...source, additionalAttributes: [{ name: "Técnica", value: "Sin impresión / No aplica; N/D; Por definir" }]
  }), []);
});

const uri = process.env.ZIVENA_WEB_LEAD_TEST_URI;
test("HTTP de catálogo y solicitud web conserva una técnica por partida en la oportunidad y el borrador", { skip: !uri }, async t => {
  assert.match(uri!, /^mongodb:\/\/(localhost|127\.0\.0\.1):\d+\//);
  const dbName = "zivena_website_technique_test_" + new Types.ObjectId().toHexString();
  await mongoose.connect(uri!, { dbName, autoIndex: false, autoCreate: false });
  const db = mongoose.connection.db!;
  t.after(async () => {
    if (db.databaseName === dbName) await db.dropDatabase();
    await mongoose.disconnect();
  });

  const publicSkus = ["ZV-123456789AB1", "ZV-123456789AB2", "ZV-123456789AB3", "ZV-123456789AB4"];
  const legacyList = componentChoices.join(" / ");
  const longList = Array.from({ length: 9 }, (_, i) => "Impresión textil en componente " + (i + 1)).join(" / ");
  await db.collection("products").insertMany(publicSkus.map((publicSku, i) => ({
    ...source, id: "fixture-" + i, sku: source.sku + "-" + i, publicSku, publicSlug: "accesorio-" + i,
    availability: { status: "available", text: "Disponible" }, images: [], categoryIds: [], subcategoryIds: [],
    additionalAttributes: i === 0 || i === 3 ? [
      { name: "Técnica de Impresión", value: i === 0 ? legacyList : longList },
      { name: "Técnica", value: i === 0 ? "Láser en Placa Metálica / Serigrafía en Cubierta" : "Serigrafía" }
    ] : [],
    specifications: [{ section: "Información de impresión", attributes: [{
      name: "Técnica", value: [legacyList, "TAMPOGRAFIA PEQUEÑA", "N/D", "Tampografía / Bordado"][i]
    }] }]
  })));
  const server = createApp().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    server.close(err => err ? reject(err) : resolve());
  }));
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/v2";
  const available = await fetch(base + "/products/" + publicSkus[0]);
  assert.equal(available.status, 200);
  assert.deepEqual((await available.json()).data.personalizationTechniques, componentChoices);
  const line = (index: number, config: { requiresArtwork?: boolean; technique?: string }) =>
    ({ sku: publicSkus[index], name: source.publicName, quantity: 15, ...config });
  const submit = (products: ReturnType<typeof line>[], message?: string) => fetch(base + "/leads", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
      type: "quotation", name: "Revisión QA", email: "technique@example.test", phone: "9980000000", products, message
    })
  });
  for (const bad of [
    line(0, { requiresArtwork: true }),
    line(0, { requiresArtwork: true, technique: componentChoices.join(" / ") }),
    line(3, { requiresArtwork: true, technique: longList.slice(0, 140) }),
    line(3, { technique: longList.slice(0, 137) }),
    line(3, { technique: "Tampografía / Bordado" }),
    line(0, { technique: "Serigrafía / Láser" }),
    line(0, { requiresArtwork: true, technique: "Bordado" }),
    line(2, { technique: "Láser" })
  ]) {
    const result = await submit([bad]);
    assert.equal(result.status, 400);
    assert.equal((await result.json()).error.code, "VALIDATION_ERROR");
  }
  assert.equal(await db.collection("leads").countDocuments(), 0);
  assert.equal(await db.collection("quotations").countDocuments(), 0);

  const response = await submit([
    line(0, { technique: "  laser   en placa METALICA  " }),
    line(0, { requiresArtwork: true, technique: componentChoices[1] }),
    line(0, { requiresArtwork: false, technique: componentChoices[0] }),
    line(1, { requiresArtwork: true }),
    line(2, { requiresArtwork: true }),
    line(0, {}),
    line(1, { technique: "Sin impresión" })
  ]);
  assert.equal(response.status, 201);
  const { data } = await response.json();
  const expected = [[true, componentChoices[0]], [true, componentChoices[1]], [false, null],
    [true, "TAMPOGRAFIA PEQUEÑA"], [true, null], [null, null], [false, null]];
  for (const [collection, id] of [["leads", data.id], ["quotations", data.quotationId]]) {
    const doc = await db.collection(collection).findOne({ _id: new Types.ObjectId(id) });
    assert.ok(doc);
    if (collection === "quotations") assert.equal(doc.status, "draft");
    assert.deepEqual(doc.products.map((p: { requiresArtwork?: boolean; technique?: string }) =>
      [p.requiresArtwork ?? null, p.technique ?? null]), expected);
  }

  const message = "Hay artículos con logo; Ventas revisará cada partida.";
  const old = await submit([line(0, { technique: legacyList }), line(3, { technique: longList.slice(0, 140) })], message);
  assert.equal(old.status, 201);
  const receipt = (await old.json()).data;
  for (const [collection, id] of [["leads", receipt.id], ["quotations", receipt.quotationId]]) {
    const doc = await db.collection(collection).findOne({ _id: new Types.ObjectId(id) });
    assert.ok(doc);
    assert.equal(doc.products.length, 2);
    for (const item of doc.products) {
      assert.equal(item.requiresArtwork, undefined);
      assert.equal(item.technique ?? null, null);
      assert.equal(lineArtworkIntent(item, message), undefined);
    }
  }
  const quoteService = new QuotationService(new QuotationRepository());
  const admin = { uid: "qa", roles: ["admin"] };
  const draft = await quoteService.getById(receipt.quotationId, admin);
  const priced = await quoteService.update(draft.id, { expectedVersion: draft.version,
    products: draft.products.map(({ sku, name, quantity }) => ({ sku, name, quantity, unitPrice: 10 }))
  }, admin);
  await assert.rejects(quoteService.generate(draft.id, admin, priced.version), /partidas 1, 2/);
});
