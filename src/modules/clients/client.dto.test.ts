import assert from "node:assert/strict";
import { test } from "node:test";
import { updateQuotationSchema } from "../quotations/quotation.dto";
import { createClientSchema, updateClientSchema } from "./client.dto";

const id = "507f1f77bcf86cd799439011";

test("client contact edits don't overwrite fiscal data, addresses or active status", () => {
  const patch = updateClientSchema.parse({
    params: { id },
    query: {},
    body: { name: " Andrea Ruiz ", company: " Empresa de prueba ", email: null }
  });
  assert.deepEqual(patch.body, { name: "Andrea Ruiz", company: "Empresa de prueba", email: null });
  const create = createClientSchema.parse({ params: {}, query: {}, body: { name: "Andrea Ruiz" } });
  assert.deepEqual(create.body, {
    name: "Andrea Ruiz",
    addresses: [],
    fiscalData: {},
    metadata: {},
    isActive: true
  });
});

test("linking or unlinking a client does not reset quotation status or taxes", () => {
  const params = { id };
  assert.deepEqual(updateQuotationSchema.parse({ params, query: {}, body: { clientId: id, expectedVersion: 0 } }).body, { clientId: id, expectedVersion: 0 });
  assert.deepEqual(updateQuotationSchema.parse({ params, query: {}, body: { clientId: null, expectedVersion: 0 } }).body, { clientId: null, expectedVersion: 0 });
  assert.equal(updateQuotationSchema.safeParse({ params, query: {}, body: { clientId: id } }).success, false);
});
