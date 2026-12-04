import { Types } from "mongoose";
import { CreateLeadDto, UpdateLeadDto, WebsiteLeadDto } from "./lead.dto";
import { LeadModel } from "./lead.model";
import { positionAtStart, resolveLeadPosition } from "./lead-position";
import { LeadEntity, LeadSource, LeadStage } from "./lead.types";
import type { QuotationEntity, QuotationStatus } from "../quotations/quotation.types";
import { WebsiteContactDto } from "./websiteLead.dto";
import { ConflictAppError } from "../../shared/errors/AppError";

type LeadRecord = Omit<LeadEntity, "id" | "boardPosition"> & { _id: { toString(): string }; boardPosition?: string };
type NewLead = Omit<CreateLeadDto, "source"> & { source: LeadSource };
export type WebsiteSubmission = {
  id: string;
  digest: string;
  consent?: WebsiteContactDto["consent"];
};
const unassignedWebsiteLead = {
  archivedAt: null,
  assignedTo: null,
  $or: [
    { source: "websiteContact" },
    { source: "websiteQuote", "metadata.quotationId": { $type: "string" as const } }
  ]
};
const recoverableWebsiteRequest = {
  websiteSubmissionDigest: { $type: "string" as const },
  websiteReceiptQueuedAt: null,
  archivedAt: null
};

const mapEntity = (document: LeadRecord): LeadEntity => ({
  id: document._id.toString(),
  title: document.title,
  contactName: document.contactName,
  company: document.company,
  email: document.email,
  phone: document.phone,
  source: document.source,
  stage: document.stage,
  boardPosition: resolveLeadPosition(document._id.toString(), document.boardPosition, document.lastActivityAt),
  priority: document.priority,
  estimatedValue: document.estimatedValue,
  currency: document.currency,
  deadline: document.deadline,
  message: document.message,
  notes: document.notes,
  products: document.products,
  assignedTo: document.assignedTo,
  archivedAt: document.archivedAt,
  metadata: document.metadata ?? {},
  lastActivityAt: document.lastActivityAt,
  createdAt: document.createdAt,
  updatedAt: document.updatedAt
});

export class LeadRepository {
  async findAll(assignedUid?: string, archived = false, board = false): Promise<LeadEntity[]> {
    const filter = {
      archivedAt: archived ? { $type: "date" } : null,
      ...(assignedUid && { "assignedTo.uid": assignedUid })
    };
    const query = LeadModel.find(filter).sort({ lastActivityAt: -1 });
    if (board) query.select("title contactName company email source stage boardPosition priority estimatedValue currency deadline message notes products.sku products.name products.quantity products.variant assignedTo.uid assignedTo.name archivedAt metadata.quotationFolio metadata.publicReference lastActivityAt createdAt updatedAt");
    const documents = await query.lean();
    return documents.map((document) => ({
      ...mapEntity(document as unknown as LeadRecord),
      ...(board && { boardSummary: true as const })
    }));
  }

  async findById(id: string): Promise<LeadEntity | null> {
    const document = await LeadModel.findById(id).lean();
    return document ? mapEntity(document as unknown as LeadRecord) : null;
  }

  countWebsiteRequestsToReconcile() {
    return LeadModel.countDocuments(recoverableWebsiteRequest);
  }

  async websiteRequestsToReconcile(limit = 100): Promise<LeadEntity[]> {
    const documents = await LeadModel.find(recoverableWebsiteRequest).sort({ createdAt: 1, _id: 1 }).limit(limit).lean();
    return documents.map((document) => mapEntity(document as unknown as LeadRecord));
  }

  async markWebsiteNoticesQueued(id: string): Promise<void> {
    await LeadModel.updateOne({ _id: id, websiteReceiptQueuedAt: null }, { $set: { websiteReceiptQueuedAt: new Date() } }, { timestamps: false });
  }

  async websiteInbox() {
    const documents = await LeadModel.find(unassignedWebsiteLead)
      .select("title source createdAt").sort({ createdAt: 1, _id: 1 }).limit(100).lean();
    return documents.map(({ _id, title, source, createdAt }) => ({ id: String(_id), title, source, createdAt }));
  }

