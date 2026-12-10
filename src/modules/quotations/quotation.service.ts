import { AuthUser } from "../../shared/auth/types";
import { randomBytes } from "node:crypto";
import { mongo } from "mongoose";
import { ClientRepository } from "../clients/client.repository";
import { resolveQuotationSelections } from "./quotationSelections";
import {
  ConflictAppError,
  ForbiddenAppError,
  NotFoundAppError,
  ValidationAppError
} from "../../shared/errors/AppError";
import { lineArtworkIntent, notesRequestArtwork } from "../artwork/requirements";
import type { ResolvedWebsiteLead } from "../leads/websiteProducts";
import { ProductModel } from "../products/product.model";
import { LeadRepository } from "../leads/lead.repository";
import type { LeadEntity } from "../leads/lead.types";
import {
  CreateQuotationDto,
  QuotationGroupDto,
  QuotationItemDto,
  UpdateQuotationDto
} from "./quotation.dto";
import {
  QuotationRepository,
  QuotationWritePayload
} from "./quotation.repository";
import {
  QuotationAssignee,
  QuotationEntity,
  QuotationGroup,
  QuotationItem,
  QuotationRevision,
  QuotationStatus
} from "./quotation.types";

const DEFAULT_TERMS =
  "Precios expresados en MXN. La disponibilidad y los tiempos de entrega se confirman al aprobar la cotización.";

const isAdmin = (user: AuthUser): boolean => user.roles?.includes("admin") ?? false;
const roundMoney = (value: number): number =>
  Math.round((value + Number.EPSILON) * 100) / 100;
const daysFromNow = (days: number): Date => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date;
};

const assigneeFromUser = (user: AuthUser): QuotationAssignee => ({
  uid: user.uid,
  name: user.name ?? user.email ?? "Ejecutivo Zivena",
  email: user.email
});

const newLineId = (): string => randomBytes(6).toString("base64url");

/** Lines inside a kit group are options for the customer and never add to the totals. */
const calculateTotals = (
  products: Array<QuotationItemDto | QuotationItem>,
  taxRate: number
): Pick<QuotationWritePayload, "products" | "subtotal" | "taxRate" | "tax" | "total"> => {
  const seen = new Set<string>();
  const normalizedProducts: QuotationItem[] = products.map((item) => {
    const unitPrice = roundMoney(item.unitPrice);
    let lineId = item.lineId;
    while (!lineId || seen.has(lineId)) lineId = newLineId();
    seen.add(lineId);
    const groupId = item.groupId ?? undefined;
    const pricing = item.pricing && Object.values(item.pricing).some(value => value !== undefined && value !== null)
      ? item.pricing : undefined;
    return {
      lineId,
      ...(groupId && { groupId }),
      ...(pricing && { pricing }),
      productId: item.productId,
      sku: item.sku.trim().toUpperCase(),
      name: item.name.trim(),
      imageUrl: item.imageUrl,
      technique: item.technique,
      requiresArtwork: item.requiresArtwork ?? undefined,
      quantity: item.quantity,
      unitPrice,
      totalPrice: roundMoney(item.quantity * unitPrice),
      metadata: item.metadata ?? {}
    };
  });
  const subtotal = roundMoney(
    normalizedProducts.reduce((sum, item) => sum + (item.groupId ? 0 : item.totalPrice), 0)
  );
  const normalizedTaxRate = Math.min(Math.max(taxRate, 0), 100);
  const tax = roundMoney(subtotal * (normalizedTaxRate / 100));

  return {
    products: normalizedProducts,
    subtotal,
    taxRate: normalizedTaxRate,
    tax,
    total: roundMoney(subtotal + tax)
  };
};

const unpricedItems = (products: LeadEntity["products"], notes?: string | null): QuotationItemDto[] =>
  products.map((item) => ({
    productId: item.productId ?? undefined,
    sku: item.sku,
    name: item.name,
    imageUrl: item.imageUrl ?? undefined,
    technique: item.technique ?? undefined,
    requiresArtwork: lineArtworkIntent(item, notes),
    metadata: {
      ...(item.websiteArtworkPending && { websiteArtworkPending: true }),
      ...((item.variant || item.variantLabel) && { variant: item.variant || item.variantLabel }),
      ...(item.publicName && { publicName: item.publicName }),
      ...(item.publicSku && { publicSku: item.publicSku }),
      ...(item.variantId && { variantId: item.variantId })
    },
    quantity: item.quantity,
    unitPrice: 0
  }));

