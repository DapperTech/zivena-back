import type { ProductEntity } from "../products/product.types";

type FacetField = "colors" | "capacities";
type FacetOption = { value: string; label: string; count: number };
type Selection = Partial<Record<FacetField, readonly string[]>>;
type FacetSource = Pick<ProductEntity, "id" | "additionalAttributes"> & {
  specifications: Pick<ProductEntity["specifications"][number], "attributes">[];
  variants?: { options?: Pick<ProductEntity["variants"][number]["options"][number], "attributeCode" | "attribute" | "value">[] }[];
};
type Values = Record<FacetField, Set<string>>;

const fields = ["colors", "capacities"] as const;
const colors: Record<string, { label: string; words: string }> = {
  negro: { label: "Negro", words: "negro negra black" },
  blanco: { label: "Blanco", words: "blanco blanca white" },
  azul: { label: "Azul", words: "azul blue marino navy turquesa cian cyan" },
  plata: { label: "Plata", words: "plata plateado plateada silver" },
  gris: { label: "Gris", words: "gris gray grey grafito" },
  rojo: { label: "Rojo", words: "rojo roja red vino tinto borgona burdeos" },
  verde: { label: "Verde", words: "verde green olivo oliva" },
  rosa: { label: "Rosa", words: "rosa rosado rosada pink fucsia magenta" },
  naranja: { label: "Naranja", words: "naranja anaranjado anaranjada orange" },
  amarillo: { label: "Amarillo", words: "amarillo amarilla yellow mostaza" },
  morado: { label: "Morado", words: "morado morada purpura violeta lila lavanda purple violet" },
  beige: { label: "Beige", words: "beige crema marfil arena ivory" },
  cafe: { label: "Café", words: "cafe marron chocolate brown" },
  dorado: { label: "Dorado", words: "dorado dorada gold" },
  cobre: { label: "Cobre", words: "cobre copper" },
  transparente: { label: "Transparente", words: "transparente cristalino cristalina clear" },
  multicolor: { label: "Multicolor", words: "multicolor bicolor tricolor intercambiable" },
  natural: { label: "Natural", words: "natural madera bambu carton corcho kraft" },
};
const colorWords = new Map(Object.entries(colors).flatMap(([key, { words }]) => words.split(" ").map(word => [word, key])));
const normalize = (value?: string) => typeof value === "string" ? value.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase() : "";
const numberLabel = new Intl.NumberFormat("es-MX", { maximumFractionDigits: 5, useGrouping: false });

function addCapacity(values: Set<string>, value: string) {
  for (const match of value.matchAll(/(?<![\d.,-])(\d+(?:[.,]\d+)*)(?:\s*[-–]\s*\d+(?:[.,]\d+)*)?\s*(ml|mililitros?|l|lts?|litros?|(?:fl\.?\s*)?oz|onzas?(?:\s+fluidas?)?)\b/g)) {
    const [, amount, unit] = match;
    // Ranges describe an adjustable capacity, so their endpoints are not exact options.
    if (/\d\s*[-–]\s*\d/.test(match[0])) continue;
    const numeric = Number(/^\d{1,3}(,\d{3})+$/.test(amount) ? amount.replace(/,/g, "") : amount.replace(",", "."));
    if (!Number.isFinite(numeric) || numeric <= 0) continue;
    const size = unit.startsWith("l") ? numeric * 1000 : numeric;
    const key = Number(size.toFixed(5));
    if (key > 0 && key < 100_000_000) values.add(`${key}-${/^(fl|oz|onza)/.test(unit) ? "oz" : "ml"}`);
  }
}

function fieldFor(name: string): FacetField | undefined {
  const key = normalize(name).replace(/_/g, " ");
  if (/^colou?rs?$|^colores$/.test(key)) return "colors";
  if (/^(capacidad|volumen|capacity|volume)(?:\s*\((?:ml|l|oz)\))?$/.test(key)) return "capacities";
}

function valuesFor(attributes: readonly { name: string; value: string; code?: string }[]): Values {
  const result: Values = { colors: new Set(), capacities: new Set() };
  for (const attribute of attributes) {
    const field = fieldFor(attribute.code ?? "") ?? fieldFor(attribute.name);
    if (field === "capacities") {
      const unit = normalize(attribute.code).match(/\((ml|l|oz)\)$/)?.[1] ?? normalize(attribute.name).match(/\((ml|l|oz)\)$/)?.[1];
      const value = normalize(attribute.value);
      addCapacity(result.capacities, unit && /^\d+(?:[.,]\d+)*$/.test(value) ? `${value} ${unit}` : value);
    }
    if (field === "colors") {
      for (const word of normalize(attribute.value).split(/[^a-z]+/)) {
        const color = colorWords.get(word);
        if (color) result.colors.add(color);
      }
    }
  }
  return result;
}

function configurations(product: FacetSource): Values[] {
  const variants = (product.variants ?? []).map(variant => valuesFor((variant.options ?? []).map(option => ({
    name: option.attribute, value: option.value, code: option.attributeCode,
  }))));
  const attributes = valuesFor([
    ...(product.additionalAttributes ?? []),
    ...(product.specifications ?? []).flatMap(section => section.attributes ?? []),
  ]);
  if (!variants.length) return [attributes];
  const hasVariantColors = variants.some(variant => variant.colors.size > 0);
  const hasVariantCapacity = variants.some(variant => variant.capacities.size > 0);
  return variants.map(variant => ({
    colors: hasVariantColors ? variant.colors : attributes.colors,
    capacities: hasVariantCapacity ? variant.capacities : attributes.capacities,
  }));
}

function labelFor(field: FacetField, value: string): string {
  if (field === "colors") return colors[value]?.label ?? value;
  const [amount, unit] = value.split("-");
  const size = Number(amount);
  return unit === "ml" && size >= 1000 ? `${numberLabel.format(size / 1000)} L` : `${numberLabel.format(size)} ${unit}`;
}

export function collectCatalogFacets(rows: readonly FacetSource[], selection: Selection) {
  const selected = { colors: new Set(selection.colors), capacities: new Set(selection.capacities) };
  const ids: string[] = [];
  const counts = { colors: new Map<string, number>(), capacities: new Map<string, number>() };
  for (const row of rows) {
    const available: Values = { colors: new Set(), capacities: new Set() };
    let matches = false;
    for (const variant of configurations(row)) {
      const colorMatches = !selected.colors.size || [...variant.colors].some(value => selected.colors.has(value));
      const capacityMatches = !selected.capacities.size || [...variant.capacities].some(value => selected.capacities.has(value));
      matches ||= colorMatches && capacityMatches;
      if (capacityMatches) for (const value of variant.colors) available.colors.add(value);
      if (colorMatches) for (const value of variant.capacities) available.capacities.add(value);
    }
    if (matches) ids.push(row.id);
    for (const field of fields) {
      for (const value of available[field]) counts[field].set(value, (counts[field].get(value) ?? 0) + 1);
    }
  }
  const options = (field: FacetField): FacetOption[] => {
    for (const value of selected[field]) if (!counts[field].has(value)) counts[field].set(value, 0);
    return Array.from(counts[field], ([value, count]) => ({ value, label: labelFor(field, value), count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "es-MX", { numeric: true }));
  };
  return { ids, facets: { colors: options("colors"), capacities: options("capacities") } };
}
