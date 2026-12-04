import { ValidationAppError } from "../../shared/errors/AppError";

export type SupplierPrice = { basis: "net" | "gross"; taxRate: number };
export type PurchasePricing = SupplierPrice & { netCents: number; taxCents: number; grossCents: number };

export function pricePurchase(quantity: number, unitCost: number, terms: SupplierPrice): PurchasePricing {
  const amount = BigInt(Math.round(unitCost * 100)) * BigInt(quantity);
  const rate = BigInt(Math.round(terms.taxRate * 100));
  const scale = 10000n;
  // Round the tax once per purchase line, including fractional cents from the unit price × rate.
  const denominator = terms.basis === "net" ? scale : scale + rate;
  const tax = (amount * rate + denominator / 2n) / denominator;
  const gross = terms.basis === "net" ? amount + tax : amount;
  if (gross > 999999999999n) throw new ValidationAppError("El total de la compra excede el importe permitido.");
  return { ...terms, grossCents: Number(gross), taxCents: Number(tax), netCents: Number(gross - tax) };
}
