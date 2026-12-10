import { randomBytes, randomUUID } from "node:crypto";
import { env } from "../../config/env";
import { AuthUser } from "../../shared/auth/types";
import { ConflictAppError, NotFoundAppError, ValidationAppError } from "../../shared/errors/AppError";
import { queueQuotationNotice } from "../leads/commercial-notifications";
import type { PublicSelectionDto } from "./quotation.dto";
import { QuotationRepository } from "./quotation.repository";
import { QuotationService } from "./quotation.service";
import type { QuotationEntity, QuotationItem, QuotationRevision, QuotationSelection, QuotationStatus } from "./quotation.types";
import { ProductModel } from "../products/product.model";
import type { ProductImage } from "../products/product.types";
import { publicVariantId } from "../products/publicIdentity";
import { catalogPhotoSources } from "../websiteCatalog/publicProduct";

const MAX_SELECTIONS = 30;
const newToken = (): string => randomBytes(24).toString("base64url");

export const publicQuotationUrl = (token: string): string => `${env.publicSiteUrl}/propuesta#${token}`;

export type PublicQuotationLine = {
  lineId: string;
  groupId: string | null;
  name: string;
  sku: string | null;
  imageUrl: string | null;
  /** Product gallery through the public image proxy; the line image first. */
  images: string[];
  variant: string | null;
  technique: string | null;
  requiresArtwork: boolean | null;
  quantity: number;
  unitPrice: number | null;
  totalPrice: number | null;
};

export type PublicQuotation = {
  folio: string;
  revision: number;
  publishedAt: string;
  expiresAt: string | null;
  status: Exclude<QuotationStatus, "draft">;
  expired: boolean;
  showPrices: boolean;
  currency: string;
  customer: { name: string; company: string | null };
  executive: { name: string; email: string | null } | null;
  notes: string | null;
  terms: string | null;
  groups: Array<{ id: string; title: string; description: string | null; selection: "single" | "multiple" }>;
  lines: PublicQuotationLine[];
  totals: { subtotal: number; taxRate: number; tax: number; total: number } | null;
  selection: { submittedAt: string; items: Array<{ lineId: string; quantity: number | null }>; comment: string | null } | null;
  canSelect: boolean;
};

const text = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim() : null;

/** The supplier SKU and internal costs stay private: only catalog-facing identity is published. */
const publicLine = (line: QuotationItem, showPrices: boolean, index: number): PublicQuotationLine => ({
  lineId: line.lineId ?? `l${index}`,
  groupId: line.groupId ?? null,
  name: text(line.metadata?.publicName) ?? line.name,
  sku: text(line.metadata?.publicSku),
  imageUrl: line.imageUrl ?? null,
  images: line.imageUrl ? [line.imageUrl] : [],
  variant: text(line.metadata?.variant) ?? text(line.metadata?.variantLabel),
  technique: line.technique ?? null,
  requiresArtwork: line.requiresArtwork ?? null,
  quantity: line.quantity,
  unitPrice: showPrices ? line.unitPrice : null,
  totalPrice: showPrices ? line.totalPrice : null
});

export type GalleryProduct = {
  _id?: unknown;
  id: string;
  publicSku?: string | null;
  images?: ProductImage[];
  variants?: Array<{ magentoProductId: string; images?: ProductImage[] }>;
};

const MAX_GALLERY = 12;

const proxyPath = (url: string | undefined | null): string | null => {
  if (!url) return null;
  try {
    const { pathname } = new URL(url, "https://zivena.invalid");
    return pathname.startsWith("/api/v2/images/") ? pathname : null;
  } catch {
    return null;
  }
};

const findGalleryProducts = (ids: string[]): Promise<GalleryProduct[]> =>
  ProductModel.find({ id: { $in: ids }, publicSku: { $type: "string" } },
    { _id: 1, id: 1, publicSku: 1, images: 1, "variants.magentoProductId": 1, "variants.images": 1 }).lean() as unknown as Promise<GalleryProduct[]>;

/**
 * Photos of the line's product through /api/v2/images, so supplier hosts never reach the customer.
 * The chosen variant's photos go first, and the line's own photo leads when it is one of them.
 */
export const lineGallery = (item: QuotationItem, product: GalleryProduct | undefined): string[] => {
  const own = item.imageUrl ? [item.imageUrl] : [];
  if (!product?.publicSku) return own;
  const proxy = (slot: string) => `/api/v2/images/${encodeURIComponent(product.publicSku!)}/${slot}`;
  const variantIndex = (product.variants ?? []).findIndex(variant =>
    item.metadata?.variantId === publicVariantId(product._id, variant.magentoProductId));
  const entries: Array<{ source: string; url: string }> = [];
  const add = (image: ProductImage | undefined, slot: string) => {
    const source = catalogPhotoSources(image).next().value?.href;
    if (source && !entries.some(entry => entry.source === source)) entries.push({ source, url: proxy(slot) });
  };
  if (variantIndex >= 0) (product.variants![variantIndex].images ?? []).forEach((image, index) => add(image, `${variantIndex}-${index}`));
  (product.images ?? []).forEach((image, index) => add(image, String(index)));
  // The line photo may already be a proxy URL, absolute or relative: match it by path.
  const ownProxy = proxyPath(item.imageUrl);
  const lead = entries.findIndex(entry => entry.source === item.imageUrl || (ownProxy !== null && entry.url === ownProxy));
  if (lead > 0) entries.unshift(...entries.splice(lead, 1));
  const urls = entries.map(entry => entry.url);
  return (lead >= 0 || !own.length ? urls : [...own, ...urls]).slice(0, MAX_GALLERY);
};

