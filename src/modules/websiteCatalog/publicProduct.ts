import { publicVariantId } from "../products/publicIdentity";
import { publicProductText } from "../products/publicProductText";
import { personalizationTechniques } from "../products/personalizationTechniques";
import { ProductEntity, ProductImage } from "../products/product.types";

type WebsiteFields = Pick<ProductEntity, "name" | "sku" | "publicSku" | "publicName" | "publicSlug" |
  "categoryIds" | "subcategoryIds" | "isHot" | "featured" | "availability" | "images">;

const imageHosts = new Set(["www.promoopcion.com", ...(process.env.PUBLIC_CATALOG_IMAGE_HOSTS ?? "")
  .split(",").map(host => host.trim().toLowerCase()).filter(Boolean)]);

export function* catalogPhotoSources(image: ProductImage | undefined, thumbnail = false) {
  const choices = thumbnail ? [image?.thumbnailUrl, image?.mediaUrl, image?.originalUrl, image?.url]
    : [image?.mediaUrl, image?.originalUrl, image?.url];
  for (const value of new Set(choices)) {
    if (!value) continue;
    try {
      const url = new URL(value);
      if (url.protocol === "https:" && !url.port && !url.username && !url.password && imageHosts.has(url.hostname)) yield url;
    } catch { /* Try the next stored image URL. */ }
  }
}

const catalogPhotoSource = (image: ProductImage | undefined) => catalogPhotoSources(image).next().value;

const photo = (product: WebsiteFields, image: ProductImage | undefined, slot: string) => {
  if (!catalogPhotoSource(image)) return null;
  const url = "/api/v2/images/" + product.publicSku + "/" + slot;
  return { url, thumbnailUrl: url + "?thumbnail=1", alt: product.publicName };
};

export function publicSummary(product: WebsiteFields) {
  return {
    id: product.publicSku!, sku: product.publicSku!, name: product.publicName!, slug: product.publicSlug!,
    categoryIds: product.categoryIds, subcategoryIds: product.subcategoryIds, featured: product.featured,
    isHot: product.isHot === true,
    availability: { ...product.availability, text: publicProductText(product.availability.text, product) },
    image: photo(product, product.images?.[0], "0")
  };
}

export function publicDetail(product: Omit<ProductEntity, "databaseId"> & { _id?: unknown }) {
  const { image: _image, ...summary } = publicSummary(product);
  const text = (value: string) => publicProductText(value, product);
  const attributes = (items: ProductEntity["additionalAttributes"] = []) => items
    .filter(item => !/\b(sku|magento|proveedor|c[oó]digo|modelo|referencia)\b/i.test(item.name))
    .map(item => ({ name: text(item.name), value: text(item.value) }))
    .filter(item => item.name && item.value);
  const sources = new Map<string, NonNullable<ReturnType<typeof photo>>>();
  const imageFor = (image: ProductImage, slot: string) => {
    const source = catalogPhotoSource(image)?.href;
    if (!source) return [];
    const existing = sources.get(source);
    if (existing) return [existing];
    const mapped = photo(product, image, slot);
    if (!mapped) return [];
    sources.set(source, mapped);
    return [mapped];
  };
  return {
    ...summary,
    description: text(product.description ?? ""),
    personalizationTechniques: personalizationTechniques(product),
    images: (product.images ?? []).flatMap((image, index) => imageFor(image, String(index))),
    variants: (product.variants ?? []).map((variant, index) => ({
      id: publicVariantId(product._id, variant.magentoProductId),
      options: (variant.options ?? []).map(option => ({ attributeCode: option.attributeCode, attribute: text(option.attribute), value: text(option.value) })),
      images: (variant.images ?? []).flatMap((image, imageIndex) => imageFor(image, index + "-" + imageIndex))
    })),
    specifications: (product.specifications ?? []).map(item => ({ section: text(item.section), attributes: attributes(item.attributes) })),
    additionalAttributes: attributes(product.additionalAttributes ?? [])
  };
}