const normalizeGroup = (group: QuotationGroupDto): QuotationGroup => ({
  id: group.id,
  title: group.title,
  selection: group.selection,
  ...(group.description && { description: group.description })
});

const assertGroups = (groups: QuotationGroup[], products: QuotationItem[], issuing = false): void => {
  const ids = new Set<string>();
  for (const group of groups) {
    if (ids.has(group.id)) throw new ValidationAppError("Hay dos grupos de kit con el mismo identificador.");
    ids.add(group.id);
  }
  const orphan = products.findIndex(line => line.groupId && !ids.has(line.groupId));
  if (orphan >= 0) throw new ValidationAppError(`Partida ${orphan + 1}: el grupo de kit ya no existe.`);
  if (issuing) {
    const empty = groups.filter(group => !products.some(line => line.groupId === group.id));
    if (empty.length) {
      throw new ValidationAppError("Agrega al menos una opción a los grupos: " + empty.map(group => group.title).join(", ") + ".");
    }
  }
};

const transitions: Record<QuotationStatus, QuotationStatus[]> = {
  draft: [],
  generated: ["sent", "approved", "rejected", "expired"],
  sent: ["approved", "rejected", "expired"],
  approved: [],
  rejected: [],
  expired: []
};

const snapshot = (quotation: QuotationEntity, generatedAt: Date, generatedBy?: string): QuotationRevision => ({
  number: quotation.revision,
  generatedAt,
  generatedBy,
  document: {
    folio: quotation.folio,
    clientId: quotation.clientId,
    contact: quotation.contact,
    products: quotation.products,
    address: quotation.address,
    subtotal: quotation.subtotal,
    taxRate: quotation.taxRate,
    tax: quotation.tax,
    total: quotation.total,
    currency: quotation.currency,
    expiresAt: quotation.expiresAt,
    notes: quotation.notes,
    terms: quotation.terms,
    groups: quotation.groups,
    showPrices: quotation.showPrices
  }
});

const checkVersion = (quotation: QuotationEntity, expectedVersion: number): void => {
  if (quotation.version !== expectedVersion) throw new ConflictAppError("Quotation was updated by someone else");
};

const checkHistorySize = (quotation: QuotationEntity, revision?: QuotationRevision): void => {
  if (revision && mongo.BSON.calculateObjectSize({ ...quotation, next: revision }) > 14 * 1024 * 1024) {
    throw new ConflictAppError("Quotation history has reached its storage limit");
  }
};

export class QuotationService {
  private readonly leadRepository = new LeadRepository();
  private readonly clientRepository = new ClientRepository();

  constructor(private readonly repository: QuotationRepository) {}

  list(user: AuthUser, clientId?: string): Promise<QuotationEntity[]> {
    return this.repository.findAll(isAdmin(user) ? undefined : user.uid, clientId);
  }

  listSummaries(user: AuthUser, clientId?: string) {
    return this.repository.findSummaries(isAdmin(user) ? undefined : user.uid, clientId);
  }

  async pendingResponses(user: AuthUser) {
    const items = await this.repository.findPendingResponses(isAdmin(user) ? undefined : user.uid);
    return { count: items.length, items };
  }

  async markSelectionSeen(id: string, user: AuthUser): Promise<{ selectionSeenAt: Date }> {
    await this.getById(id, user);
    const selectionSeenAt = new Date();
    await this.repository.markSelectionSeen(id, selectionSeenAt);
    return { selectionSeenAt };
  }

  async getById(id: string, user: AuthUser): Promise<QuotationEntity> {
    const quotation = await this.findOrThrow(id);
    this.assertCanAccess(quotation, user);
    return quotation;
  }

