import { createHash } from "node:crypto";
import { slugify } from "./productSlug";

export const publicSkuPattern = /^ZV-[A-F0-9]{12}$/;
export const publicVariantId = (productId: unknown, variantId: string) =>
  createHash("sha256").update(String(productId) + ":" + variantId).digest("hex").slice(0, 16);

const descriptors = [
  /\b(termo|cilindro|botella|taza|vaso|tarro|jarra|tumbler|shot tequilero|prensa francesa|cafetera)\b/,
  /\b(libreta|cuaderno|agenda|carpeta|organizador|calendario)\b/,
  /\b(bolsa|mochila|maleta|lonchera|cangurera|hielera|morral|portafolio|estuche|neceser|cartera|caja de regalo)\b/,
  /\b(gorra|sombrero|playera|camiseta|mandil|chaleco|bufanda|toalla|sudadera|camisa)\b/,
  /\b(pluma|boligrafo|lapicero|lapiz|marcador|resaltador|marcatexto|crayon)\b/,
  /\b(bocina|audifonos|auriculares|cargador|adaptador|lampara|linterna|reloj|teclado|bateria|cable|aro de luz|soporte|power bank|microfono|mouse)\b/,
  /\b(llavero|paraguas|sombrilla|ventilador|destapador|portavasos|tabla|pelota|navaja|espejo)\b/,
  /\b(memoria usb|set para vinos|set|kit|juego|porta tarjetas|licorera|refractario|dispensador|parrilla|encendedor|juguete|brazalete|pulsera|portagafete|identificador|protector|tapete|cojin|almohada)\b/,
  /\b(anti stress|antiestres|abanico|bascula|frazada|placa|pin|exhibidor|portabotellas|sacacorchos|shaker|cosmetiquera|alhajero|costurero|asador|vela|cubo|oso|pizarron|calculadora|tarjetero|chamarra|visera|trofeo|lanyard|medidor de presion|pinzas|cubierto|parasol|porta herramientas|planeador|ajedrez|domino|portaviandas|porta laptop|impermeable|pastillero|botiquin|gel antibacterial)\b/
];
const lines = ["Senda", "Brisa", "Norte", "Lumbre", "Delta", "Onda", "Cauce", "Trama", "Vela", "Solana", "Boreal", "Nexo", "Ámbar", "Risco", "Vista", "Cima"];
const models = ["Alba", "Roble", "Coral", "Marea", "Nube", "Cedro", "Faro", "Marfil", "Sierra", "Olivo", "Sauce", "Estela", "Prisma", "Lago", "Río", "Junco"];
const labels: Record<string, string> = {
  boligrafo: "bolígrafo", lapiz: "lápiz", audifonos: "audífonos", lampara: "lámpara",
  bateria: "batería", "power bank": "batería portátil", "anti stress": "antiestrés", antiestres: "antiestrés",
  bascula: "báscula", "medidor de presion": "medidor de presión", domino: "dominó",
  cojin: "cojín", crayon: "crayón", microfono: "micrófono", pizarron: "pizarrón", botiquin: "botiquín"
};
const categoryLabels: Record<string, string> = {
  cat_articulos_para_viaje: "Accesorio de viaje", cat_bar: "Accesorio de bar", cat_belleza: "Accesorio de cuidado personal",
  cat_tecnologia: "Accesorio tecnológico", cat_hogar: "Accesorio para el hogar", cat_ninos: "Artículo infantil",
  cat_oficina: "Accesorio de oficina", cat_textiles: "Accesorio textil", cat_deportes: "Accesorio deportivo",
  cat_herramientas: "Accesorio de herramientas", cat_libretas_y_carpetas: "Accesorio de papelería",
  cat_entretenimiento: "Artículo recreativo", cat_salud: "Accesorio de bienestar",
  cat_antiestres: "Antiestrés", cat_bebidas: "Accesorio para bebidas"
};
const curated: Record<string, string> = {
  prod_tmps_94: "Termo Senda",
  prod_hl_010: "Libreta Trama",
  prod_sin_216: "Bolsa Brisa",
  prod_cap_004: "Gorra Risco",
  prod_taz_050: "Taza Lumbre"
};

type IdentitySource = {
  _id: unknown; id: string; name: string; description?: string; categoryIds?: string[];
  publicName?: string; publicSku?: string; publicSlug?: string;
};

export function publicIdentity(product: IdentitySource) {
  const digest = createHash("sha256").update(String(product._id)).digest("hex");
  const publicSku = product.publicSku || `ZV-${digest.slice(0, 12).toUpperCase()}`;
  const subject = slugify(product.name).replace(/-/g, " ");
  const descriptor = descriptors.flatMap(pattern => {
    const match = pattern.exec(subject);
    return match ? [match] : [];
  }).sort((a, b) => a.index - b.index)[0]?.[0];
  const kind = descriptor ? (labels[descriptor] ?? descriptor)
    : product.categoryIds?.map(id => categoryLabels[id]).find(Boolean) ?? "Artículo promocional";
  const capacityText = /\b(termo|cilindro|botella|taza|vaso|tarro|jarra|tumbler)\b/.test(kind) ? (product.description ?? "") : "";
  const capacities = new Set([...capacityText.matchAll(/\b(\d{2,4})\s*ml\b/gi)].map(match => match[1]));
  const capacity = product.name.match(/\b(\d{2,4})\s*ml\b/i)?.[1] ?? (capacities.size === 1 ? [...capacities][0] : undefined);
  const model = `${lines[parseInt(digest[12], 16)]} ${models[parseInt(digest[13], 16)]}`;
  const publicName = product.publicName || curated[product.id] ||
    `${kind[0].toLocaleUpperCase("es")}${kind.slice(1)} ${model}${capacity ? ` ${capacity} ml` : ""}`;
  const publicSlug = product.publicSlug || slugify(`${publicName}-${publicSku}`);
  return { publicName, publicSku, publicSlug };
}
