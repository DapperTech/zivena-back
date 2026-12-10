import { env } from "../../config/env";
import type { AuthUser } from "../../shared/auth/types";
import { ProductModel } from "../products/product.model";
import { techniqueKey } from "../products/personalizationTechniques";
import type { QuotationService } from "../quotations/quotation.service";
import type { QuotationItem, QuotationItemPricing } from "../quotations/quotation.types";
import { EnlacesClient, EnlacesError, type EnlacesTechnique } from "./enlaces.client";

export type SupplierLineOptions = {
  lineId: string;
  /** Enlaces technique id; null prices the product without printing. */
  techniqueId?: string | null;
  colors?: number;
  positions?: number;
  /** Quantity to price instead of the saved one, to compare price breaks before changing the line. */
  quantity?: number;
};

export type SupplierPriceRequest = { lines?: SupplierLineOptions[]; markupPercent?: number };

export type SupplierLineStatus = "priced" | "partial" | "unsupported" | "error";

export type SupplierLineResult = {
  lineId: string;
  sku: string;
  name: string;
  quantity: number;
  status: SupplierLineStatus;
  message?: string;
  supplier?: "enlaces";
  reference?: string;
  product?: { listUnitPrice: number; minimumCharge: number; unitCost: number; nextBreak: number | null };
  printing?: {
    techniqueId: string;
    techniqueName: string;
    colors: number;
    positions: number;
    unitCost: number;
    clicheCost: number;
    nextBreak: number | null;
  } | null;
  techniques: EnlacesTechnique[];
  stock?: { color: string; available: number | null } | null;
  /** Cost per piece before tax: product, prorated minimum charge, printing and plates. */
  unitCost?: number;
  suggestedUnitPrice?: number;
  fetchedAt: string;
  /** Ready to store in products[].pricing of the quotation. Internal only. */
  pricing?: QuotationItemPricing;
};

export type SupplierPriceResponse = {
  markupPercent: number;
  summary: { total: number; priced: number; partial: number; unsupported: number; failed: number };
  lines: SupplierLineResult[];
};

type ProductRef = { id: string; sku: string; url?: string; source?: { url?: string } };

const round = (value: number, digits: number) => Math.round((value + Number.EPSILON) * 10 ** digits) / 10 ** digits;
const CACHE_MS = 6 * 60 * 60 * 1000;
const CONCURRENCY = 2;

const significantWords = (value: string) =>
  new Set(techniqueKey(value).replace(/[^a-z0-9ñ ]/g, " ").split(" ").filter(word => word.length >= 5 && !/^\d+$/.test(word)));

/** Picks the supplier technique that matches the technique typed on the quotation line. */
export function matchTechnique(technique: string | undefined, options: EnlacesTechnique[]): EnlacesTechnique | null {
  if (!options.length) return null;
  if (!technique?.trim()) return null;
  const wanted = significantWords(technique);
  const scored = options
    .map(option => ({ option, score: [...significantWords(option.name)].filter(word => wanted.has(word)).length }))
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score);
  if (scored.length && (scored.length === 1 || scored[0].score > scored[1].score)) return scored[0].option;
  return options.length === 1 ? options[0] : null;
}

const colorOf = (item: QuotationItem) => {
  const metadata = item.metadata ?? {};
  const value = metadata.variant ?? metadata.pendingColor ?? metadata.color;
  return typeof value === "string" && value.trim() ? value : null;
};

export class SupplierPricingService {
  private readonly cache = new Map<string, { at: number; value: Promise<unknown> }>();

  constructor(
    private readonly quotations: Pick<QuotationService, "getById">,
    private readonly enlaces = new EnlacesClient({ user: env.enlacesUser, password: env.enlacesPassword }),
    private readonly findProducts: (ids: string[]) => Promise<ProductRef[]> = ids =>
      ProductModel.find({ id: { $in: ids } }, { _id: 0, id: 1, sku: 1, url: 1, "source.url": 1 }).lean() as Promise<ProductRef[]>,
    private readonly now = () => new Date()
  ) {}

  async lookup(quotationId: string, request: SupplierPriceRequest, user: AuthUser): Promise<SupplierPriceResponse> {
    const quotation = await this.quotations.getById(quotationId, user);
    const options = new Map((request.lines ?? []).map(line => [line.lineId, line]));
    const items = quotation.products.filter(item => item.lineId && (!request.lines || options.has(item.lineId)));
    const productIds = [...new Set(items.flatMap(item => item.productId ? [item.productId] : []))];
    const products = new Map((productIds.length ? await this.findProducts(productIds) : []).map(product => [product.id, product]));
    const markupPercent = request.markupPercent ?? env.supplierMarkupPercent;

    const lines: SupplierLineResult[] = new Array(items.length);
    let next = 0;
    const worker = async () => {
      while (next < items.length) {
        const index = next++;
        const item = items[index];
        lines[index] = await this.priceLine(item, item.productId ? products.get(item.productId) : undefined, options.get(item.lineId!), markupPercent);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));

    const count = (status: SupplierLineStatus) => lines.filter(line => line.status === status).length;
    return {
      markupPercent,
      summary: { total: lines.length, priced: count("priced"), partial: count("partial"), unsupported: count("unsupported"), failed: count("error") },
      lines
    };
  }

