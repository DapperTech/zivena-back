import { techniqueNeedsArtwork } from "../artwork/requirements";
import { publicProductText } from "./publicProductText";
import type { ProductAttribute } from "./product.types";

export type TechniqueSource = {
  name: string;
  sku: string;
  publicName?: string;
  additionalAttributes?: ProductAttribute[];
  specifications?: { attributes?: ProductAttribute[] }[];
};

export const techniqueKey = (value: string) =>
  value.normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " ").trim().toLowerCase();

const attributeName = /^tecnicas?(?: de (?:impresion|personalizacion|marcado|marcaje))?$/;
const unknown = /^(?:[-–—]+|ningun[oa]|no (?:disponible|especificad[oa])|sin (?:datos|informacion|especificar)|por (?:definir|confirmar))$/;

// The old storefront copied the first matching public attribute into a cart line, even for a list.
export function legacyCartTechnique(product: TechniqueSource): string | undefined {
  const attribute = product.additionalAttributes?.find(({ name }) =>
    /^t[eé]cnica(?: de (?:impresi[oó]n|personalizaci[oó]n|marcado))?$/i.test(publicProductText(name, product)));
  return attribute && publicProductText(attribute.value, product).slice(0, 140).trim();
}

// Both suppliers publish alternatives in attributes. Keep method, finish and target component together.
export function personalizationTechniques(product: TechniqueSource): string[] {
  const choices = new Map<string, string>();
  const attributes = [...(product.additionalAttributes ?? []), ...(product.specifications ?? []).flatMap(s => s.attributes ?? [])];
  for (const attribute of attributes) {
    if (!attributeName.test(techniqueKey(attribute.name))) continue;
    const entries = attribute.value.replace(/<br\s*\/?>/gi, "\n").split(/[\r\n]+/);
    for (const entry of entries) {
      const text = publicProductText(entry, product).replace(/\b(?:n\s*\/\s*[ad]|s\s*\/\s*[di])\b/gi, "");
      // A comma or slash between digits belongs to a measurement (e.g. 8,5 or 1/2).
      for (const part of text.split(/[;|]|(?<!\d)[,/]|[,/](?!\d)/u)) {
        const label = part.trim();
        const key = techniqueKey(label);
        if (label.length <= 140 && techniqueNeedsArtwork(label) && !unknown.test(key) && !choices.has(key)) choices.set(key, label);
      }
    }
  }
  return [...choices.values()];
}
