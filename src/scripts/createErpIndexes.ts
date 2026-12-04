import mongoose, { type mongo } from "mongoose";
import { connectDatabase } from "../config/database";

type Index = {
  collection: string;
  key: mongo.IndexSpecification;
  name: string;
  options?: mongo.CreateIndexesOptions;
};
const indexes: Index[] = [
  { collection: "erp_warehouse", key: { sku: 1, variant: 1, _id: 1 }, name: "erp_warehouse_directory" },
  { collection: "erp_warehouse_movements", key: { stockId: 1, at: -1, _id: 1 }, name: "erp_warehouse_history" },
  {
    collection: "erp_finance",
    key: { fiscalRef: 1 },
    name: "erp_fiscal_uuid",
    options: {
      unique: true,
      partialFilterExpression: { fiscalRef: { $type: "string" } }
    }
  },
  { collection: "erp_finance", key: { issuedOn: 1, kind: 1 }, name: "erp_finance_period" },
  {
    collection: "erp_finance",
    key: { purchaseIds: 1 },
    name: "erp_finance_purchase_lines",
    options: { sparse: true }
  },
  { collection: "erp_finance", key: { orderId: 1, kind: 1 }, name: "erp_finance_order" },
  { collection: "erp_finance", key: { partyId: 1, dueOn: 1 }, name: "erp_finance_party_due" },
  { collection: "erp_orders", key: { ownerUid: 1, updatedAt: -1 }, name: "erp_orders_owner" },
  { collection: "erp_orders", key: { status: 1, updatedAt: -1 }, name: "erp_orders_status" },
  { collection: "erp_suppliers", key: { name: 1, _id: 1 }, name: "erp_supplier_directory" }
];

async function run() {
  await connectDatabase();
  const db = mongoose.connection.db!;
  const [duplicates] = await db
    .collection("erp_finance")
    .aggregate([
      { $match: { fiscalRef: { $type: "string" } } },
      { $group: { _id: "$fiscalRef", count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $count: "total" }
    ])
    .toArray();
  const apply = process.argv.includes("--apply");
  console.info({
    database: db.databaseName,
    mode: apply ? "apply" : "read-only",
    duplicateFiscalReferences: duplicates?.total ?? 0,
    indexes: indexes.map((i) => i.name)
  });
  if (duplicates)
    throw new Error("Resuelve las referencias fiscales duplicadas antes de aplicar los índices ERP.");
  if (!apply) return;
  for (const { collection, key, name, options } of indexes) {
    await db.collection(collection).createIndex(key, { name, ...options });
  }
}

run()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
