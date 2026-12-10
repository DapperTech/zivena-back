import test from "node:test";
import assert from "node:assert/strict";
import { EnlacesClient, type FetchLike } from "./enlaces.client";
import { matchTechnique, SupplierPricingService } from "./supplierPricing.service";
import type { QuotationEntity, QuotationItem } from "../quotations/quotation.types";

const user = { uid: "admin", roles: ["admin"], email: "ventas@example.test", name: "Ana" };

// Answers recorded from enlacespublicitarios.com.mx for BL-088 (id 1103) on 2026-12-09.
const recorded = {
  publicPrice: { requestresult: "ok", precioVenta: 8.8, regla: "150.00", precioUnitarioIva: 11.948, siguienteEscala: 250, tipo: 0 },
  distributorPrice: { requestresult: "ok", precioVenta: 7.02, regla: "150.00", precioUnitarioIva: 9.8832, siguienteEscala: 1000000, tipo: 1 },
  techniques: { requestresult: "ok", message: "Datos encontrados", tecnicas: [{ id: "2410", id_tecnica: "1", nombre: "TAMPOGRAFIA", cantidad_posiciones: "2", cantidad_tintas: "2" }] },
  printing: { requestresult: "ok", precio: "9.50", total: "950.00", precio_n: 9.5, total_n: 950, cantidad: "100.00", cargo: "0.00", real: "9.50", real_n: 9.5, costoCliche: 0, siguienteEscala: 272 },
  stock: {
    requestresult: "ok",
    almacenes: [
      { color: "NEGRO", almacen: { total: 12893 } },
      { color: "VERDE", almacen: { total: 15770 } },
      { color: "POR DEFINIR", almacen: { total: 1000000 } }
    ]
  }
};

const fakeEnlaces = (options: { acceptLogin?: boolean } = {}) => {
  const calls: Array<{ url: string; body?: string; cookie?: string | null }> = [];
  let session = false;
  const fetchImpl: FetchLike = async (input, init) => {
    const url = new URL(input);
    const cookie = new Headers(init?.headers).get("Cookie");
    const body = init?.body ? String(init.body) : undefined;
    calls.push({ url: url.pathname + url.search, body, cookie });
    const json = (data: unknown, headers: Record<string, string> = {}) =>
      new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "text/html", ...headers } });
    switch (url.pathname) {
      case "/iniciarsession":
        return new Response("<html></html>", { headers: { "Set-Cookie": "PHPSESSID=abc; path=/" } });
      case "/site/iniciarsesionproceso":
        session = options.acceptLogin !== false && cookie === "PHPSESSID=abc" && Boolean(body?.includes("Usuario_Password"));
        return new Response("", { status: 302, headers: { Location: "/" } });
      case "/productos/precios":
        return json(session && cookie === "PHPSESSID=abc" ? recorded.distributorPrice : recorded.publicPrice);
      case "/productos/TecnicasImpresion":
        return json(recorded.techniques);
      case "/site/obtenercostos":
        return json(recorded.printing);
      case "/WebService/productos":
        return json(recorded.stock);
      case "/site/productosajax": {
        const term = url.searchParams.get("term") ?? "";
        if (/^HL[ -]?080$/i.test(term)) return json([{ id: "2040", value: "LIBRETA DUNYA", label: "LIBRETA DUNYA HL 080" }, { id: "9", value: "LIBRETA", label: "LIBRETA HL 0801" }]);
        if (/^HL 9/i.test(term)) return json([{ id: "77", value: "LIBRETA PARECIDA", label: "LIBRETA PARECIDA HL 9999" }]);
        return json(/BL-?088/i.test(term) ? [{ id: "1103", value: "BOLIGRAFO PORTA CELULAR Y TOUCH", label: "BOLIGRAFO PORTA CELULAR Y TOUCH BL-088" }] : []);
      }
      default:
        return new Response("not found", { status: 404 });
    }
  };
  return { calls, fetchImpl };
};

const line = (overrides: Partial<QuotationItem> = {}): QuotationItem => ({
  lineId: "l1", productId: "p1", sku: "BL-088", name: "Bolígrafo", quantity: 100, unitPrice: 0, totalPrice: 0,
  technique: "Tampografía", requiresArtwork: true, metadata: { variant: "Negro" }, ...overrides
});

