import { disconnect } from "mongoose";
import { connectDatabase } from "../config/database";
import { env } from "../config/env";
import { ProductVisibilityModel } from "../modules/productVisibility/productVisibility.model";
import { ProductModel } from "../modules/products/product.model";

async function run(): Promise<void> {
  if (!env.mongoUri) throw new Error("MONGO_URI is required");
  await connectDatabase();

  const duplicateSkus = await ProductVisibilityModel.aggregate([
    { $group: { _id: "$sku", count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
    { $limit: 1 }
  ]);
  if (duplicateSkus.length) throw new Error("Duplicate visibility SKUs must be resolved before the unique index can be created");

  const apply = process.argv.includes("--apply");
  console.info(JSON.stringify({
    database: env.mongoDbName,
    mode: apply ? "apply" : "dry-run",
    indexes: ["productVisibility.sku_1", "products.name_1__id_1"]
  }));
  if (!apply) return;

  await ProductVisibilityModel.collection.createIndex({ sku: 1 }, { unique: true, name: "sku_1" });
  await ProductModel.collection.createIndex({ name: 1, _id: 1 }, { name: "name_1__id_1" });
}

run()
  .catch((error: unknown) => {
    const name = error instanceof Error ? error.name : "Unknown error";
    console.error("[catalog-indexes]", name === "Error" && error instanceof Error ? error.message : name);
    process.exitCode = 1;
  })
  .finally(async () => { await disconnect(); });
