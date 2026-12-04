import { createHash } from "node:crypto";
import { AuthUser } from "../../shared/auth/types";
import { ConflictAppError, ForbiddenAppError, NotFoundAppError } from "../../shared/errors/AppError";
import { CreateLeadDto, UpdateLeadDto, WebsiteLeadDto } from "./lead.dto";
import { LeadRepository, WebsiteSubmission } from "./lead.repository";
import { LeadEntity } from "./lead.types";
import { QuotationService } from "../quotations/quotation.service";
import { WebsiteLeadSubmissionDto } from "./websiteLead.dto";
import { queueLeadNotices, scheduleLeadNotices } from "./commercial-notifications";
import { resolveWebsiteProducts } from "./websiteProducts";
import { lineArtworkIntent } from "../artwork/requirements";

const isAdmin = (user: AuthUser): boolean => user.roles?.includes("admin") ?? false;
const digest = (data: string): string => createHash("sha256").update(data).digest("hex");
const submissionFor = ({ requestId, consent, ...payload }: WebsiteLeadSubmissionDto): WebsiteSubmission | undefined =>
  requestId ? {
    id: digest(`zivena-website-lead:${requestId.toLowerCase()}`).slice(0, 24),
    // The original consent time is retained when a retry is made later.
    digest: digest(JSON.stringify({ ...payload, consentVersion: consent?.version })),
    consent
  } : undefined;

const assigneeFrom = (user: AuthUser) => ({
  userId: user.userId,
  uid: user.uid,
  name: user.name ?? user.email ?? "Ejecutivo de ventas",
  email: user.email
});

export class LeadService {
  constructor(
    private readonly repository: LeadRepository,
    private readonly quotationService: QuotationService,
    private readonly resolveProducts = resolveWebsiteProducts,
    private readonly queueNotices = queueLeadNotices
  ) {}

  list(user: AuthUser, archived = false, board = false): Promise<LeadEntity[]> {
    return this.repository.findAll(isAdmin(user) ? undefined : user.uid, archived, board);
  }

  inbox() {
    return this.repository.websiteInbox();
  }

  summary(user: AuthUser) {
    return this.repository.summary(isAdmin(user) ? undefined : user.uid);
  }

  async claim(id: string, user: AuthUser): Promise<LeadEntity> {
    const acquired = await this.repository.claimWebsiteLead(id, assigneeFrom(user));
    const lead = acquired ?? await this.findOrThrow(id);
    if ((lead.source !== "websiteQuote" && lead.source !== "websiteContact") ||
      lead.archivedAt || lead.assignedTo?.uid !== user.uid) {
      throw new ConflictAppError("This lead is no longer available in the inbox");
    }
    await this.quotationService.assignFromLead(id, lead.assignedTo);
    return lead;
  }

  async getById(id: string, user: AuthUser): Promise<LeadEntity> {
    const lead = await this.findOrThrow(id);
    this.assertCanAccess(lead, user);
    return lead;
  }

  async createQuotation(id: string, user: AuthUser) {
    const lead = await this.getById(id, user);
    if (lead.archivedAt) throw new ConflictAppError("Restore the lead before creating a quotation");
    const quotation = await this.quotationService.createLeadDraft(lead, user);
    if (
      lead.metadata?.quotationId !== quotation.id ||
      lead.metadata?.quotationFolio !== quotation.folio
    ) {
      const linked = await this.repository.linkQuotation(lead, quotation);
      if (!linked) throw new NotFoundAppError("Lead not found");
    }
    return quotation;
  }

  async createWebsite(payload: WebsiteLeadDto, submission?: WebsiteSubmission): Promise<LeadEntity> {
    const existing = submission ? await this.repository.findWebsiteSubmission(submission) : null;
    if (existing) {
      return this.completeWebsiteQuotation(existing, { ...payload, products: existing.products }, true);
    }
    const products = (await this.resolveProducts(payload.products)).map(item => {
      const required = lineArtworkIntent(item, payload.message);
      return required === undefined ? item : { ...item, requiresArtwork: required };
    });
    const resolved = { ...payload, products };
    const lead = await this.repository.createWebsite(resolved, submission);
    return this.completeWebsiteQuotation(lead, { ...resolved, products: lead.products }, Boolean(submission));
  }