  async create(payload: CreateQuotationDto, user: AuthUser): Promise<QuotationEntity> {
    if (payload.clientId) await this.assertActiveClient(payload.clientId);
    const totals = calculateTotals(await resolveQuotationSelections(payload.products), payload.taxRate);
    assertGroups(payload.groups.map(normalizeGroup), totals.products);
    const assignedTo = isAdmin(user)
      ? (payload.assignedTo ?? assigneeFromUser(user))
      : assigneeFromUser(user);

    return this.repository.create({
      clientId: payload.clientId,
      source: "manual",
      contact: payload.contact,
      ...totals,
      groups: payload.groups.map(normalizeGroup),
      showPrices: payload.showPrices,
      address: payload.address,
      status: "draft",
      currency: payload.currency.toUpperCase(),
      expiresAt: payload.expiresAt === undefined ? daysFromNow(15) : payload.expiresAt,
      notes: payload.notes,
      terms: payload.terms === undefined ? DEFAULT_TERMS : payload.terms,
      assignedTo,
      metadata: {
        ...payload.metadata,
        createdByUid: user.uid,
        createdByName: user.name ?? user.email
      }
    });
  }

  async update(
    id: string,
    payload: UpdateQuotationDto,
    user: AuthUser
  ): Promise<QuotationEntity> {
    const current = await this.findOrThrow(id);
    this.assertCanAccess(current, user);
    checkVersion(current, payload.expectedVersion);
    if (payload.clientId && payload.clientId !== current.clientId) {
      await this.assertActiveClient(payload.clientId);
    }

    if (payload.status === "generated" && current.status !== "generated") {
      throw new ValidationAppError("Use the generate action to generate a quotation");
    }
    if (!isAdmin(user) && payload.assignedTo) {
      throw new ForbiddenAppError("Sales users cannot reassign quotations");
    }
    const {
      expectedVersion: _expectedVersion,
      products,
      taxRate,
      metadata,
      assignedTo,
      status,
      currency,
      groups,
      ...editableFields
    } = payload;
    const statusChanged = status !== undefined && status !== current.status;
    if (statusChanged && !transitions[current.status].includes(status)) {
      throw new ConflictAppError("Invalid quotation status transition");
    }
    if (current.status !== "draft" &&
      (products || groups || taxRate !== undefined || currency || metadata || Object.keys(editableFields).length)) {
      throw new ConflictAppError("Create a new revision before editing an issued quotation");
    }
    const updatePayload: Partial<QuotationWritePayload> = {
      ...editableFields,
      ...(currency ? { currency: currency.toUpperCase() } : {}),
      ...(statusChanged ? { status } : {}),
      ...(groups ? { groups: groups.map(normalizeGroup) } : {}),
      ...(metadata ? { metadata: { ...current.metadata, ...metadata } } : {}),
      ...(assignedTo && isAdmin(user) ? { assignedTo } : {})
    };

    if (products || taxRate !== undefined) {
      // Older clients replace whole lines without sending the artwork field. Preserve
      // the approved intent for the matching SKU/variant unless explicitly cleared.
      const resolved = products && await resolveQuotationSelections(products);
      const updatedLines = resolved?.map(item => {
        if (item.requiresArtwork !== undefined) return item;
        const variant = item.metadata?.variantId ?? item.metadata?.variant;
        const previous = current.products.filter(line => line.sku === item.sku.trim().toUpperCase() &&
          (line.metadata?.variantId ?? line.metadata?.variant) === variant);
        const known = previous.find(line => line.requiresArtwork === true) ?? previous[0];
        return {
          ...item, requiresArtwork: known?.requiresArtwork,
          ...(known?.metadata?.websiteArtworkPending === true && !item.technique?.trim() && {
            metadata: { ...item.metadata, websiteArtworkPending: true }
          })
        };
      });
      const totals = calculateTotals(
        updatedLines ?? current.products,
        taxRate ?? current.taxRate
      );
      Object.assign(updatePayload, totals);
    }
    if (groups || products) {
      assertGroups(updatePayload.groups ?? current.groups, updatePayload.products ?? current.products);
    }

    if (!Object.keys(updatePayload).length) return current;
    const quotation = await this.repository.updateById(current, updatePayload, {
      ...(statusChanged && { events: [{ revision: current.revision, status, at: new Date(), by: user.uid }] })
    });
    if (!quotation) throw new ConflictAppError("Quotation was updated by someone else");
    await this.syncLead(quotation, statusChanged);
    return quotation;
  }

