import { disconnect } from "mongoose";
import { connectDatabase } from "../config/database";
import { env } from "../config/env";
import { CommercialNotificationModel, drainLeadNotices } from "../modules/leads/commercial-notifications";
import { LeadModel } from "../modules/leads/lead.model";
import { LeadRepository } from "../modules/leads/lead.repository";
import { LeadService } from "../modules/leads/lead.service";
import { QuotationModel } from "../modules/quotations/quotation.model";
import { QuotationRepository } from "../modules/quotations/quotation.repository";
import { QuotationService } from "../modules/quotations/quotation.service";

async function run(): Promise<void> {
  await connectDatabase();
  const repository = new LeadRepository();
  let reconciled = 0;
  let reconcileFailures = 0;
  if (process.argv.includes("--reconcile")) {
    const leads = await repository.websiteRequestsToReconcile();
    const service = new LeadService(repository, new QuotationService(new QuotationRepository()));
    for (const lead of leads) {
      try {
        await service.reconcileWebsiteRequest(lead);
        reconciled++;
      } catch {
        reconcileFailures++;
        console.warn(JSON.stringify({ event: "website_request_reconciliation_failed", leadId: lead.id }));
      }
    }
  }
  if (process.argv.includes("--send")) await drainLeadNotices();

  const since = new Date(Date.now() - 30 * 24 * 60 * 60_000);
  const [pendingWebRequests, inbox, notices, firstContact, quotationActivity] = await Promise.all([
    repository.countWebsiteRequestsToReconcile(),
    repository.summary().then(({ inbox }) => inbox),
    CommercialNotificationModel.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    LeadModel.aggregate([
      { $match: { createdAt: { $gte: since }, firstContactAt: { $type: "date" }, source: { $in: ["websiteContact", "websiteQuote"] } } },
      { $group: { _id: null, count: { $sum: 1 }, avgMs: { $avg: { $subtract: ["$firstContactAt", "$createdAt"] } } } }
    ]),
    QuotationModel.aggregate([
      { $match: { events: { $elemMatch: { at: { $gte: since }, status: { $in: ["generated", "approved"] } } } } },
      { $unwind: "$events" },
      { $match: { "events.at": { $gte: since }, "events.status": { $in: ["generated", "approved"] } } },
      { $group: { _id: "$events.status", count: { $sum: 1 } } }
    ])
  ]);
  console.info(JSON.stringify({
    database: env.mongoDbName,
    brevoConfigured: Boolean(env.brevoApiKey),
    pendingWebRequests, reconciled, reconcileFailures, inbox,
    notices: Object.fromEntries(notices.map(({ _id, count }) => [_id, count])),
    last30Days: {
      contactedWebRequests: firstContact[0]?.count ?? 0,
      averageFirstContactHours: firstContact[0] ? firstContact[0].avgMs / 3_600_000 : null,
      quotationRevisionsByEvent: Object.fromEntries(quotationActivity.map(({ _id, count }) => [_id, count]))
    }
  }));
  if (reconcileFailures) process.exitCode = 1;
}

run()
  .catch((error: unknown) => {
    console.error("[commercial-operations]", error instanceof Error ? error.name : "Unknown error");
    process.exitCode = 1;
  })
  .finally(async () => { await disconnect(); });