const quotation = (products: QuotationItem[]) => ({
  id: "q1", products, groups: [], version: 3
}) as unknown as QuotationEntity;

const service = (products: QuotationItem[], fake = fakeEnlaces(), credentials = { user: "distribuidor@example.test", password: "secreto" }) => {
  const client = new EnlacesClient(credentials, fake.fetchImpl);
  return new SupplierPricingService(
    { getById: async () => quotation(products) },
    client,
    async ids => ids.map(id => id === "p1"
      ? { id, sku: "BL-088", url: "https://enlacespublicitarios.com.mx/productos/boligrafo-porta-celular-y-touch-1103.html" }
      : id === "p3"
        ? { id, sku: "HL 080", url: "https://www.promoopcion.com/hl-080.html" }
        : id === "p4"
          ? { id, sku: "HL 9061", url: "https://www.promoopcion.com/hl-9061.html" }
          : { id, sku: "PO-1", url: "https://www.promoopcion.com/po-1.html" }),
    () => new Date("2026-12-10T12:00:00Z")
  );
};

test("reads the Enlaces product id from its product page", () => {
  assert.equal(EnlacesClient.idFromUrl("https://enlacespublicitarios.com.mx/productos/boligrafo-porta-celular-y-touch-1103.html"), "1103");
  assert.equal(EnlacesClient.idFromUrl("https://www.promoopcion.com/x-1103.html"), null);
  assert.equal(EnlacesClient.idFromUrl("no es url"), null);
});

test("matches the line technique to the supplier technique", () => {
  const options = [
    { id: "1", name: "TAMPOGRAFIA", maxColors: 2, maxPositions: 2 },
    { id: "22", name: "9 SERIGRAFIA TEXTIL PROMOCIONALES", maxColors: 4, maxPositions: 2 }
  ];
  assert.equal(matchTechnique("Tampografía", options)?.id, "1");
  assert.equal(matchTechnique("Serigrafía a una tinta", options)?.id, "22");
  assert.equal(matchTechnique("Grabado láser", options), null);
  assert.equal(matchTechnique("Grabado láser", [options[0]])?.id, "1");
  assert.equal(matchTechnique(undefined, options), null);
});

test("prices product and printing as the supplier quote screen does", async () => {
  const fake = fakeEnlaces();
  const result = await service([line()], fake).lookup("q1", {}, user);
  const [priced] = result.lines;

  assert.equal(priced.status, "priced");
  assert.equal(priced.reference, "1103");
  // (7.02 × 100 + 150) / 100 = 8.52 before tax; the site shows 9.88 with tax.
  assert.equal(priced.product?.unitCost, 8.52);
  assert.equal(Math.round(priced.product!.unitCost * 1.16 * 100) / 100, 9.88);
  // 9.50 before tax; the site shows 11.02 with tax.
  assert.equal(priced.printing?.unitCost, 9.5);
  assert.equal(priced.printing?.techniqueName, "TAMPOGRAFIA");
  assert.equal(priced.unitCost, 18.02);
  assert.equal(Math.round(priced.unitCost! * 1.16 * 100) / 100, 20.9);
  assert.equal(priced.suggestedUnitPrice, 24.33);
  assert.deepEqual(priced.stock, { color: "NEGRO", available: 12893 });
  assert.equal(priced.pricing?.source, "enlaces");
  assert.equal(priced.pricing?.quantity, 100);
  assert.deepEqual(result.summary, { total: 1, priced: 1, partial: 0, unsupported: 0, failed: 0 });

  const login = fake.calls.find(call => call.url === "/site/iniciarsesionproceso");
  assert.match(login?.body ?? "", /LoginFormCliente%5BUsuario_Email%5D=distribuidor%40example.test/);
  assert.equal(fake.calls.find(call => call.url.startsWith("/productos/precios"))?.cookie, "PHPSESSID=abc");
});

test("never applies the public price when the distributor session fails", async () => {
  const result = await service([line()], fakeEnlaces({ acceptLogin: false })).lookup("q1", {}, user);
  assert.equal(result.lines[0].status, "error");
  assert.match(result.lines[0].message ?? "", /sesión de distribuidor/);
  assert.equal(result.lines[0].pricing, undefined);
});

