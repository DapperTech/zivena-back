import { disconnect } from "mongoose";
import { connectDatabase } from "../config/database";
import { env } from "../config/env";
import { ProductModel, publicProductIndexes } from "../modules/products/product.model";
import { publicIdentity, publicSkuPattern } from "../modules/products/publicIdentity";
import { productSlug } from "../modules/products/productSlug";

async function run() {
  const apply = process.argv.includes("--apply");
  const target = process.argv.find(arg => arg.startsWith("--database="))?.slice("--database=".length);
  if (!env.mongoUri || (apply && target !== env.mongoDbName)) {
    throw new Error("Set MONGO_URI and confirm the configured database with --database=<name> for --apply");
  }
  await connectDatabase();
  const products = await ProductModel.find({}, {
    id: 1, sku: 1, name: 1, slug: 1, description: 1, categoryIds: 1, publicSku: 1, publicName: 1, publicSlug: 1
  }).lean();
  if (!products.length) throw new Error("The catalog is empty");

  const seenSku = new Set<string>();
  const seenSlug = new Set<string>();
  const updates = products.flatMap(product => {
    const identity = publicIdentity(product);
    const slug = product.slug || productSlug(product.name, product.sku);
    if (!publicSkuPattern.test(identity.publicSku) || !identity.publicName.trim() ||
        !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(identity.publicSlug) ||
        seenSku.has(identity.publicSku) || seenSlug.has(identity.publicSlug)) {
      throw new Error("Invalid or duplicate public identity for product " + product.id);
    }
    seenSku.add(identity.publicSku);
    seenSlug.add(identity.publicSlug);
    if (product.publicName && product.publicSku && product.publicSlug && product.slug) return [];
    return [{ updateOne: {
      filter: {
        _id: product._id, name: product.name, sku: product.sku,
        slug: product.slug ?? null, publicName: product.publicName ?? null,
        publicSku: product.publicSku ?? null, publicSlug: product.publicSlug ?? null
      },
      update: { $set: { ...identity, slug } },
      upsert: false
    } }];
  });
  console.info(JSON.stringify({ database: env.mongoDbName, products: products.length,
    pending: updates.length, mode: apply ? "apply" : "dry-run",
    sample: updates.slice(0, 8).map(({ updateOne }) => ({
      name: updateOne.update.$set.publicName, sku: updateOne.update.$set.publicSku
    })) }));
  if (!apply) return;

  for (let offset = 0; offset < updates.length; offset += 200) {
    const batch = updates.slice(offset, offset + 200);
    const result = await ProductModel.bulkWrite(batch);
    if (result.matchedCount !== batch.length) throw new Error("Catalog changed during migration. Run it again.");
  }
  for (const { key, options } of publicProductIndexes) await ProductModel.collection.createIndex(key, options);
  const missing = await ProductModel.countDocuments({ $or: [
    { publicName: { $in: ["", null] } }, { publicSlug: { $in: ["", null] } },
    { publicSku: { $not: publicSkuPattern } }
  ] });
  if (missing) throw new Error("Products without a complete public identity: " + missing);
  console.info(JSON.stringify({ updated: updates.length, verified: products.length }));
}

run().catch((error: unknown) => {
  console.error("[public-product-identity]", error instanceof Error && error.name === "Error" ? error.message : (error as Error)?.name);
  process.exitCode = 1;
}).finally(() => disconnect());