  async summary(assignedUid?: string) {
    type Summary = {
      stages: { _id: LeadStage; count: number }[];
      recent: (Pick<LeadEntity, "title" | "contactName" | "company" | "stage" | "source" | "lastActivityAt"> & { _id: Types.ObjectId })[];
    };
    const filter = { archivedAt: null, ...(assignedUid && { "assignedTo.uid": assignedUid }) };
    const [[result], count, oldest] = await Promise.all([
      LeadModel.aggregate<Summary>([
        { $match: filter },
        { $project: { title: 1, contactName: 1, company: 1, stage: 1, source: 1, lastActivityAt: 1 } },
        { $facet: {
          stages: [{ $group: { _id: "$stage", count: { $sum: 1 } } }],
          recent: [{ $sort: { lastActivityAt: -1, _id: 1 } }, { $limit: 5 }]
        } }
      ]),
      LeadModel.countDocuments(unassignedWebsiteLead),
      LeadModel.findOne(unassignedWebsiteLead, { _id: 0, createdAt: 1 }).sort({ createdAt: 1 }).lean()
    ]);
    return {
      stages: Object.fromEntries((result?.stages ?? []).map(({ _id, count }) => [_id, count])),
      recent: (result?.recent ?? []).map(({ _id, ...lead }) => ({ ...lead, id: String(_id) })),
      inbox: { count, oldestAt: oldest?.createdAt }
    };
  }

  async claimWebsiteLead(id: string, assignee: NonNullable<LeadEntity["assignedTo"]>): Promise<LeadEntity | null> {
    const document = await LeadModel.findOneAndUpdate(
      { _id: id, ...unassignedWebsiteLead },
      { $set: { assignedTo: assignee, lastActivityAt: new Date() } },
      { returnDocument: "after", runValidators: true }
    ).lean();
    return document ? mapEntity(document as unknown as LeadRecord) : null;
  }

  async createWebsite(payload: WebsiteLeadDto, submission?: WebsiteSubmission): Promise<LeadEntity> {
    return this.create({
      title: payload.company ? `Cotización · ${payload.company}` : `Cotización · ${payload.name}`,
      contactName: payload.name,
      company: payload.company,
      email: payload.email,
      phone: payload.phone,
      source: "websiteQuote",
      stage: "new",
      priority: "medium",
      estimatedValue: 0,
      currency: "MXN",
      deadline: payload.deadline,
      message: payload.message,
      products: payload.products,
      metadata: { channel: "zivena.mx" }
    }, submission);
  }

  async createWebsiteContact(payload: WebsiteContactDto, submission?: WebsiteSubmission): Promise<LeadEntity> {
    return this.create({
      title: payload.company ? `Contacto · ${payload.company}` : `Contacto · ${payload.name}`,
      contactName: payload.name,
      company: payload.company,
      email: payload.email,
      phone: payload.phone,
      source: "websiteContact",
      stage: "new",
      priority: "medium",
      estimatedValue: 0,
      currency: "MXN",
      message: payload.message,
      products: [],
      metadata: { channel: "zivena.mx" }
    }, submission);
  }

  async create(payload: NewLead, submission?: WebsiteSubmission): Promise<LeadEntity> {
    const _id = new Types.ObjectId(submission?.id);
    if (submission) {
      const existing = await this.findWebsiteSubmission(submission);
      if (existing) return existing;
    }
    const boardPosition = await this.firstPosition(payload.stage, _id.toString());
    try {
      const document = await LeadModel.create({
        ...payload,
        _id,
        boardPosition,
        lastActivityAt: new Date(),
        ...(submission && { websiteSubmissionDigest: submission.digest }),
        metadata: {
          ...payload.metadata,
          ...(payload.source === "websiteContact" && { publicReference: `SOL-${_id.toString().slice(-10).toUpperCase()}` }),
          ...(submission?.consent && { consent: submission.consent })
        }
      });
      return mapEntity(document.toObject() as unknown as LeadRecord);
    } catch (error) {
      if (submission && (error as { code?: number }).code === 11000) {
        const concurrent = await this.findWebsiteSubmission(submission);
        if (concurrent) return concurrent;
      }
      throw error;
    }
  }

  async findWebsiteSubmission(submission: WebsiteSubmission): Promise<LeadEntity | null> {
    const document = await LeadModel.findById(submission.id).lean();
    if (!document) return null;
    if (document.websiteSubmissionDigest !== submission.digest) {
      throw new ConflictAppError("This submission reference already belongs to a different request");
    }
    return mapEntity(document as unknown as LeadRecord);
  }