export const latestPublishedRevision = (quotation: QuotationEntity): QuotationRevision | undefined =>
  [...quotation.revisions].sort((a, b) => b.number - a.number)[0];

export const toPublicQuotation = (quotation: QuotationEntity, now = new Date()): PublicQuotation | null => {
  const revision = latestPublishedRevision(quotation);
  if (!revision) return null;
  const document = revision.document;
  const showPrices = document.showPrices ?? true;
  const groups = (document.groups ?? []).map(group => ({
    id: group.id, title: group.title, description: group.description ?? null, selection: group.selection ?? "multiple"
  }));
  const expiresAt = document.expiresAt ? new Date(document.expiresAt) : null;
  const expired = quotation.status === "expired" || Boolean(expiresAt && expiresAt.getTime() < now.getTime());
  // While a new revision is being edited the customer keeps seeing the last issued one.
  const status = quotation.status === "draft" || quotation.revision !== revision.number ? "generated" : quotation.status;
  const latest = [...quotation.selections].reverse().find(selection => selection.revision === revision.number);
  return {
    folio: document.folio,
    revision: revision.number,
    publishedAt: new Date(revision.generatedAt).toISOString(),
    expiresAt: expiresAt?.toISOString() ?? null,
    status,
    expired,
    showPrices,
    currency: document.currency,
    customer: { name: document.contact.name, company: document.contact.company ?? null },
    executive: quotation.assignedTo ? { name: quotation.assignedTo.name, email: quotation.assignedTo.email ?? null } : null,
    notes: document.notes ?? null,
    terms: document.terms ?? null,
    groups,
    lines: document.products.map((line, index) => publicLine(line, showPrices, index)),
    totals: showPrices ? { subtotal: document.subtotal, taxRate: document.taxRate, tax: document.tax, total: document.total } : null,
    selection: latest ? {
      submittedAt: new Date(latest.submittedAt).toISOString(),
      items: latest.items.map(item => ({ lineId: item.lineId, quantity: item.quantity ?? null })),
      comment: latest.comment ?? null
    } : null,
    canSelect: groups.length > 0 && !expired && (status === "generated" || status === "sent")
  };
};

export class QuotationPublicService {
  constructor(
    private readonly repository: QuotationRepository,
    private readonly quotations: QuotationService,
    private readonly galleryProducts: (ids: string[]) => Promise<GalleryProduct[]> = findGalleryProducts
  ) {}

  /** Adds each line's product gallery; a lookup failure leaves the single line photo. */
  private async withGalleries(quotation: QuotationEntity, view: PublicQuotation): Promise<PublicQuotation> {
    const document = latestPublishedRevision(quotation)?.document;
    if (!document) return view;
    const ids = [...new Set(document.products.flatMap(item => item.productId ? [item.productId] : []))];
    if (!ids.length) return view;
    let products: Map<string, GalleryProduct>;
    try {
      products = new Map((await this.galleryProducts(ids)).map(product => [product.id, product]));
    } catch {
      return view;
    }
    const lines = view.lines.map((line, index) => {
      const item = document.products[index];
      const images = lineGallery(item, item.productId ? products.get(item.productId) : undefined);
      return { ...line, images, imageUrl: images[0] ?? line.imageUrl };
    });
    return { ...view, lines };
  }

  async setLink(id: string, user: AuthUser, input: { expectedVersion: number; enabled: boolean; regenerate: boolean }) {
    const current = await this.quotations.getById(id, user);
    if (current.version !== input.expectedVersion) throw new ConflictAppError("Quotation was updated by someone else");
    const now = new Date();
    const publication = current.publication && !input.regenerate
      ? { ...current.publication, enabled: input.enabled }
      : { token: newToken(), enabled: input.enabled, createdAt: now, viewCount: 0 };
    const saved = await this.repository.updateById(current, { publication });
    if (!saved) throw new ConflictAppError("Quotation was updated by someone else");
    return saved;
  }

