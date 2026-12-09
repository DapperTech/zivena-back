import test from "node:test";
import assert from "node:assert/strict";
import { QuotationService } from "./quotation.service";
import { QuotationRepository } from "./quotation.repository";
import type { QuotationEntity } from "./quotation.types";

const plain = { sku: "LISO", name: "Taza", quantity: 2, unitPrice: 20, totalPrice: 40, metadata: {} };
const user = { uid: "admin", roles: ["admin"] };
test("el borrador web admite intención pendiente; emitir exige aclarar partidas y notas contradictorias", async () => {
  let current: QuotationEntity = {
    id: "quote", folio: "ZIV-TEST", source: "website", contact: { name: "Cliente" },
    products: [plain], groups: [], showPrices: true, selections: [], version: 0, revision: 1, revisions: [], events: [], status: "draft",
    subtotal: 40, total: 40, currency: "MXN", tax: 0, taxRate: 0, metadata: {},
    createdAt: new Date(), updatedAt: new Date()
  };
  const repository = new QuotationRepository();
  repository.findById = async () => current;
  const service = new QuotationService(repository);
  repository.updateById = async (_old, changes) => {
    current = { ...current, ...changes, version: current.version + 1 } as QuotationEntity;
    return current;
  };
  await service.update("quote", { expectedVersion: 0, notes: "Entregar en recepción" }, user);
  assert.equal(current.status, "draft");
  await assert.rejects(service.generate("quote", user, 1), /partidas 1 antes de emitir/);
  await service.update("quote", { expectedVersion: 1, notes: "Con logotipo", products: [{ ...plain, requiresArtwork: false }] }, user);
  await assert.rejects(service.generate("quote", user, 2), /todas las partidas/);
  await service.update("quote", { expectedVersion: 2, products: [
    { ...plain, requiresArtwork: false }, { ...plain, sku: "LOGO", requiresArtwork: true }
  ] }, user);
  // A legacy pricing client can edit without serializing the new field.
  await service.update("quote", { expectedVersion: 3, products: [{ ...plain }, { ...plain, sku: "LOGO", unitPrice: 30 }] }, user);
  const issued = await service.generate("quote", user, 4);
  assert.deepEqual(issued.products.map(p => p.requiresArtwork), [false, true]);
  assert.equal(issued.status, "generated");
});