  async generate(id: string, user: AuthUser, expectedVersion: number, showPricesOverride?: boolean): Promise<QuotationEntity> {
    const current = await this.findOrThrow(id);
    this.assertCanAccess(current, user);
    checkVersion(current, expectedVersion);
    if (current.status !== "draft") throw new ConflictAppError("Only draft quotations can be issued");

    if (!current.products.length) {
      throw new ValidationAppError("Add at least one product before generating");
    }

    assertGroups(current.groups, current.products, true);
    const showPrices = showPricesOverride ?? current.showPrices;
    // A proposal without prices lets the customer review options before pricing is ready.
    const missingPrices = showPrices ? current.products
      .filter((item) => item.unitPrice <= 0)
      .map((item) => item.sku) : [];
    if (missingPrices.length) {
      throw new ValidationAppError("Every product needs a price before generating", {
        skus: missingPrices
      });
    }

    const incompleteVariants = current.products.flatMap((line, i) =>
      !line.groupId && line.metadata?.pendingColor && !line.metadata.variantId ? [i + 1] : []
    );
    if (incompleteVariants.length) {
      throw new ValidationAppError("Completa la variante de las partidas " + incompleteVariants.join(", ") + " antes de emitir.");
    }

    const lines = current.products.map(item => ({ ...item, requiresArtwork: lineArtworkIntent(item, current.notes) }));
    if (current.source === "website" && lines.some(line => line.requiresArtwork === undefined)) {
      const pending = lines.flatMap((line, i) => line.requiresArtwork === undefined ? [i + 1] : []);
      throw new ValidationAppError("Define si se requiere personalización en las partidas " + pending.join(", ") + " antes de emitir.");
    }
    if (lines.every(line => line.requiresArtwork === false) && notesRequestArtwork(current.notes)) {
      throw new ValidationAppError("Las notas solicitan personalización y todas las partidas están marcadas sin logo. Revisa las partidas o aclara las notas antes de emitir.");
    }
    const totals = calculateTotals(await this.capturePublicProductNames(lines), current.taxRate);
    const generatedAt = new Date();
    const revision = snapshot({ ...current, ...totals, showPrices }, generatedAt, user.uid);
    checkHistorySize(current, revision);
    const quotation = await this.repository.updateById(current, {
      ...totals,
      showPrices,
      status: "generated",
      generatedAt
    }, {
      revision,
      events: [{ revision: current.revision, status: "generated", at: generatedAt, by: user.uid }]
    });
    if (!quotation) throw new ConflictAppError("Quotation was updated by someone else");
    await this.syncLead(quotation, true);
    return quotation;
  }

  async revise(id: string, user: AuthUser, expectedVersion: number): Promise<QuotationEntity> {
    const current = await this.findOrThrow(id);
    this.assertCanAccess(current, user);
    checkVersion(current, expectedVersion);
    if (current.status === "draft") throw new ConflictAppError("There is already an editable draft");

    // An older issue has no sealed copy. Retain its last recorded document when moving it into revision control.
    const legacy = current.revisions.some(({ number }) => number === current.revision)
      ? undefined : snapshot(current, current.generatedAt ?? current.updatedAt);
    checkHistorySize(current, legacy);
    const revision = current.revision + 1;
    const legacyApproval = current.status === "approved" &&
      !current.events.some(event => event.status === "approved" && event.revision === current.revision)
      ? [{ revision: current.revision, status: "approved" as const, at: current.updatedAt, estimatedAt: true as const }]
      : [];
    const saved = await this.repository.updateById(current, { status: "draft", generatedAt: null, revision }, {
      revision: legacy,
      events: [...legacyApproval, { revision, status: "draft", at: new Date(), by: user.uid }]
    });
    if (!saved) throw new ConflictAppError("Quotation was updated by someone else");
    await this.syncLead(saved, false);
    return saved;
  }

  async delete(id: string, user: AuthUser): Promise<void> {
    const current = await this.findOrThrow(id);
    this.assertCanAccess(current, user);
    if (current.status !== "draft") {
      throw new ConflictAppError("Only draft quotations can be deleted");
    }
    if (current.leadId || current.source === "website") {
      throw new ConflictAppError(
        "Linked quotation drafts stay with their CRM opportunity"
      );
    }
    if (current.revisions.length) throw new ConflictAppError("An issued quotation must retain its history");
    if (!(await this.repository.deleteById(current))) {
      throw new ConflictAppError("Quotation was updated by someone else");
    }
  }