  async updateById(current: LeadEntity, payload: UpdateLeadDto): Promise<LeadEntity | null> {
    const { expectedUpdatedAt, ...changes } = payload;
    const lastActivityAt = changes.lastActivityAt ?? new Date();
    let boardPosition = current.boardPosition;
    if (changes.boardPosition) {
      boardPosition = resolveLeadPosition(current.id, changes.boardPosition, lastActivityAt);
    } else if (changes.stage && changes.stage !== current.stage) {
      boardPosition = await this.firstPosition(changes.stage, current.id);
    }

    const document = await LeadModel.findOneAndUpdate(
      { _id: current.id, updatedAt: expectedUpdatedAt ?? current.updatedAt },
      {
        $set: { ...changes, boardPosition, lastActivityAt },
        ...(changes.stage === "contacted" && current.stage !== "contacted" && { $min: { firstContactAt: new Date() } })
      },
      { returnDocument: "after", runValidators: true }
    ).lean();
    return document ? mapEntity(document as unknown as LeadRecord) : null;
  }

  async linkQuotation(
    lead: LeadEntity,
    quotation: Pick<QuotationEntity, "id" | "folio">
  ): Promise<LeadEntity | null> {
    if (lead.metadata?.quotationId === quotation.id && lead.metadata?.quotationFolio === quotation.folio) return lead;
    return this.updateQuotationFields(lead, {
      "metadata.quotationId": quotation.id,
      "metadata.quotationFolio": quotation.folio,
      lastActivityAt: new Date()
    });
  }

  async syncQuotation(
    id: string,
    quotation: {
      id: string;
      folio: string;
      status: QuotationStatus;
      total: number;
      currency: string;
      version: number;
    },
    moveStage: boolean
  ): Promise<void> {
    const lead = await this.findById(id);
    if (!lead) return;

    const stageByStatus = {
      generated: "proposal",
      sent: "proposal",
      approved: "won",
      rejected: "lost",
      expired: "lost"
    } as const;
    const stage = moveStage ? stageByStatus[quotation.status as keyof typeof stageByStatus] : undefined;
    const fields: Record<string, unknown> = {
      "metadata.quotationId": quotation.id,
      "metadata.quotationFolio": quotation.folio,
      "metadata.quotationStatus": quotation.status,
      "metadata.quotationVersion": quotation.version,
      lastActivityAt: new Date()
    };

    if (quotation.status !== "draft") {
      fields.estimatedValue = quotation.total;
      fields.currency = quotation.currency;
    }

    await this.updateQuotationFields(lead, fields, stage, {
      $or: [
        { "metadata.quotationVersion": { $exists: false } },
        { "metadata.quotationVersion": { $lt: quotation.version } }
      ]
    });
  }

  private async updateQuotationFields(lead: LeadEntity, fields: Record<string, unknown>, stage?: LeadStage, filter = {}): Promise<LeadEntity | null> {
    const updates = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, { $literal: value }]));
    const keepPosition = { $ifNull: ["$boardPosition", lead.boardPosition] };
    const boardPosition = stage
      ? { $cond: [{ $eq: ["$stage", stage] }, keepPosition, await this.firstPosition(stage, lead.id)] }
      : keepPosition;
    const document = await LeadModel.findOneAndUpdate(
      { _id: lead.id, ...filter },
      [{ $set: { ...updates, ...(stage && { stage }), boardPosition } }],
      { returnDocument: "after", updatePipeline: true }
    ).lean();
    return document ? mapEntity(document as unknown as LeadRecord) : null;
  }

  private async firstPosition(stage: LeadStage, id: string): Promise<string> {
    // Read only position fields so legacy cards can be compared with stored LexoRanks.
    const cards = await LeadModel.find({ stage, archivedAt: null, _id: { $ne: id } }, "boardPosition lastActivityAt").lean();
    let first: string | undefined;
    for (const card of cards) {
      const position = resolveLeadPosition(card._id.toString(), card.boardPosition ?? undefined, card.lastActivityAt);
      if (!first || position < first) first = position;
    }
    return positionAtStart(id, first);
  }

  async deleteById(id: string): Promise<boolean> {
    const result = await LeadModel.deleteOne({ _id: id });
    return result.deletedCount > 0;
  }

  async setArchived(id: string, userId: string, archived: boolean): Promise<LeadEntity | null> {
    const changes = archived
      ? { $set: { archivedAt: new Date(), archivedBy: userId } }
      : { $unset: { archivedAt: 1, archivedBy: 1 } };
    const document = await LeadModel.findByIdAndUpdate(id, changes, { returnDocument: "after" }).lean();
    return document ? mapEntity(document as unknown as LeadRecord) : null;
  }
}
