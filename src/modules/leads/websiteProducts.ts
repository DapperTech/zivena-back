import { ValidationAppError } from "../../shared/errors/AppError";
import { ProductModel } from "../products/product.model";
import { publicSkuPattern, publicVariantId } from "../products/publicIdentity";
import { publicProductText } from "../products/publicProductText";
import { legacyCartTechnique, personalizationTechniques, techniqueKey, type TechniqueSource } from "../products/personalizationTechniques";
import { techniqueNeedsArtwork } from "../artwork/requirements";
import { ProductVisibilityModel } from "../productVisibility/productVisibility.model";
import { WebsiteLeadDto } from "./lead.dto";

type WebsiteItem = WebsiteLeadDto["products"][number];
type ResolvedWebsiteItem = WebsiteItem & { publicName?: string; publicSku?: string; variantLabel?: string };
export type ResolvedWebsiteLead = Omit<WebsiteLeadDto, "products"> & { products: ResolvedWebsiteItem[] };

function resolvePersonalization(item: WebsiteItem, product: TechniqueSource, line: number) {
  const choices = personalizationTechniques(product);
  const selected = item.technique?.trim();
  if (item.requiresArtwork === false || (item.requiresArtwork === undefined && selected && !techniqueNeedsArtwork(selected))) {
    return { requiresArtwork: false };
  }
  if (selected) {
    const technique = choices.find(choice => techniqueKey(choice) === techniqueKey(selected));
    if (technique) return { requiresArtwork: true, technique };
    if (item.requiresArtwork === undefined && selected === legacyCartTechnique(product)) return { websiteArtworkPending: true };
    throw new ValidationAppError(`La técnica elegida en la partida ${line} no está disponible para este artículo.`);
  }
  if (item.requiresArtwork && choices.length > 1) {
    throw new ValidationAppError(`Selecciona una técnica de personalización para la partida ${line}.`);
  }
  return { requiresArtwork: item.requiresArtwork, technique: item.requiresArtwork ? choices[0] : undefined };
}

export async function resolveWebsiteProducts(items: WebsiteItem[]): Promise<ResolvedWebsiteItem[]> {
  const references = items.map(item => item.productId || item.sku);
  const publicSkus = references.map(value => value.toUpperCase()).filter(value => publicSkuPattern.test(value));
  const ids = items.flatMap(item => item.productId && !publicSkuPattern.test(item.productId.toUpperCase()) ? [item.productId] : []);
  const legacySkus = items.flatMap(item => !item.productId && !publicSkuPattern.test(item.sku.toUpperCase()) ? [item.sku.toUpperCase()] : []);
  const hidden = await ProductVisibilityModel.distinct("sku", { isVisible: false });
  const products = await ProductModel.find({
    sku: { $nin: hidden },
    $or: [{ publicSku: { $in: publicSkus } }, { id: { $in: ids } }, { sku: { $in: legacySkus } }]
  }, { id: 1, sku: 1, name: 1, publicSku: 1, publicName: 1, images: { $slice: 1 },
    "variants.magentoProductId": 1, "variants.options": 1, additionalAttributes: 1, "specifications.attributes": 1 }).lean();
  return items.map((item, index) => {
    const reference = references[index];
    const upper = reference.toUpperCase();
    const matches = products.filter(product => publicSkuPattern.test(upper) ? product.publicSku === upper
      : item.productId ? product.id === reference : product.sku.toUpperCase() === upper);
    if (matches.length !== 1) throw new ValidationAppError("One or more catalog products are unavailable");
    const product = matches[0];
    const variantOptions = (product.variants ?? []).map(variant => ({
      id: publicVariantId(product._id, variant.magentoProductId),
      label: (variant.options ?? []).map(option => publicProductText(option.value, product)).filter(Boolean).join(" / ")
    }));
    const legacyLabel = item.name.match(/\(([^()]+)\)$/)?.[1];
    const variant = item.variantId ? variantOptions.find(option => option.id === item.variantId)
      : legacyLabel && variantOptions.find(option => option.label === legacyLabel);
    if (item.variantId && !variant) throw new ValidationAppError("One or more catalog variants are unavailable");
    return {
      productId: product.id, sku: product.sku, name: product.name, publicSku: product.publicSku, publicName: product.publicName,
      quantity: item.quantity, ...resolvePersonalization(item, product, index + 1), imageUrl: product.images[0]?.originalUrl,
      ...(variant && variant.label ? { variant: variant.label, variantLabel: variant.label, variantId: variant.id } : {})
    };
  });
}
