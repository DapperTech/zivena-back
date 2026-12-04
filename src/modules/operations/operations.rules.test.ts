import assert from "node:assert/strict";
import test from "node:test";
import type { QuotationEntity } from "../quotations/quotation.types";
import {
  approvedIssue,
  checkPurchase,
  checkReceipt,
  checkStage,
  lineQuantities
} from "./operations.rules";
import { artworkEditable, lineArtworkIntent, techniqueNeedsArtwork } from "../artwork/requirements";
import type { Proof } from "../artwork/artwork.types";
import { presentOrder } from "./operations.service";
import type { Order, Purchase } from "./operations.types";

const order = {
  _id: "abc",
  status: "confirmed",
  contact: { name: "Cliente" },
  products: [{ sku: "SKU", quantity: 5, technique: "Serigrafía", metadata: { unitCost: 10, variant: "Azul" } }],
  artwork: { version: 2, approvedVersion: 1, proofs: [] },
  events: [],
  purchases: [{ id: "po", quantity: 5, received: 3, lineIndex: 0, unitCost: 3 }]
} as unknown as Order;

test("la última aprobación conserva el documento histórico aunque la cotización esté en borrador", () => {
  const historical = { products: [{ name: "Termo azul" }] };
  const q = {
    status: "draft",
    revision: 3,
    events: [{ status: "approved", revision: 2 }],
    revisions: [{ number: 2, document: historical }],
    products: [{ name: "Termo rojo" }]
  } as unknown as QuotationEntity;
  assert.equal(approvedIssue(q).document, historical);
  assert.throws(() => approvedIssue({ ...q, revisions: [] }), /documento aprobado/);
  assert.throws(() => approvedIssue({ ...q, revisions: [], events: [] }), /revisión aprobada/);
  assert.equal(approvedIssue({ ...q, status: "approved", events: [], revisions: [] }).revision, 3);
});

test("cada partida se abastece por separado aunque dos variantes compartan SKU", () => {
  const repeated = { ...order, products: [...order.products, ...order.products] };
  assert.deepEqual(
    lineQuantities(repeated).map((row) => [row.purchased, row.stock, row.outstanding]),
    [
      [5, 3, 2],
      [0, 0, 5]
    ]
  );
  assert.throws(() => checkPurchase(repeated, 0, 1), /supera/);
  assert.doesNotThrow(() => checkPurchase(repeated, 1, 5));
  assert.throws(() => checkReceipt(order, order.purchases[0], 3), /supera/);
  assert.throws(() => checkReceipt(order, undefined, 1), /no existe/);
  assert.equal(lineQuantities({ ...order, status: "shipped" })[0].stock, 0);
});

test("una reserva de almacén cubre faltantes sin duplicar entradas de compra", () => {
  const reserved = {
    ...order,
    purchases: [],
    allocations: [{ lineIndex: 0, quantity: 4, stockId: "stock", at: new Date() }]
  };
  assert.deepEqual(lineQuantities(reserved)[0], {
    lineIndex: 0,
    purchased: 0,
    received: 0,
    allocated: 4,
    stock: 4,
    outstanding: 1
  });
  assert.throws(() => checkPurchase(reserved, 0, 2), /supera/);
  assert.doesNotThrow(() => checkPurchase(reserved, 0, 1));
});

test("producción requiere piezas completas y la versión aprobada de cada prueba", () => {
  assert.throws(() => checkStage(order, "production"), /mercancía/);
  const full = { ...order, purchases: [{ ...order.purchases[0], received: 5 } as Purchase] };
  assert.throws(() => checkStage(full, "production"), /mockup/);
  const approved = { id: "p", line: 0, revision: 1, decision: { status: "approved", by: "client-link" } } as Proof;
  assert.throws(() => checkStage({ ...full, artwork: { ...full.artwork, approvedVersion: 2 } }, "production"), /aprobación/);
  assert.doesNotThrow(() => checkStage({ ...full, artwork: { ...full.artwork, proofs: [approved], approvedVersion: 2 } }, "production"));
  assert.throws(() => checkStage(full, "delivered"), /transición/);
  const blank = { ...full, products: full.products.map((p) => ({ ...p, technique: "Sin impresión" })) };
  assert.doesNotThrow(() => checkStage(blank, "production"));
  assert.throws(
    () => checkStage({ ...blank, artwork: { ...blank.artwork, proofs: [{ line: 0, revision: 1 } as Proof] } }, "production"),
    /mockup/
  );
  assert.equal(techniqueNeedsArtwork(" Grabado láser "), true);
  assert.equal(techniqueNeedsArtwork("SIN PERSONALIZACIÓN"), false);
});

test("la nota web histórica exige arte; los pedidos antiguos en producción se pueden regularizar", () => {
  const line = { ...order.products[0], technique: undefined };
  const oldOrder = { ...order, products: [line], notes: "Logotipo a una tinta", purchases: [{ ...order.purchases[0], received: 5 }] };
  assert.throws(() => checkStage(oldOrder, "production"), /aprobación/);
  assert.ok(artworkEditable({ ...oldOrder, status: "production" }));
  assert.throws(() => checkStage({ ...oldOrder, status: "production" }, "ready"), /aprobación/);
  assert.doesNotThrow(() => checkStage({ ...oldOrder, products: [{ ...line, requiresArtwork: false }] }, "production"));
  assert.equal(lineArtworkIntent(line, "Entregar sin logo ni bordado"), false);
  assert.equal(lineArtworkIntent(line, "Tazas sin logo, termos con grabado"), true);
  const logoOnly = { ...oldOrder, notes: "", artwork: { ...oldOrder.artwork, logos: [{} as never] } };
  assert.throws(() => checkStage(logoOnly, "production"), /aprobación/);
});
test("ventas recibe variantes comerciales sin historial de proveedores, costos ni claves del portal", () => {
  const data = presentOrder(
    { ...order, artwork: { ...order.artwork, portal: { digest: "secret", expires: new Date() } } },
    { uid: "sales", roles: ["sales"] }
  );
  assert.deepEqual(data.products[0].metadata, { variant: "Azul" });
  assert.deepEqual(data.purchases, []);
  assert.deepEqual(data.artwork, { version: 2, approvedVersion: null, pendingLines: [0] });
  assert.equal(presentOrder(order, { uid: "admin", roles: ["admin"] }).products[0].metadata.unitCost, 10);
});
