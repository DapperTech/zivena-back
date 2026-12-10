import { connectDatabase } from "../config/database";
import { env } from "../config/env";
import { LeadModel } from "../modules/leads/lead.model";
import { QuotationModel } from "../modules/quotations/quotation.model";
import { UserModel } from "../modules/users/user.model";
import { ClientModel } from "../modules/clients/client.model";
import { CommercialNotificationModel } from "../modules/leads/commercial-notifications";
import { disconnect } from "mongoose";

const duplicates = async (field: string, type: "string" | "objectId", collection: typeof QuotationModel.collection): Promise<number> => {
  const count = await collection.aggregate<{ count: number }>([
    { $match: { [field]: { $type: type } } },
    { $group: { _id: "$" + field, n: { $sum: 1 } } },
    { $match: { n: { $gt: 1 } } },
    { $count: "count" }
  ]).toArray();
  return count[0]?.count ?? 0;
};

async function run(): Promise<void> {
  await connectDatabase();
  const [duplicateUids, duplicateFolios, duplicateLeadLinks, missingLead] = await Promise.all([
    duplicates("uid", "string", UserModel.collection),
    duplicates("folio", "string", QuotationModel.collection),
    duplicates("leadId", "objectId", QuotationModel.collection),
    QuotationModel.aggregate<{ count: number }>([
      { $match: { leadId: { $type: "objectId" } } },
      { $lookup: { from: "leads", localField: "leadId", foreignField: "_id", as: "linked" } },
      { $match: { linked: { $size: 0 } } },
      { $count: "count" }
    ])
  ]);
  const apply = process.argv.includes("--apply");
  console.info(JSON.stringify({
    database: env.mongoDbName,
    mode: apply ? "apply" : "read-only",
    duplicateUids,
    duplicateFolios,
    duplicateLeadLinks,
    quotationsWithoutExistingLead: missingLead[0]?.count ?? 0
  }));
  if (!apply) return;
  if (duplicateUids || duplicateFolios || duplicateLeadLinks) {
    throw new Error("Resolve duplicate commercial records before creating unique indexes");
  }
  await Promise.all([
    UserModel.collection.createIndex({ uid: 1 }, { name: "uid_1", unique: true }),
    QuotationModel.collection.createIndex({ folio: 1 }, { name: "folio_1", unique: true, partialFilterExpression: { folio: { $type: "string" } } }),
    QuotationModel.collection.createIndex({ leadId: 1 }, { name: "leadId_1", unique: true, partialFilterExpression: { leadId: { $type: "objectId" } } }),
    QuotationModel.collection.createIndex({ clientId: 1, updatedAt: -1 }, { name: "clientId_1_updatedAt_-1" }),
    QuotationModel.collection.createIndex({ "assignedTo.uid": 1, updatedAt: -1 }, { name: "assignedTo.uid_1_updatedAt_-1" }),
    QuotationModel.collection.createIndex({ "publication.lastSelectionAt": 1 }, { name: "publication.lastSelectionAt_1", partialFilterExpression: { "publication.lastSelectionAt": { $type: "date" } } }),
    QuotationModel.collection.createIndex({ "publication.token": 1 }, { name: "publication.token_1", unique: true, partialFilterExpression: { "publication.token": { $type: "string" } } }),
    LeadModel.collection.createIndex({ archivedAt: 1, lastActivityAt: -1 }, { name: "archivedAt_1_lastActivityAt_-1" }),
    LeadModel.collection.createIndex({ "assignedTo.uid": 1, archivedAt: 1, lastActivityAt: -1 }, { name: "assignedTo.uid_1_archivedAt_1_lastActivityAt_-1" }),
    LeadModel.collection.createIndex({ archivedAt: 1, assignedTo: 1, source: 1, createdAt: 1 }, { name: "website_inbox" }),
    LeadModel.collection.createIndex({ websiteReceiptQueuedAt: 1, createdAt: 1 }, { name: "website_receipt_reconciliation",
      partialFilterExpression: { websiteSubmissionDigest: { $type: "string" } } }),
    ClientModel.collection.createIndex({ createdAt: -1 }, { name: "createdAt_-1" }),
    LeadModel.collection.createIndex({ "followUps.status": 1, "assignedTo.uid": 1 }, {
      name: "lead_follow_up_inbox", partialFilterExpression: { "followUps.status": { $exists: true } }
    }),
    ClientModel.collection.createIndex({ "followUps.status": 1, "followUps.assigneeUid": 1 }, {
      name: "client_follow_up_inbox", partialFilterExpression: { "followUps.status": { $exists: true } }
    }),
    CommercialNotificationModel.collection.createIndex({ status: 1, nextAttemptAt: 1 }, { name: "status_1_nextAttemptAt_1" })
  ]);
}

run()
  .catch((error: unknown) => {
    console.error("[commercial-indexes]", error instanceof Error ? error.name : "Unknown error");
    process.exitCode = 1;
  })
  .finally(async () => { await disconnect(); });
