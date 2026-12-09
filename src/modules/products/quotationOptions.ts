import { publicVariantId } from "./publicIdentity";
import { publicProductText } from "./publicProductText";
import { personalizationTechniques, techniqueKey, type TechniqueSource } from "./personalizationTechniques";
import type { ProductVariantOption } from "./product.types";

type CatalogOptionsSource = TechniqueSource & {
  _id: unknown;
  variants?: { magentoProductId: string; options?: ProductVariantOption[] }[];
};

export const quotationOptionsProjection = {
  id: 1, sku: 1, name: 1, publicName: 1, additionalAttributes: 1, "specifications.attributes": 1,
  "variants.magentoProductId": 1, "variants.options": 1
};

const isColor = (value: string) => /^(?:colou?rs?|colores)$/.test(techniqueKey(value));
const usable = (value: string) => !/^(?:[-–—]*|n\s*\/\s*[ad]|no aplica|no especificad[oa]|sin (?:informaci[oó]n|datos|especificar)|por (?:definir|confirmar))$/i.test(value);

export function catalogVariantLabel(
  product: TechniqueSource, options?: Pick<ProductVariantOption, "value">[]
): string {
  return (options ?? []).map(option => publicProductText(option.value, product)).filter(Boolean).join(" / ");
}

export function quotationOptions(product: CatalogOptionsSource) {
  const variants = (product.variants ?? []).flatMap(variant => {
    const options = (variant.options ?? []).map(option => ({
      isColor: isColor(option.attributeCode) || isColor(option.attribute),
      attribute: option.attribute,
      code: option.attributeCode,
      value: publicProductText(option.value, product)
    })).filter(option => usable(option.value));
    if (!options.length) return [];

    const color = options.find(option => option.isColor)?.value;
    const other = options.filter(option => !option.isColor);
    const fields = other.map(option => {
      const codes = [option.code, option.attribute].map(techniqueKey);
      if (codes.some(code => /^(?:u_)?(?:talla|size)$/.test(code))) return "Talla";
      if (codes.some(code => /^(?:capacidad|capacity|capacite|volumen|volume)\b/.test(code))) return "Capacidad";
      return option.attribute || "Variante";
    });
    return [{
      id: publicVariantId(product._id, variant.magentoProductId),
      label: catalogVariantLabel(product, variant.options),
      color,
      detail: other.map(option => option.value).join(" / "),
      fields: [...new Set(fields)]
    }];
  });
  const declaredColors = [...(product.additionalAttributes ?? []), ...(product.specifications ?? []).flatMap(group => group.attributes ?? [])]
    .filter(attribute => isColor(attribute.name))
    .map(attribute => publicProductText(attribute.value, product))
    .filter(usable);
  const colors = new Map(declaredColors.map(value => [techniqueKey(value), value]));
  const declaredColor = colors.size === 1 ? [...colors.values()][0] : undefined;
  const fixedColor = !variants.some(variant => variant.color) && declaredColor && !/[,;/|\r\n]/.test(declaredColor) ? declaredColor : undefined;

  return { variants, fixedColor, techniques: personalizationTechniques(product) };
}
