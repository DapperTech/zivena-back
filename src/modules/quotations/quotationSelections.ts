import { ProductModel } from "../products/product.model";
import { quotationOptions, quotationOptionsProjection } from "../products/quotationOptions";
import { techniqueKey } from "../products/personalizationTechniques";
import { ValidationAppError } from "../../shared/errors/AppError";
import type { QuotationItemDto } from "./quotation.dto";

export async function resolveQuotationSelections(items: QuotationItemDto[]): Promise<QuotationItemDto[]> {
  const ids = [...new Set(items.flatMap(item => item.catalogSelection && item.productId ? [item.productId] : []))];
  const products = ids.length ? await ProductModel.find({ id: { $in: ids } }, quotationOptionsProjection).lean() : [];
  const byId = new Map(products.map(product => [product.id, product]));

  return items.map((item, index) => {
    const { catalogSelection: selection, ...line } = item;
    if (!selection) return line;
    const error = (reason: string) => new ValidationAppError(`Partida ${index + 1}: ${reason}`);
    const product = line.productId && byId.get(line.productId);
    if (!product || product.sku.toUpperCase() !== line.sku.toUpperCase()) {
      throw error("El artículo ya no coincide con el catálogo.");
    }
    const options = quotationOptions(product);
    const metadata = { ...line.metadata };
    if (selection.variant !== undefined) {
      delete metadata.variantId;
      delete metadata.variant;
      delete metadata.variantLabel;
      delete metadata.pendingColor;

      if (selection.variant === "fixed-color" && options.fixedColor) {
        metadata.variant = options.fixedColor;
      } else if (selection.variant) {
        const variant = options.variants.find(option => option.id === selection.variant);
        if (!variant) throw error("La variante no está en el catálogo de este artículo.");
        metadata.variantId = variant.id;
        metadata.variant = variant.label;
      } else if (selection.color) {
        const color = techniqueKey(selection.color);
        const variant = options.variants.find(option => option.color && techniqueKey(option.color) === color);
        if (!variant?.color) throw error("El color no está en el catálogo de este artículo.");
        metadata.pendingColor = variant.color;
      }
    }

    const chosenTechnique = selection.technique && techniqueKey(selection.technique);
    const technique = selection.technique === undefined ? line.technique
      : options.techniques.find(option => techniqueKey(option) === chosenTechnique);
    if (selection.technique && (!technique || line.requiresArtwork !== true)) {
      throw error("Elige una técnica del catálogo y marca la partida con personalización.");
    }
    return { ...line, metadata, technique };
  });
}
