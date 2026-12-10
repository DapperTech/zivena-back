/**
 * Client for the distributor site of Enlaces Publicitarios. The supplier has no public API, so this
 * uses the same JSON endpoints its product page calls. Only the product price needs a signed-in
 * session: anonymous requests receive the public price (`tipo: 0`), distributors get `tipo: 1`.
 */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type EnlacesCredentials = { user?: string; password?: string };

export type EnlacesProductPrice = {
  /** Unit price before tax and before the minimum-order charge. */
  listUnitPrice: number;
  /** Minimum-order charge ("regla de negocio") for the whole quantity, before tax. */
  minimumCharge: number;
  /** Unit price with tax as the supplier's quote screen shows it, minimum charge included. */
  unitPriceWithTax: number;
  nextBreak: number | null;
  distributor: boolean;
};

export type EnlacesTechnique = { id: string; name: string; maxColors: number; maxPositions: number };

export type EnlacesPrintingCost = {
  /** Printing cost per piece before tax (all colors and positions). */
  unitCost: number;
  /** One-time plate cost for the whole quantity, before tax. */
  clicheCost: number;
  nextBreak: number | null;
};

export type EnlacesStock = { color: string; available: number | null }[];

export class EnlacesError extends Error {
  constructor(message: string, readonly code: "AUTH" | "NOT_FOUND" | "UPSTREAM" | "CONFIG") {
    super(message);
    this.name = "EnlacesError";
  }
}

