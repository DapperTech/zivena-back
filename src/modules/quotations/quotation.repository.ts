import { lineArtworkIntent } from "../artwork/requirements";
import { QuotationModel } from "./quotation.model";
import { QuotationEntity } from "./quotation.types";

export type QuotationWritePayload = Omit<
  QuotationEntity,
  "id" | "folio" | "clientId" | "createdAt" | "updatedAt" | "generatedAt" | "version" | "revision" | "revisions" | "events" | "expiresAt" | "notes" | "terms"
> & {
  clientId?: string | null;
  generatedAt?: Date | null;
  expiresAt?: Date | null;
  notes?: string | null;
  terms?: string | null;
};

type QuotationChanges = Partial<QuotationWritePayload & Pick<QuotationEntity, "revision">>;
type QuotationHistory = { revision?: QuotationEntity["revisions"][number]; events?: QuotationEntity["events"] };

const versionFilter = (version: number) =>
  version === 0 ? { $or: [{ version: 0 }, { version: { $exists: false } }] } : { version };

type QuotationRecord = Omit<
  QuotationEntity,
  "id" | "clientId" | "leadId" | "generatedAt"
> & {
  _id: { toString(): string };
  clientId?: { toString(): string } | null;
  leadId?: { toString(): string } | null;
  generatedAt?: Date | null;
};

const mapToEntity = (document: QuotationRecord): QuotationEntity => ({
  id: document._id.toString(),
  folio: document.folio,
  clientId: document.clientId?.toString(),
  leadId: document.leadId?.toString(),
  source: document.source,
  contact: {
    name: document.contact.name,
    company: document.contact.company ?? undefined,
    email: document.contact.email ?? undefined,
    phone: document.contact.phone ?? undefined
  },
  products: document.products.map((item) => ({
    productId: item.productId ?? undefined,
    sku: item.sku,
    name: item.name,
    imageUrl: item.imageUrl ?? undefined,
    technique: item.technique ?? undefined,
    requiresArtwork: lineArtworkIntent(item, document.notes),
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    totalPrice: item.totalPrice,
    metadata: item.metadata ?? {}
  })),
  address: document.address ?? undefined,
  status: document.status,
  subtotal: document.subtotal,
  taxRate: document.taxRate,
  tax: document.tax,
  total: document.total,
  currency: document.currency,
  expiresAt: document.expiresAt,
  notes: document.notes ?? undefined,
  terms: document.terms ?? undefined,
  assignedTo: document.assignedTo ?? undefined,
  generatedAt: document.generatedAt ?? undefined,
  version: document.version ?? 0,
  revision: document.revision ?? 1,
  revisions: document.revisions ?? [],
  events: document.events ?? [],
  metadata: document.metadata ?? {},
  createdAt: document.createdAt,
  updatedAt: document.updatedAt
});

const createFolio = (id: string, date = new Date()): string =>
  `ZIV-${date.getFullYear()}-${id.slice(-12).toUpperCase()}`;

const listFilter = (assignedUid?: string, clientId?: string) => ({
  ...(assignedUid && { "assignedTo.uid": assignedUid }),
  ...(clientId && { clientId })
});

export class QuotationRepository {
  async findAll(assignedUid?: string, clientId?: string): Promise<QuotationEntity[]> {
    const documents = await QuotationModel.find(listFilter(assignedUid, clientId)).sort({ updatedAt: -1, _id: 1 }).lean();
    return documents.map((document) =>
      mapToEntity(document as unknown as QuotationRecord)
    );
  }

  async findSummaries(assignedUid?: string, clientId?: string) {
    const documents = await QuotationModel.find(listFilter(assignedUid, clientId))
      .select("folio leadId source contact.name contact.company contact.email products.sku products.name status total currency updatedAt revision")
      .sort({ updatedAt: -1, _id: 1 }).lean();
    return documents.map((quote) => ({
      id: String(quote._id),
      folio: quote.folio,
      leadId: quote.leadId?.toString(),
      source: quote.source,
      contact: quote.contact,
      products: quote.products,
      status: quote.status,
      total: quote.total,
      currency: quote.currency,
      updatedAt: quote.updatedAt,
      revision: quote.revision ?? 1
    }));
  }

  async findById(id: string): Promise<QuotationEntity | null> {
    const document = await QuotationModel.findById(id).select("+revisions +events").lean();
    return document ? mapToEntity(document as unknown as QuotationRecord) : null;
  }

  async findByLeadId(leadId: string): Promise<QuotationEntity | null> {
    const document = await QuotationModel.findOne({ leadId }).lean();
    return document ? mapToEntity(document as unknown as QuotationRecord) : null;
  }

  async createForLead(
    payload: QuotationWritePayload & { leadId: string }
  ): Promise<QuotationEntity> {
    const existing = await this.findByLeadId(payload.leadId);
    if (existing) return existing;

    try {
      // Derive the ID from the lead so MongoDB prevents duplicates even before
      // application indexes have been provisioned. Existing random IDs still resolve by leadId.
      return await this.create(payload, payload.leadId);
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      const concurrent = await this.findByLeadId(payload.leadId);
      if (concurrent) return concurrent;
      throw error;
    }
  }

  async create(payload: QuotationWritePayload, id?: string): Promise<QuotationEntity> {
    const document = new QuotationModel(id ? { ...payload, _id: id } : payload);
    document.set("folio", createFolio(String(document._id)));
    await document.save();
    return mapToEntity(document.toObject() as unknown as QuotationRecord);
  }

  async updateById(
    current: Pick<QuotationEntity, "id" | "version">,
    payload: QuotationChanges,
    history: QuotationHistory = {}
  ): Promise<QuotationEntity | null> {
    const { revision, events } = history;
    const append = { ...(revision && { revisions: revision }), ...(events?.length && { events: { $each: events } }) };
    const document = await QuotationModel.findOneAndUpdate(
      { _id: current.id, ...versionFilter(current.version) },
      { $set: payload, $inc: { version: 1 }, ...(Object.keys(append).length && { $push: append }) }, {
      returnDocument: "after",
      runValidators: true
    }).select("+revisions +events").lean();
    return document ? mapToEntity(document as unknown as QuotationRecord) : null;
  }

  async assignByLeadId(
    leadId: string,
    assignedTo: NonNullable<QuotationEntity["assignedTo"]>
  ): Promise<void> {
    await QuotationModel.updateOne(
      { leadId, "assignedTo.uid": { $ne: assignedTo.uid } },
      { $set: { assignedTo }, $inc: { version: 1 } },
      { runValidators: true }
    );
  }

  async deleteById(current: Pick<QuotationEntity, "id" | "version">): Promise<boolean> {
    const result = await QuotationModel.deleteOne({ _id: current.id, ...versionFilter(current.version) });
    return result.deletedCount > 0;
  }
}
