import type { QuotationEntity } from "../quotations/quotation.types";
import { ConflictAppError, ValidationAppError } from "../../shared/errors/AppError";
import { stages, type Order, type Purchase, type Quality, type Stage } from "./operations.types";

export function approvedIssue(quotation: QuotationEntity) {
  const approval = quotation.events.filter((event) => event.status === "approved").at(-1);
  const revision = approval?.revision ?? (quotation.status === "approved" ? quotation.revision : null);
  if (!revision) throw new ConflictAppError("La cotización aún no tiene una revisión aprobada.");
  const snapshot = quotation.revisions.find((item) => item.number === revision)?.document;
  const document =
    snapshot ?? (quotation.revision === revision && quotation.status === "approved" ? quotation : null);
  if (!document?.products?.length) throw new ConflictAppError("Falta el documento aprobado de esta revisión.");
  return { revision, document };
}

export function lineQuantities(order: Pick<Order, "products" | "purchases" | "status" | "allocations">) {
  const leftWarehouse = order.status === "shipped" || order.status === "delivered";
  return order.products.map((item, lineIndex) => {
    const purchases = order.purchases.filter((purchase) => purchase.lineIndex === lineIndex);
    const purchased = purchases.reduce((sum, entry) => sum + entry.quantity, 0);
    const received = purchases.reduce((sum, entry) => sum + entry.received, 0);
    const allocated = (order.allocations ?? [])
      .filter((row) => row.lineIndex === lineIndex)
      .reduce((sum, row) => sum + row.quantity, 0);
    return {
      lineIndex,
      purchased,
      received,
      allocated,
      stock: leftWarehouse ? 0 : received + allocated,
      outstanding: item.quantity - received - allocated
    };
  });
}

export function checkPurchase(order: Order, lineIndex: number, quantity: number) {
  if (order.status !== "confirmed") throw new ConflictAppError("Solo puedes comprar para pedidos confirmados.");
  const line = lineQuantities(order)[lineIndex];
  if (!line) throw new ValidationAppError("La partida no existe.");
  if (line.purchased + line.allocated + quantity > order.products[lineIndex].quantity) {
    throw new ConflictAppError("La cantidad supera las piezas pendientes de compra de esta partida.");
  }
}

export function checkReceipt(
  order: Order,
  purchase: Purchase | undefined,
  quantity: number
): asserts purchase is Purchase {
  if (order.status !== "confirmed") throw new ConflictAppError("El pedido ya dejó la etapa de abastecimiento.");
  if (!purchase) throw new ValidationAppError("La orden de compra no existe en este pedido.");
  if (purchase.received + quantity > purchase.quantity)
    throw new ConflictAppError("La recepción supera la cantidad pendiente.");
}

export function requiresArtwork(technique?: string) {
  const normalized = technique
    ?.trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  return Boolean(
    normalized &&
    ![
      "sin impresion",
      "sin personalizacion",
      "sin imprimir",
      "sin marcaje",
      "sin tecnica",
      "sin logo",
      "no aplica",
      "n/a"
    ].includes(normalized)
  );
}

export function checkStage(order: Order, next: Stage) {
  if (stages.indexOf(next) !== stages.indexOf(order.status) + 1)
    throw new ConflictAppError("La transición no corresponde a la etapa actual.");
  if (next !== "production" && next !== "ready") return;
  if (lineQuantities(order).some((line) => line.outstanding !== 0)) {
    throw new ConflictAppError("Falta recibir mercancía antes de iniciar la producción.");
  }
  if (order.products.some((item) => requiresArtwork(item.technique)) || order.artwork.proofs?.length) {
    if (order.artwork.version <= 0 || order.artwork.approvedVersion !== order.artwork.version) {
      throw new ConflictAppError("Falta aprobar el mockup vigente de todas las partidas personalizadas.");
    }
  }
}

export function checkQuality(order: Order, quality: Pick<Quality, "items" | "note" | "result">) {
  const seen = new Set<number>();
  if (quality.result === "fail" && !quality.note) throw new ValidationAppError("Describe la causa del rechazo.");
  for (const test of quality.items) {
    const product = order.products[test.lineIndex];
    if (!product || seen.has(test.lineIndex) || test.inspected > product.quantity)
      throw new ValidationAppError("Revisa las partidas y las cantidades inspeccionadas.");
    seen.add(test.lineIndex);
    if (
      quality.result === "pass" &&
      (test.inspected !== product.quantity ||
        test.color !== "ok" ||
        test.print === "issue" ||
        ((requiresArtwork(product.technique) ||
          order.artwork.proofs?.some((proof) => proof.line === test.lineIndex)) &&
          test.print !== "ok"))
    ) {
      throw new ConflictAppError(
        "La liberación requiere revisar todas las piezas y aprobar el color y la impresión."
      );
    }
  }
  if (quality.result === "pass" && seen.size !== order.products.length)
    throw new ConflictAppError("Faltan partidas por inspeccionar.");
}

export function cancunDay(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Cancun",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(date);
}
