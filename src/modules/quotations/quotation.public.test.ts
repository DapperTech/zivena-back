import test from "node:test";
import assert from "node:assert/strict";
import { QuotationService } from "./quotation.service";
import { QuotationRepository } from "./quotation.repository";
import { QuotationPublicService, toPublicQuotation } from "./quotation.public";
import { CommercialNotificationModel } from "../leads/commercial-notifications";
import type { QuotationEntity } from "./quotation.types";

const user = { uid: "admin", roles: ["admin"], email: "ventas@example.test", name: "Ana" };
const option = (sku: string, groupId: string, unitPrice = 0) => ({
  sku, name: "Opción " + sku, groupId, quantity: 100, unitPrice, requiresArtwork: false,
  metadata: { publicName: "Público " + sku, publicSku: "ZV-" + sku }
});

const setup = () => {
  let current: QuotationEntity = {
    id: "quote", folio: "ZIV-KIT", source: "manual", contact: { name: "Cliente", email: "cliente@example.test" },
    products: [], groups: [], showPrices: true, selections: [], version: 0, revision: 1, revisions: [], events: [],
    status: "draft", subtotal: 0, total: 0, currency: "MXN", tax: 0, taxRate: 16, metadata: {},
    assignedTo: { uid: "admin", name: "Ana", email: "ana@example.test" },
    createdAt: new Date(), updatedAt: new Date()
  };
  const repository = new QuotationRepository();
  repository.findById = async () => current;
  repository.findByPublicToken = async token => current.publication?.enabled && current.publication.token === token ? current : null;
  repository.recordPublicView = async () => {
    current = { ...current, publication: { ...current.publication!, viewCount: current.publication!.viewCount + 1 } };
  };
  repository.pushSelection = async (_id, selection) => {
    current = { ...current, selections: [...current.selections, selection] };
    return true;
  };
  repository.updateById = async (old, changes, history = {}) => {
    if (old.version !== current.version) return null;
    current = {
      ...current, ...changes, version: current.version + 1,
      revisions: history.revision ? [...current.revisions, history.revision] : current.revisions
    } as QuotationEntity;
    return current;
  };
  const service = new QuotationService(repository);
  return { service, publicService: new QuotationPublicService(repository, service), get: () => current };
};

test("un kit sin precios se publica, oculta costos y SKU de proveedor, y recibe la selección del cliente", async (t) => {
  const notices: unknown[] = [];
  t.mock.method(CommercialNotificationModel, "updateOne", async (filter: unknown, update: unknown) => {
    notices.push({ filter, update });
    return { upsertedCount: 1 };
  });
  const { service, publicService, get } = setup();

  await service.update("quote", {
    expectedVersion: 0,
    groups: [
      { id: "termos", title: "Termos", selection: "multiple" },
      { id: "plumas", title: "Plumas", selection: "single" }
    ],
    products: [
      { ...option("T1", "termos"), pricing: { unitCost: 50, source: "proveedor-x" } },
      option("T2", "termos"),
      option("P1", "plumas"),
      option("P2", "plumas")
    ]
  }, user);
  assert.equal(get().total, 0, "las opciones de kit no suman al total");
  assert.equal(new Set(get().products.map(line => line.lineId)).size, 4);

  await assert.rejects(service.generate("quote", user, 1), /needs a price/);
  const issued = await service.generate("quote", user, 1, false);
  assert.equal(issued.status, "generated");
  assert.equal(issued.showPrices, false);

  await assert.rejects(publicService.view("missing-token-aaaaaaaaaaaa"), /not found/);
  const linked = await publicService.setLink("quote", user, { expectedVersion: 2, enabled: true, regenerate: false });
  const token = linked.publication!.token;
  assert.match(token, /^[A-Za-z0-9_-]{32}$/);

  const view = await publicService.view(token);
  assert.equal(view.showPrices, false);
  assert.equal(view.totals, null);
  assert.equal(view.canSelect, true);
  assert.deepEqual(view.lines.map(line => [line.name, line.sku, line.unitPrice]), [
    ["Público T1", "ZV-T1", null], ["Público T2", "ZV-T2", null], ["Público P1", "ZV-P1", null], ["Público P2", "ZV-P2", null]
  ]);
  assert.ok(!JSON.stringify(view).includes("proveedor-x"));
  assert.equal(get().publication!.viewCount, 1);

  const [t1, t2, p1, p2] = view.lines.map(line => line.lineId);
  await assert.rejects(publicService.submitSelection(token, { revision: 1, items: [{ lineId: p1 }, { lineId: p2 }] }), /solo puedes elegir una/);
  await assert.rejects(publicService.submitSelection(token, { revision: 2, items: [{ lineId: t1 }] }), /versión más reciente/);
  const sent = await publicService.submitSelection(token, {
    revision: 1, items: [{ lineId: t1 }, { lineId: t2, quantity: 50 }, { lineId: p1 }], comment: "Color azul"
  });
  assert.equal(sent.selection?.items.length, 3);
  assert.equal(get().selections.length, 1);
  assert.equal(notices.length, 1);

  // A new revision keeps the customer on the last issued version until it is generated again.
  await service.revise("quote", user, 3);
  const updated = await service.update("quote", {
    expectedVersion: 4,
    products: get().products.map(line => ({ ...line, unitPrice: 25 }))
  }, user);
  assert.equal((await publicService.view(token)).revision, 1);
  await service.generate("quote", user, updated.version, true);
  const priced = await publicService.view(token);
  assert.equal(priced.revision, 2);
  assert.equal(priced.lines[0].unitPrice, 25);
  assert.equal(priced.selection, null);

  await publicService.notifyCustomer("quote", user, { expectedVersion: get().version });
  assert.equal(get().publication!.notifiedRevision, 2);
  assert.equal(notices.length, 2);
  assert.match(JSON.stringify(notices[1]), /Actualizamos tu cotizaci/);

  await publicService.setLink("quote", user, { expectedVersion: get().version, enabled: false, regenerate: false });
  await assert.rejects(publicService.view(token), /not found/);
});