  async notifyCustomer(id: string, user: AuthUser, input: { expectedVersion: number; message?: string }) {
    const current = await this.quotations.getById(id, user);
    if (current.version !== input.expectedVersion) throw new ConflictAppError("Quotation was updated by someone else");
    const revision = latestPublishedRevision(current);
    if (!revision) throw new ValidationAppError("Genera la cotización antes de avisar al cliente.");
    if (!current.publication?.enabled) throw new ValidationAppError("Activa la liga pública antes de avisar al cliente.");
    const email = current.contact.email;
    if (!email) throw new ValidationAppError("La cotización no tiene correo del cliente.");
    const first = revision.number === 1 && !current.publication.notifiedAt;
    const subject = first
      ? `Tu cotización ${current.folio} está lista`
      : `Actualizamos tu cotización ${current.folio}`;
    const textContent = [
      `Hola ${current.contact.name},`,
      "",
      first
        ? "Preparamos tu cotización. Puedes revisarla en cualquier momento en esta liga:"
        : "Actualizamos tu cotización. Entra para revisar la versión más reciente:",
      publicQuotationUrl(current.publication.token),
      ...(input.message ? ["", input.message] : []),
      "",
      current.assignedTo ? `${current.assignedTo.name} · Zivena` : "Equipo Zivena"
    ].join("\n");
    await queueQuotationNotice({
      id: `quote:${current.id}:r${revision.number}:${randomUUID()}`,
      kind: "quote_update",
      reference: current.folio,
      recipient: email,
      subject,
      textContent
    });
    const saved = await this.repository.updateById(current, {
      publication: { ...current.publication, notifiedRevision: revision.number, notifiedAt: new Date() }
    });
    if (!saved) throw new ConflictAppError("Quotation was updated by someone else");
    return saved;
  }

  async view(token: string): Promise<PublicQuotation> {
    const quotation = await this.repository.findByPublicToken(token);
    const view = quotation && toPublicQuotation(quotation);
    if (!quotation || !view) throw new NotFoundAppError("Quotation not found");
    await this.repository.recordPublicView(quotation.id);
    return this.withGalleries(quotation, view);
  }

  async submitSelection(token: string, input: PublicSelectionDto): Promise<PublicQuotation> {
    const quotation = await this.repository.findByPublicToken(token);
    const view = quotation && toPublicQuotation(quotation);
    if (!quotation || !view) throw new NotFoundAppError("Quotation not found");
    if (input.revision !== view.revision) {
      throw new ConflictAppError("Actualizamos esta cotización. Revisa la versión más reciente antes de enviar tu selección.");
    }
    if (!view.canSelect) throw new ConflictAppError("Esta cotización ya no recibe selecciones.");

    const lines = new Map(view.lines.map(line => [line.lineId, line]));
    const chosen = new Map<string, number | undefined>();
    for (const item of input.items) {
      const line = lines.get(item.lineId);
      if (!line?.groupId) throw new ValidationAppError("Una de las opciones ya no está disponible.");
      chosen.set(item.lineId, item.quantity);
    }
    for (const group of view.groups) {
      const count = [...chosen.keys()].filter(lineId => lines.get(lineId)?.groupId === group.id).length;
      if (group.selection === "single" && count > 1) {
        throw new ValidationAppError(`En ${group.title} solo puedes elegir una opción.`);
      }
    }

    const selection: QuotationSelection = {
      id: randomUUID(),
      revision: view.revision,
      submittedAt: new Date(),
      items: [...chosen].map(([lineId, quantity]) => ({ lineId, ...(quantity && { quantity }) })),
      ...(input.comment && { comment: input.comment }),
      ...(input.contactName && { contactName: input.contactName })
    };
    if (!(await this.repository.pushSelection(quotation.id, selection, MAX_SELECTIONS))) {
      throw new NotFoundAppError("Quotation not found");
    }

    const summary = view.groups.map(group => {
      const names = selection.items
        .filter(item => lines.get(item.lineId)?.groupId === group.id)
        .map(item => `${lines.get(item.lineId)!.name}${item.quantity ? ` (${item.quantity} pzas)` : ""}`);
      return `${group.title}: ${names.length ? names.join(", ") : "sin elección"}`;
    });
    await queueQuotationNotice({
      id: `quote:${quotation.id}:selection:${selection.id}`,
      kind: "quote_selection",
      reference: quotation.folio,
      recipient: quotation.assignedTo?.email ?? env.commercialAlertsEmail,
      subject: `${quotation.contact.company || quotation.contact.name} eligió opciones en ${quotation.folio}`,
      textContent: [
        `${selection.contactName || quotation.contact.name} envió su selección de la revisión ${view.revision}.`,
        "",
        ...summary,
        ...(selection.comment ? ["", `Comentario: ${selection.comment}`] : []),
        "",
        "Ábrela en el ERP para convertirla en cotización."
      ].join("\n")
    }).catch(() => console.warn(JSON.stringify({ event: "quote_selection_notice_failed", reference: quotation.folio })));

    return { ...(await this.withGalleries(quotation, view)), selection: {
      submittedAt: selection.submittedAt.toISOString(),
      items: selection.items.map(item => ({ lineId: item.lineId, quantity: item.quantity ?? null })),
      comment: selection.comment ?? null
    } };
  }
}
