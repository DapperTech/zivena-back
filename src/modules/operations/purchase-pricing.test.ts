import assert from "node:assert/strict";
import { test } from "node:test";
import { pricePurchase } from "./purchase-pricing";
import { purchaseBody } from "./operations.dto";

test("el precio del proveedor conserva el criterio de IVA y redondea una vez por partida", () => {
  assert.deepEqual(pricePurchase(30, 18.5, { basis: "net", taxRate: 16 }), {
    basis: "net", taxRate: 16, grossCents: 64380, netCents: 55500, taxCents: 8880
  });
  assert.deepEqual(pricePurchase(30, 18.5, { basis: "gross", taxRate: 16 }), {
    basis: "gross", taxRate: 16, grossCents: 55500, netCents: 47845, taxCents: 7655
  });
  assert.equal(pricePurchase(3, 0.04, { basis: "net", taxRate: 16 }).grossCents, 14);
  assert.equal(pricePurchase(7, 0.65, { basis: "gross", taxRate: 0 }).taxCents, 0);
  assert.throws(() => pricePurchase(100000000, 10000000, { basis: "net", taxRate: 16 }), /excede/);
});

test("el cuerpo de compras conserva clientes antiguos y valida el desglose nuevo", () => {
  const base = { version: 1, lineIndex: 0, supplierId: "a".repeat(24), quantity: 30, unitCost: 18.5,
    currency: "MXN", expectedOn: "2026-12-10" };
  assert.equal(purchaseBody.safeParse(base).success, true);
  assert.equal(purchaseBody.safeParse({ ...base, pricing: { basis: "net", taxRate: 16 } }).success, true);
  for (const pricing of [{ basis: "net" }, { basis: "net", taxRate: -1 }, { basis: "gross", taxRate: 0.123 }, { basis: "unknown", taxRate: 0 }]) {
    assert.equal(purchaseBody.safeParse({ ...base, pricing }).success, false);
  }
});