test("una opción apuntando a un grupo inexistente no se guarda; las partidas normales sí suman", async () => {
  const { service, get } = setup();
  await assert.rejects(service.update("quote", { expectedVersion: 0, products: [option("X", "fantasma")] }, user), /grupo de kit/);
  await service.update("quote", {
    expectedVersion: 0,
    groups: [{ id: "termos", title: "Termos", selection: "multiple" }],
    products: [option("T1", "termos", 80), { ...option("BASE", "termos", 10), groupId: null }]
  }, user);
  assert.equal(get().subtotal, 1000);
  assert.equal(toPublicQuotation(get()), null, "un borrador nunca se publica");
});

test("la galería del producto sale por el proxy de imágenes, con la variante y la foto de la partida primero", async () => {
  const { lineGallery } = await import("./quotation.public");
  const { publicVariantId } = await import("../products/publicIdentity");
  const photo = (name: string) => ({ originalUrl: `https://www.promoopcion.com/media/${name}.jpg` });
  const product = {
    _id: "mongo-1", id: "p1", publicSku: "ZV-ABC",
    images: [photo("front"), photo("side"), photo("back")],
    variants: [{ magentoProductId: "m-red", images: [photo("red"), photo("front")] }]
  };
  const item = {
    sku: "T-1", name: "Termo", productId: "p1", quantity: 10, unitPrice: 0, totalPrice: 0,
    imageUrl: "https://www.promoopcion.com/media/side.jpg", metadata: { variantId: publicVariantId("mongo-1", "m-red") }
  };
  assert.deepEqual(lineGallery(item, product), [
    "/api/v2/images/ZV-ABC/1", "/api/v2/images/ZV-ABC/0-0", "/api/v2/images/ZV-ABC/0-1", "/api/v2/images/ZV-ABC/2"
  ]);
  assert.deepEqual(lineGallery({ ...item, imageUrl: "https://cdn.example.test/own.png", metadata: {} }, product).slice(0, 2),
    ["https://cdn.example.test/own.png", "/api/v2/images/ZV-ABC/0"]);
  for (const imageUrl of ["https://www.zivena.mx/api/v2/images/ZV-ABC/0-1", "/api/v2/images/ZV-ABC/0-1"]) {
    assert.deepEqual(lineGallery({ ...item, imageUrl }, product),
      ["/api/v2/images/ZV-ABC/0-1", "/api/v2/images/ZV-ABC/0-0", "/api/v2/images/ZV-ABC/1", "/api/v2/images/ZV-ABC/2"],
      "la foto de la partida ya servida por el proxy no se repite");
  }
  assert.deepEqual(lineGallery(item, undefined), [item.imageUrl]);
  assert.deepEqual(lineGallery(item, { ...product, publicSku: null }), [item.imageUrl]);
});