  private async capturePublicProductNames(items: QuotationItem[]): Promise<QuotationItem[]> {
    const ids = items.flatMap(item => item.productId && (!item.metadata.publicName || !item.metadata.publicSku) ? [item.productId] : []);
    if (!ids.length) return items;
    const products = await ProductModel.find({ id: { $in: ids } },
      { id: 1, publicName: 1, publicSku: 1 }).lean();
    const byId = new Map(products.map(product => [product.id, product]));
    return items.map(item => {
      const product = item.productId ? byId.get(item.productId) : undefined;
      if (!product?.publicName || !product.publicSku || (item.metadata.publicName && item.metadata.publicSku)) return item;
      return { ...item, metadata: { ...item.metadata, publicName: product.publicName, publicSku: product.publicSku } };
    });
  }

  async createLeadDraft(lead: LeadEntity, user: AuthUser): Promise<QuotationEntity> {
    const quotation = await this.repository.createForLead({
      leadId: lead.id,
      source: lead.source === "websiteQuote" ? "website" : "manual",
      contact: {
        name: lead.contactName,
        company: lead.company ?? undefined,
        email: lead.email ?? undefined,
        phone: lead.phone ?? undefined
      },
      ...calculateTotals(unpricedItems(lead.products ?? [], lead.message ?? lead.notes), 16),
      status: "draft",
      currency: "MXN",
      expiresAt: daysFromNow(15),
      terms: DEFAULT_TERMS,
      assignedTo: lead.assignedTo ?? assigneeFromUser(user),
      metadata: {
        createdByUid: user.uid,
        createdByName: user.name ?? user.email
      }
    });
    this.assertCanAccess(quotation, user);
    return quotation;
  }

  async createWebsiteDraft(
    lead: LeadEntity,
    payload: ResolvedWebsiteLead
  ): Promise<QuotationEntity> {
    const totals = calculateTotals(unpricedItems(payload.products, payload.message), 16);

    return this.repository.createForLead({
      leadId: lead.id,
      source: "website",
      assignedTo: lead.assignedTo,
      contact: {
        name: payload.name,
        company: payload.company,
        email: payload.email,
        phone: payload.phone
      },
      ...totals,
      status: "draft",
      currency: "MXN",
      expiresAt: daysFromNow(15),
      notes: payload.message,
      terms: DEFAULT_TERMS,
      metadata: {
        channel: "zivena.mx",
        ...(payload.deadline
          ? { requestedDeadline: payload.deadline.toISOString() }
          : {})
      }
    });
  }

  async assignFromLead(
    leadId: string,
    assignedTo?: QuotationAssignee
  ): Promise<void> {
    if (!assignedTo) return;
    await this.repository.assignByLeadId(leadId, assignedTo);
  }

  private async assertActiveClient(id: string): Promise<void> {
    const client = await this.clientRepository.findById(id);
    if (!client) throw new NotFoundAppError("Client not found");
    if (!client.isActive) throw new ConflictAppError("Archived clients cannot be linked");
  }

  private async findOrThrow(id: string): Promise<QuotationEntity> {
    const quotation = await this.repository.findById(id);
    if (!quotation) throw new NotFoundAppError("Quotation not found");
    return quotation;
  }

  private async syncLead(quotation: QuotationEntity, moveStage: boolean): Promise<void> {
    if (!quotation.leadId) return;
    await this.leadRepository.syncQuotation(quotation.leadId, {
      id: quotation.id,
      folio: quotation.folio,
      status: quotation.status,
      total: quotation.total,
      currency: quotation.currency,
      version: quotation.version
    }, moveStage);
  }

  private assertCanAccess(quotation: QuotationEntity, user: AuthUser): void {
    if (!isAdmin(user) && quotation.assignedTo?.uid !== user.uid) {
      throw new ForbiddenAppError(
        "This quotation is assigned to another sales executive"
      );
    }
  }
}
