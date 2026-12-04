import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import test from "node:test";
import mongoose from "mongoose";
import { postMovement, stockKey, variantKey } from "./warehouse.routes";

test("la reserva distingue variantes del mismo SKU y prioriza el identificador estable", () => {
  assert.equal(stockKey(" zw-1 ", "Rojo"), stockKey("ZW-1", "rojo"));
  assert.notEqual(stockKey("ZW-1", "Rojo"), stockKey("ZW-1", "Azul"));
  assert.equal(variantKey({ metadata: { variantId: "X17", variant: "Azul" } }), "X17");
});
const uri = process.env.ERP_WAREHOUSE_TEST_URI;
test(
  "dos pedidos compiten por piezas libres sin sobreventa ni movimientos duplicados",
  { skip: !uri },
  async () => {
    assert.match(uri!, /^mongodb:\/\/(localhost|127\.0\.0\.1):\d+\//);
    const dbName = "zivena_erp_stock_test_" + randomUUID().replaceAll("-", "");
    await mongoose.connect(uri!, { dbName });
    try {
      const db = mongoose.connection.db!;
      const key = stockKey("SKU-QA", "verde"),
        actor = "qa-admin";
      const initial = {
        kind: "opening" as const,
        key: randomUUID(),
        quantity: 10,
        reference: "Conteo inicial",
        sku: "SKU-QA",
        name: "Bolsa",
        variant: "Verde"
      };
      const start = await postMovement(initial, actor);
      assert.equal(start.availableAfter, 10);
      assert.equal((await postMovement(initial, actor)).availableAfter, 10);
      await assert.rejects(postMovement({ ...initial, quantity: 11 }, actor));
      const ids = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
      const order = {
        _id: ids[0],
        folio: "QA",
        products: [{ sku: "SKU-QA", quantity: 10, metadata: { variant: "Verde" } }],
        purchases: [],
        status: "confirmed",
        events: [],
        version: 0
      };
      await db.collection("erp_orders").insertMany(ids.map((_id) => ({ ...order, _id })));
      const reserve = (i: number) => ({
        kind: "reserve" as const,
        key: randomUUID(),
        reference: "Surtir",
        quantity: 7,
        stockId: key,
        orderId: ids[i].toString(),
        lineIndex: 0
      });
      const requests = [reserve(0), reserve(1)];
      const results = await Promise.allSettled(requests.map((r) => postMovement(r, actor)));
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
      const winner = results.findIndex((r) => r.status === "fulfilled");
      assert.equal((await postMovement(requests[winner], actor)).availableAfter, 3);
      assert.equal(await db.collection("erp_warehouse_movements").countDocuments(), 2);
      assert.equal((await db.collection("erp_orders").findOne({ _id: ids[winner] }))?.allocations[0].quantity, 7);
      const other = 1 - winner;
      await db
        .collection("erp_orders")
        .updateOne({ _id: ids[other] }, { $set: { "products.0.metadata.variant": "Azul" } });
      await assert.rejects(postMovement({ ...requests[other], quantity: 3 }, actor));
      assert.equal(
        (await db.collection<{ _id: string; available: number }>("erp_warehouse").findOne({ _id: key }))
          ?.available,
        3
      );
      assert.equal(
        (
          await postMovement(
            { kind: "remove", key: randomUUID(), stockId: key, reference: "Merma QA", quantity: 1 },
            actor
          )
        ).availableAfter,
        2
      );
    } finally {
      await mongoose.connection.db!.dropDatabase();
      await mongoose.disconnect();
    }
  }
);