  private async completeWebsiteQuotation(lead: LeadEntity, payload: WebsiteLeadDto, resumable: boolean): Promise<LeadEntity> {
    if (lead.metadata?.quotationId && lead.metadata.quotationFolio) return lead;
    let quotation;

    try {
      quotation = await this.quotationService.createWebsiteDraft(lead, payload);
    } catch (error) {
      if (!resumable) await this.repository.deleteById(lead.id);
      throw error;
    }

    const linkedLead = await this.repository.linkQuotation(lead, quotation);
    if (!linkedLead) throw new ConflictAppError("Could not link the quotation to its lead");
    return linkedLead;
  }

  async reconcileWebsiteRequest(lead: LeadEntity): Promise<void> {
    if (lead.source === "websiteContact") {
      await this.notifyWebsite(lead, `SOL-${lead.id.slice(-10).toUpperCase()}`, "contact", false);
      return;
    }
    if (lead.source !== "websiteQuote" || !lead.email || !lead.phone || !lead.products.length) {
      throw new ConflictAppError("Stored request needs manual review");
    }
    const linked = await this.completeWebsiteQuotation(lead, {
      name: lead.contactName, company: lead.company, email: lead.email, phone: lead.phone,
      deadline: lead.deadline ?? undefined, message: lead.message ?? undefined, products: lead.products
    }, true);
    if (typeof linked.metadata.quotationFolio !== "string") throw new ConflictAppError("Quotation missing reference");
    await this.notifyWebsite(linked, linked.metadata.quotationFolio, "quotation", false);
  }

  async submitWebsite(payload: WebsiteLeadSubmissionDto): Promise<{
    id: string;
    type: "contact" | "quotation";
    status: "received";
    quotationId?: string;
    reference?: string;
  }> {
    const submission = submissionFor(payload);
    if (payload.type === "contact") {
      const lead = await this.repository.createWebsiteContact(payload, submission);
      const reference = `SOL-${lead.id.slice(-10).toUpperCase()}`;
      if (submission) await this.notifyWebsite(lead, reference, payload.type);
      return { id: lead.id, type: "contact", status: "received", reference };
    }

    const lead = await this.createWebsite({
      ...payload,
      deadline: payload.deadline ? new Date(payload.deadline) : undefined
    }, submission);
    const { quotationId, quotationFolio } = lead.metadata;
    if (submission && typeof quotationFolio === "string") await this.notifyWebsite(lead, quotationFolio, payload.type);
    return {
      id: lead.id,
      type: "quotation",
      status: "received",
      ...(typeof quotationId === "string" ? { quotationId } : {}),
      ...(typeof quotationFolio === "string" ? { reference: quotationFolio } : {})
    };
  }

  private async notifyWebsite(lead: LeadEntity, reference: string, requestType: WebsiteLeadSubmissionDto["type"], dispatch = true): Promise<void> {
    const consent = lead.metadata?.consent as { accepted?: boolean } | undefined;
    await this.queueNotices({
      leadId: lead.id,
      reference,
      requestType,
      customerEmail: consent?.accepted === true ? lead.email ?? undefined : undefined
    });
    await this.repository.markWebsiteNoticesQueued(lead.id);
    if (dispatch) scheduleLeadNotices();
  }

  create(payload: CreateLeadDto, user: AuthUser): Promise<LeadEntity> {
    if (!isAdmin(user)) {
      return this.repository.create({
        ...payload,
        assignedTo: assigneeFrom(user)
      });
    }
    return this.repository.create(payload);
  }

  async update(id: string, payload: UpdateLeadDto, user: AuthUser): Promise<LeadEntity> {
    const current = await this.findOrThrow(id);
    this.assertCanAccess(current, user);
    if (current.archivedAt) throw new ConflictAppError("Restore the lead before editing");
    if (!isAdmin(user) && payload.assignedTo) {
      throw new ForbiddenAppError("Sales users cannot reassign leads");
    }
    const lead = await this.repository.updateById(current, payload);
    if (!lead) throw new ConflictAppError("Lead was updated by someone else");
    if (payload.assignedTo) {
      await this.quotationService.assignFromLead(id, payload.assignedTo);
    }
    return lead;
  }

  async archive(id: string, user: AuthUser, archived = true): Promise<LeadEntity> {
    const lead = await this.repository.setArchived(id, user.uid, archived);
    if (!lead) throw new NotFoundAppError("Lead not found");
    return lead;
  }

  private async findOrThrow(id: string): Promise<LeadEntity> {
    const lead = await this.repository.findById(id);
    if (!lead) throw new NotFoundAppError("Lead not found");
    return lead;
  }

  private assertCanAccess(lead: LeadEntity, user: AuthUser): void {
    if (!isAdmin(user) && lead.assignedTo?.uid !== user.uid) {
      throw new ForbiddenAppError("This lead is assigned to another sales executive");
    }
  }
}
