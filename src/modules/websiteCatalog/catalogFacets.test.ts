import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express from "express";
import { catalogQuerySchema } from "./catalog.dto";
import { collectCatalogFacets } from "./catalogFacets";
import { WebsiteCatalogRepository } from "./catalog.repository";
import { createWebsiteCatalogRoutes } from "./catalog.routes";
import { ProductModel } from "../products/product.model";
import { ProductVisibilityModel } from "../productVisibility/productVisibility.model";
import { websiteProductSearchIndex } from "../products/productSearchIndex";

const option = (attributeCode: string, value: string) => ({ attributeCode, attribute: attributeCode, value });
const attributes = (color: string, capacity: string) => [
  { name: "COLOR", value: color }, { name: "Capacidad", value: capacity },
];
const complementary = {
  id: "different-variants",
  additionalAttributes: attributes("Negro / Azul", "350 ml / 500 ml"),
  specifications: [],
  variants: [
    { options: [option("color", "NEGRO"), option("capacidad", "350 ml")] },
    { options: [option("color", "Royal Blue"), option("capacidad", "500 ml")] },
  ],
};
const compatible = {
  id: "same-variant",
  additionalAttributes: [{ name: "Color de tinta", value: "Roja" }],
  specifications: [{ section: "Medidas", attributes: attributes("Negro", "0,5 L / 500 ml") }],
  variants: [
    { options: [option("color", "Black")] },
    { options: [option("color", "Negra")] },
  ],
};
const storage = { id: "storage", specifications: [], additionalAttributes: attributes("Negro", "500 mAh / 16 GB") };
const legacy = { id: "legacy", specifications: [], additionalAttributes: [] };

test("counts products once and only joins color and volume on a compatible variant", () => {
  const all = collectCatalogFacets([complementary, compatible, storage, legacy], {});
  assert.equal(all.ids.length, 4);
  assert.deepEqual(all.facets.capacities, [
    { value: "500-ml", label: "500 ml", count: 2 },
    { value: "350-ml", label: "350 ml", count: 1 },
  ]);
  const both = collectCatalogFacets([complementary, compatible, storage, legacy], { colors: ["negro"], capacities: ["500-ml"] });
  assert.deepEqual(both.ids, ["same-variant"]);
  assert.deepEqual(both.facets.colors, [
    { value: "azul", label: "Azul", count: 1 },
    { value: "negro", label: "Negro", count: 1 },
  ]);
  assert.deepEqual(collectCatalogFacets([complementary, compatible], { colors: ["negro", "azul"], capacities: ["500-ml"] }).ids,
    ["different-variants", "same-variant"]);
  assert.deepEqual(collectCatalogFacets([storage], { capacities: ["500-ml"] }).facets.capacities, [
    { value: "500-ml", label: "500 ml", count: 0 },
  ]);
});

test("normalizes liters and printed ounces without treating a volume range or storage size as an exact capacity", () => {
  const row = { id: "sizes", specifications: [], additionalAttributes: attributes("Blanco con negro", "1,250 ml / 1.25 L / 16 oz / 15-30 ml / 16 GB") };
  const { facets } = collectCatalogFacets([row], {});
  assert.deepEqual(facets.colors.map(item => item.value), ["blanco", "negro"]);
  assert.deepEqual(facets.capacities.map(item => item.value).sort(), ["1250-ml", "16-oz"]);
});

test("uses the same eligible products for search, facets, pagination and total", async (context) => {
  const query = catalogQuerySchema.parse({ search: "termo", category: "bebidas", subcategory: "termos", isHot: "true",
    colors: "negro,negro", capacities: "500-ml", limit: 1, page: 2 });
  assert.deepEqual(query.colors, ["negro"]);
  assert.equal(catalogQuerySchema.safeParse({ capacities: "16-gb" }).success, false);
  const other = { ...compatible, id: "second-compatible" };
  const ids = [complementary.id, compatible.id, "hidden", other.id];
  context.mock.method(ProductVisibilityModel, "distinct", async () => ["HIDDEN"]);
  context.mock.method(websiteProductSearchIndex, "search", async () => ids.map(id => ({ product: { id, subcategoryIds: ["termos"] } })));
  context.mock.method(ProductModel, "countDocuments", async () => assert.fail("The total must come from the filtered product IDs"));
  context.mock.method(ProductModel, "find", (filter: Record<string, unknown>, projection: Record<string, unknown>) => ({
    lean: async () => {
      if (projection["variants.options.value"]) {
        assert.deepEqual(filter.id, { $in: ids });
        assert.deepEqual(filter.sku, { $nin: ["HIDDEN"] });
        assert.equal(filter.categoryIds, "bebidas");
        assert.equal(filter.subcategoryIds, "termos");
        assert.equal(filter.isHot, true);
        return [complementary, compatible, other];
      }
      assert.deepEqual(filter.id, { $in: [other.id] });
      return [{ ...other, publicSku: "ZV-123456789ABC", publicName: "Termo verificado", publicSlug: "termo-verificado",
        name: "Termo", sku: "sku", availability: { text: "Disponible", status: "available" } }];
    },
  }));
  const result = await new WebsiteCatalogRepository().products(query);
  assert.equal(result.pagination.total, 2);
  assert.equal(result.items[0].name, "Termo verificado");
  assert.equal(result.facets?.capacities.find(item => item.value === "500-ml")?.count, 2);
});

test("accepts the selected facets through the public HTTP route and its validation middleware", async (context) => {
  const repository = new WebsiteCatalogRepository();
  context.mock.method(repository, "products", async (query: ReturnType<typeof catalogQuerySchema.parse>) => {
    assert.equal(query.facets, true);
    assert.deepEqual(query.colors, ["negro", "azul"]);
    assert.deepEqual(query.capacities, ["500-ml"]);
    return {
      items: [], facets: { colors: [], capacities: [] },
      pagination: { total: 0, totalPages: 0, page: 1, limit: 24, hasNextPage: false },
    };
  });
  const app = express().use("/api/v2", createWebsiteCatalogRoutes(repository));
  const server = app.listen(0, "127.0.0.1");
  context.after(() => server.close());
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const response = await fetch(origin + "/api/v2/products?facets=true&colors=negro,azul&capacities=500-ml");
  assert.equal(response.status, 200);
  const { data } = await response.json() as { data: { facets: unknown } };
  assert.deepEqual(data.facets, { colors: [], capacities: [] });
});