test("asks for credentials instead of signing in without them", async () => {
  const fake = fakeEnlaces();
  const result = await service([line()], fake, { user: "", password: "" }).lookup("q1", {}, user);
  assert.equal(result.lines[0].status, "error");
  assert.match(result.lines[0].message ?? "", /ENLACES_USER/);
  assert.equal(fake.calls.some(call => call.url === "/site/iniciarsesionproceso"), false);
});

test("leaves other suppliers for manual pricing and honours line options", async () => {
  const result = await service([
    line(),
    line({ lineId: "l2", productId: "p2", sku: "PO-1" }),
    line({ lineId: "l3", technique: undefined, requiresArtwork: false })
  ]).lookup("q1", { lines: [{ lineId: "l1", techniqueId: null }, { lineId: "l2" }, { lineId: "l3" }], markupPercent: 50 }, user);

  assert.equal(result.lines[0].status, "priced");
  assert.equal(result.lines[0].printing, null);
  assert.equal(result.lines[0].unitCost, 8.52);
  assert.equal(result.lines[0].suggestedUnitPrice, 12.78);
  assert.equal(result.lines[1].status, "unsupported");
  assert.equal(result.lines[2].printing, null);
  assert.equal(result.summary.unsupported, 1);
});

test("marks a line partial when the technique cannot be matched", async () => {
  const fake = fakeEnlaces();
  const client = new EnlacesClient({ user: "u", password: "p" }, fake.fetchImpl);
  client.techniques = async () => [
    { id: "1", name: "TAMPOGRAFIA", maxColors: 2, maxPositions: 2 },
    { id: "7", name: "GRABADO LASER", maxColors: 1, maxPositions: 1 }
  ];
  const pricing = new SupplierPricingService({ getById: async () => quotation([line({ technique: "Bordado" })]) }, client,
    async ids => ids.map(id => ({ id, sku: "BL-088", url: "https://enlacespublicitarios.com.mx/productos/x-1103.html" })));
  const [partial] = (await pricing.lookup("q1", {}, user)).lines;
  assert.equal(partial.status, "partial");
  assert.equal(partial.techniques.length, 2);
  assert.match(partial.message ?? "", /Elige la técnica/);
});

test("prices another quantity when the seller tries one before changing the line", async () => {
  const fake = fakeEnlaces();
  const [priced] = (await service([line()], fake).lookup("q1", { lines: [{ lineId: "l1", quantity: 250 }] }, user)).lines;
  assert.equal(priced.quantity, 250);
  assert.equal(priced.pricing?.quantity, 250);
  assert.ok(fake.calls.some(call => call.url.includes("cantidad=250")));
  assert.ok(fake.calls.some(call => call.body?.includes("cantidad=250")));
});

test("prices other suppliers' products through Enlaces when the exact SKU is there", async () => {
  const fake = fakeEnlaces();
  const result = await service([
    line({ lineId: "a", productId: "p3", sku: "HL 080", technique: undefined, requiresArtwork: false }),
    line({ lineId: "b", productId: "p4", sku: "HL 9061", technique: undefined, requiresArtwork: false })
  ], fake).lookup("q1", {}, user);

  assert.equal(result.lines[0].status, "priced");
  assert.equal(result.lines[0].reference, "2040");
  assert.match(result.lines[0].message ?? "", /Mismo SKU encontrado en Enlaces/);
  // A loose single result is not trusted for another supplier's product.
  assert.equal(result.lines[1].status, "unsupported");
});

test("compares SKUs ignoring spaces, hyphens and a trailing hyphen", async () => {
  const fake = fakeEnlaces();
  const client = new EnlacesClient({ user: "u", password: "p" }, fake.fetchImpl);
  assert.equal(await client.findProductId("HL-080", { exactOnly: true }), "2040");
  assert.equal(await client.findProductId("BL-088-", { exactOnly: true }), "1103");
  assert.equal(await client.findProductId("HL 9061", { exactOnly: true }), null);
  assert.equal(EnlacesClient.skuKey("851091-"), "851091");
});