const number = (value: unknown): number => {
  const parsed = typeof value === "number" ? value : Number(String(value ?? "").replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : 0;
};

const breakOrNull = (value: unknown) => {
  const parsed = number(value);
  // The supplier reports 1,000,000 when there is no further price break.
  return parsed > 0 && parsed < 1_000_000 ? parsed : null;
};

export class EnlacesClient {
  private cookies = new Map<string, string>();
  private signedIn = false;
  private signingIn: Promise<void> | null = null;

  constructor(
    private readonly credentials: EnlacesCredentials,
    private readonly fetchImpl: FetchLike = fetch,
    private readonly baseUrl = "https://enlacespublicitarios.com.mx",
    private readonly timeoutMs = 20_000
  ) {}

  get configured() {
    return Boolean(this.credentials.user && this.credentials.password);
  }

  /** Enlaces product id from a product page URL such as /productos/boligrafo-1103.html. */
  static idFromUrl(url: string | undefined | null): string | null {
    if (!url) return null;
    try {
      const parsed = new URL(url);
      if (!/(^|\.)enlacespublicitarios\.com\.mx$/i.test(parsed.hostname)) return null;
      return parsed.pathname.match(/-(\d+)\.html$/)?.[1] ?? null;
    } catch {
      return null;
    }
  }

  static isEnlacesUrl(url: string | undefined | null) {
    try {
      return Boolean(url && /(^|\.)enlacespublicitarios\.com\.mx$/i.test(new URL(url).hostname));
    } catch {
      return false;
    }
  }

  /** Comparable form of a SKU: "HL 080", "HL-080" and "hl080-" all become "HL080". */
  static skuKey(value: string) {
    return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  }

  /**
   * Finds the Enlaces id of a SKU. Enlaces ends each label with the SKU, so an exact match compares
   * the last words of the label. With `exactOnly`, a single loose result is not accepted.
   */
  async findProductId(sku: string, options: { exactOnly?: boolean } = {}): Promise<string | null> {
    const term = sku.trim().replace(/^[-\s]+|[-\s]+$/g, "");
    const wanted = EnlacesClient.skuKey(term);
    if (wanted.length < 3) return null;
    const results = await this.json<Array<{ id?: string; label?: string }>>(
      `/site/productosajax?term=${encodeURIComponent(term)}`, {}, false);
    if (!Array.isArray(results)) return null;
    const endsWithSku = (label: string) => {
      const words = label.trim().split(/\s+/);
      for (let count = 1; count <= Math.min(3, words.length); count++) {
        if (EnlacesClient.skuKey(words.slice(-count).join(" ")) === wanted) return true;
      }
      return false;
    };
    const exact = results.filter(item => item.id && endsWithSku(String(item.label ?? "")));
    if (exact.length === 1) return String(exact[0].id);
    if (options.exactOnly) return null;
    return results.length === 1 && results[0].id ? String(results[0].id) : null;
  }

  async productPrice(productId: string, quantity: number): Promise<EnlacesProductPrice> {
    if (!this.configured) throw new EnlacesError("Faltan las credenciales de Enlaces (ENLACES_USER y ENLACES_PASSWORD).", "CONFIG");
    await this.ensureSession();
    let data = await this.price(productId, quantity);
    if (data.tipo !== 1) {
      // The session expired: sign in again once before giving up.
      this.signedIn = false;
      await this.ensureSession();
      data = await this.price(productId, quantity);
      if (data.tipo !== 1) throw new EnlacesError("Enlaces no reconoce la sesión de distribuidor. Revisa el usuario y la contraseña.", "AUTH");
    }
    return {
      listUnitPrice: number(data.precioVenta),
      minimumCharge: number(data.regla),
      unitPriceWithTax: number(data.precioUnitarioIva),
      nextBreak: breakOrNull(data.siguienteEscala),
      distributor: true
    };
  }

  async techniques(productId: string): Promise<EnlacesTechnique[]> {
    const data = await this.json<{ requestresult?: string; tecnicas?: Array<Record<string, unknown>> }>(
      `/productos/TecnicasImpresion?id=${encodeURIComponent(productId)}`, {}, false);
    if (data.requestresult !== "ok" || !Array.isArray(data.tecnicas)) return [];
    return data.tecnicas.map(item => ({
      id: String(item.id_tecnica),
      name: String(item.nombre ?? "").trim(),
      maxColors: Math.max(1, number(item.cantidad_tintas)),
      maxPositions: Math.max(1, number(item.cantidad_posiciones))
    })).filter(item => item.id && item.name);
  }

  async printingCost(input: { techniqueId: string; quantity: number; colors: number; positions: number }): Promise<EnlacesPrintingCost> {
    const data = await this.json<Record<string, unknown>>("/site/obtenercostos", {
      method: "POST",
      body: new URLSearchParams({
        id_tecnica: input.techniqueId,
        cantidad: String(input.quantity),
        posiciones: String(input.positions),
        cantidad_tintas: String(input.colors),
        personalizado: "0"
      })
    }, false);
    if (data.requestresult !== "ok" || data.real_n === undefined) {
      throw new EnlacesError(String(data.message ?? "Enlaces no devolvió el costo de impresión."), "UPSTREAM");
    }
    return { unitCost: number(data.real_n), clicheCost: number(data.costoCliche), nextBreak: breakOrNull(data.siguienteEscala) };
  }

  async stock(productId: string): Promise<EnlacesStock> {
    const data = await this.json<{ requestresult?: string; almacenes?: Array<{ color?: string; almacen?: { total?: unknown } }> }>(
      `/WebService/productos?idProducto=${encodeURIComponent(productId)}`, {}, false);
    if (data.requestresult !== "ok" || !Array.isArray(data.almacenes)) return [];
    return data.almacenes
      .filter(item => item.color && item.color !== "POR DEFINIR")
      .map(item => ({ color: String(item.color), available: item.almacen?.total === undefined ? null : number(item.almacen.total) }));
  }

  private price(productId: string, quantity: number) {
    return this.json<{ requestresult?: string; precioVenta?: unknown; regla?: unknown; precioUnitarioIva?: unknown; siguienteEscala?: unknown; tipo?: number }>(
      `/productos/precios?id_producto=${encodeURIComponent(productId)}&cantidad=${quantity}`, {}, true
    ).then(data => {
      if (data.requestresult !== "ok") throw new EnlacesError("Enlaces no encontró el precio de este producto.", "NOT_FOUND");
      return data;
    });
  }

  private async ensureSession() {
    if (this.signedIn) return;
    this.signingIn ??= this.signIn().finally(() => { this.signingIn = null; });
    await this.signingIn;
  }

  private async signIn() {
    this.cookies.clear();
    await this.request("/iniciarsession", {}, true);
    const response = await this.request("/site/iniciarsesionproceso", {
      method: "POST",
      body: new URLSearchParams({
        "LoginFormCliente[Usuario_Email]": this.credentials.user ?? "",
        "LoginFormCliente[Usuario_Password]": this.credentials.password ?? "",
        yt0: "ENTRAR"
      })
    }, true);
    await response.text().catch(() => "");
    // Success is confirmed by the first price answering as distributor (`tipo: 1`).
    this.signedIn = true;
  }

  private async json<T>(path: string, init: RequestInit, withSession: boolean): Promise<T> {
    const response = await this.request(path, init, withSession);
    const text = await response.text();
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new EnlacesError("Enlaces respondió en un formato inesperado.", "UPSTREAM");
    }
  }

  private async request(path: string, init: RequestInit, withSession: boolean, attempt = 0): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("X-Requested-With", "XMLHttpRequest");
    headers.set("Accept", "application/json, text/javascript, */*; q=0.01");
    if (init.body instanceof URLSearchParams) headers.set("Content-Type", "application/x-www-form-urlencoded; charset=UTF-8");
    if (withSession && this.cookies.size) {
      headers.set("Cookie", [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "));
    }
    let response: Response;
    try {
      response = await this.fetchImpl(this.baseUrl + path, {
        ...init,
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs)
      });
    } catch (error) {
      if (attempt === 0) return this.request(path, init, withSession, 1);
      throw new EnlacesError(`No se pudo conectar con Enlaces (${(error as Error).message}).`, "UPSTREAM");
    }
    if (withSession) this.storeCookies(response);
    if (response.status >= 500 && attempt === 0) return this.request(path, init, withSession, 1);
    if (response.status >= 400) throw new EnlacesError(`Enlaces respondió ${response.status}.`, "UPSTREAM");
    return response;
  }

  private storeCookies(response: Response) {
    const headers = response.headers as Headers & { getSetCookie?: () => string[] };
    for (const cookie of headers.getSetCookie?.() ?? []) {
      const [pair] = cookie.split(";");
      const index = pair.indexOf("=");
      if (index > 0) this.cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
    }
  }
}