  private async priceLine(item: QuotationItem, product: ProductRef | undefined, options: SupplierLineOptions | undefined, markupPercent: number): Promise<SupplierLineResult> {
    const fetchedAt = this.now();
    const quantity = options?.quantity ?? item.quantity;
    const base: SupplierLineResult = {
      lineId: item.lineId!, sku: item.sku, name: item.name, quantity, status: "unsupported",
      techniques: [], fetchedAt: fetchedAt.toISOString()
    };
    const productUrl = product?.source?.url ?? product?.url;
    const fromEnlaces = EnlacesClient.isEnlacesUrl(productUrl) || EnlacesClient.isEnlacesUrl(product?.url);

    try {
      let reference: string | null;
      let foundBySku = false;
      if (fromEnlaces) {
        reference = EnlacesClient.idFromUrl(productUrl) ?? EnlacesClient.idFromUrl(product?.url)
          ?? await this.cached(`find:${item.sku}`, () => this.enlaces.findProductId(item.sku));
        if (!reference) return { ...base, status: "error", supplier: "enlaces", message: "No encontré este SKU en Enlaces." };
      } else {
        // Many Promo Opción items are also sold by Enlaces under the same SKU; only an exact match counts.
        const sku = product?.sku ?? item.sku;
        reference = await this.cached(`find-exact:${sku}`, () => this.enlaces.findProductId(sku, { exactOnly: true }))
          .catch(() => null);
        if (!reference) {
          return { ...base, message: product ? "No está en Enlaces; captura el precio a mano." : "La partida no está ligada a un producto del catálogo." };
        }
        foundBySku = true;
      }

      const [price, techniques, stock] = await Promise.all([
        this.cached(`price:${reference}:${quantity}`, () => this.enlaces.productPrice(reference, quantity)),
        this.cached(`techniques:${reference}`, () => this.enlaces.techniques(reference)).catch(() => []),
        this.cached(`stock:${reference}`, () => this.enlaces.stock(reference)).catch(() => [])
      ]);

      const productUnitCost = round(price.listUnitPrice + price.minimumCharge / quantity, 4);
      const wantsPrinting = options?.techniqueId !== null && (Boolean(options?.techniqueId) || Boolean(item.technique?.trim()) || item.requiresArtwork === true);
      const technique = options?.techniqueId
        ? techniques.find(option => option.id === options.techniqueId) ?? null
        : wantsPrinting ? matchTechnique(item.technique, techniques) : null;

      let printing: SupplierLineResult["printing"] = null;
      let message: string | undefined;
      if (wantsPrinting && !technique) {
        message = techniques.length ? "Elige la técnica de impresión de Enlaces para esta partida." : "Enlaces no tiene técnicas de impresión para este producto.";
      } else if (technique) {
        const colors = Math.min(Math.max(options?.colors ?? 1, 1), technique.maxColors);
        const positions = Math.min(Math.max(options?.positions ?? 1, 1), technique.maxPositions);
        try {
          const cost = await this.cached(`print:${technique.id}:${quantity}:${colors}:${positions}`,
            () => this.enlaces.printingCost({ techniqueId: technique.id, quantity, colors, positions }));
          printing = { techniqueId: technique.id, techniqueName: technique.name, colors, positions, ...cost };
        } catch (error) {
          message = `Sin costo de impresión: ${(error as Error).message}`;
        }
      }

      const printingUnitCost = printing ? round(printing.unitCost + printing.clicheCost / quantity, 4) : 0;
      const unitCost = round(productUnitCost + printingUnitCost, 4);
      const status: SupplierLineStatus = wantsPrinting && !printing ? "partial" : "priced";
      if (foundBySku) message = [message, "Mismo SKU encontrado en Enlaces."].filter(Boolean).join(" ");
      const color = colorOf(item);
      const stockLine = color
        ? stock.find(entry => techniqueKey(entry.color) === techniqueKey(color))
          ?? stock.find(entry => techniqueKey(color).includes(techniqueKey(entry.color)) || techniqueKey(entry.color).includes(techniqueKey(color)))
        : undefined;

      return {
        ...base,
        status,
        message,
        supplier: "enlaces",
        reference,
        product: { listUnitPrice: price.listUnitPrice, minimumCharge: price.minimumCharge, unitCost: productUnitCost, nextBreak: price.nextBreak },
        printing,
        techniques,
        stock: stockLine ?? null,
        unitCost,
        suggestedUnitPrice: round(unitCost * (1 + markupPercent / 100), 2),
        pricing: {
          unitCost,
          source: "enlaces",
          reference,
          updatedAt: fetchedAt,
          productUnitCost,
          printingUnitCost: printing ? printingUnitCost : null,
          minimumCharge: price.minimumCharge,
          quantity,
          technique: printing ? `${printing.techniqueName} · ${printing.colors} tinta(s) · ${printing.positions} posición(es)` : null,
          status,
          message: message ?? null
        }
      };
    } catch (error) {
      const known = error instanceof EnlacesError;
      return { ...base, status: "error", supplier: "enlaces", message: known ? error.message : "Error inesperado al consultar Enlaces." };
    }
  }

  private cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && this.now().getTime() - hit.at < CACHE_MS) return hit.value as Promise<T>;
    const value = load();
    this.cache.set(key, { at: this.now().getTime(), value });
    value.catch(() => this.cache.delete(key));
    return value;
  }
}
