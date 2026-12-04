import { disconnect, Types } from "mongoose";
import { connectDatabase } from "../config/database";
import { ProviderModel } from "../modules/providers/provider.model";
import { suppliers } from "../modules/operations/operations.store";

async function run() {
  const apply = process.argv.includes("--apply");
  const idArg = process.argv.find((arg) => arg.startsWith("--id="))?.slice(5);
  if (idArg !== undefined && !/^[a-f\d]{24}$/i.test(idArg))
    throw new Error("El identificador de proveedor es inválido.");
  await connectDatabase();
  const counts = {
    mode: apply ? "apply" : "dry-run",
    scanned: 0,
    existing: 0,
    candidates: 0,
    adopted: 0,
    needsReview: 0
  };
  const source = ProviderModel.find(idArg ? { _id: new Types.ObjectId(idArg) } : {})
    .select("name contact isActive")
    .lean()
    .cursor();
  for await (const legacy of source) {
    counts.scanned++;
    if (await suppliers().findOne({ _id: legacy._id }, { projection: { _id: 1 } })) {
      counts.existing++;
      continue;
    }
    const name = legacy.name?.trim();
    const sameName = { locale: "es", strength: 2 };
    if (
      !name ||
      (await ProviderModel.exists({ _id: { $ne: legacy._id }, name }).collation(sameName)) ||
      (await suppliers().findOne({ name }, { projection: { _id: 1 }, collation: sameName }))
    ) {
      counts.needsReview++;
      continue;
    }
    counts.candidates++;
    if (apply) {
      const result = await suppliers().updateOne(
        { _id: legacy._id },
        {
          $setOnInsert: {
            name,
            contact: legacy.contact?.name ?? "",
            email: legacy.contact?.email ?? "",
            phone: legacy.contact?.phone ?? "",
            specialty: "",
            terms: "",
            active: legacy.isActive !== false,
            version: 0,
            updatedAt: new Date()
          }
        },
        { upsert: true }
      );
      counts.adopted += result.upsertedCount;
    }
  }
  console.info(JSON.stringify(counts));
}

run()
  .catch((error) => {
    console.error("[erp-proveedores]", error instanceof Error ? error.name : "Error");
    process.exitCode = 1;
  })
  .finally(() => disconnect());
