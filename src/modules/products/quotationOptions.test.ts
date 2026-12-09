import assert from "node:assert/strict";
import test from "node:test";
import type { ProductVariantOption } from "./product.types";
import { publicVariantId } from "./publicIdentity";
import { quotationOptions } from "./quotationOptions";

const product = { _id: "catalog-entry", name: "Chaleco", sku: "QA-1" };
const option = (attributeCode: string, attribute: string, value: string): ProductVariantOption =>
  ({ attributeId: attributeCode, attributeCode, attribute, optionId: value, value });

test("expone las combinaciones reales con los mismos identificadores que la web", () => {
  const result = quotationOptions({
    ...product,
    variants: [
      { magentoProductId: "v1", options: [option("color", "Color", "Negro"), option("u_talla", "Talla", "Chica")] },
      { magentoProductId: "v2", options: [option("color", "Color", "Negro"), option("capacidad", "Capacidad", "500 ml")] }
    ],
    specifications: [{ attributes: [{ name: "Técnicas", value: "Bordado / Serigrafía" }] }]
  });
  assert.deepEqual(result.variants, [
    { id: publicVariantId(product._id, "v1"), label: "Negro / Chica", color: "Negro", detail: "Chica", fields: ["Talla"] },
    { id: publicVariantId(product._id, "v2"), label: "Negro / 500 ml", color: "Negro", detail: "500 ml", fields: ["Capacidad"] }
  ]);
  assert.deepEqual(result.techniques, ["Bordado", "Serigrafía"]);
  assert.equal(result.fixedColor, undefined);
});

test("solo propone un color de ficha cuando es inequívoco", () => {
  const fixed = (value: string) => quotationOptions({ ...product, additionalAttributes: [{ name: "Color", value }] });
  assert.equal(fixed("Marfil").fixedColor, "Marfil");
  assert.equal(fixed("Gris oscuro/Negro").fixedColor, undefined);
  assert.equal(fixed("N/A").fixedColor, undefined);
  assert.deepEqual(fixed("Marfil").variants, []);
  assert.deepEqual(fixed("Marfil").techniques, []);
});
