/**
 * Checks the Enlaces distributor session without touching the database.
 * Usage: npm run check:enlaces -- BL-088 100 [tecnica]
 */
import { env } from "../config/env";
import { EnlacesClient } from "../modules/supplierPricing/enlaces.client";
import { matchTechnique } from "../modules/supplierPricing/supplierPricing.service";

async function main() {
  const [sku = "BL-088", quantityArg = "100", techniqueText] = process.argv.slice(2);
  const quantity = Math.max(1, Number(quantityArg) || 100);
  const client = new EnlacesClient({ user: env.enlacesUser, password: env.enlacesPassword });
  if (!client.configured) throw new Error("Define ENLACES_USER y ENLACES_PASSWORD en el .env del backend.");

  const id = await client.findProductId(sku);
  if (!id) throw new Error(`No encontré ${sku} en Enlaces.`);
  const price = await client.productPrice(id, quantity);
  const techniques = await client.techniques(id);
  const technique = matchTechnique(techniqueText, techniques) ?? techniques[0];
  const printing = technique ? await client.printingCost({ techniqueId: technique.id, quantity, colors: 1, positions: 1 }) : null;
  const productUnit = price.listUnitPrice + price.minimumCharge / quantity;
  const printingUnit = printing ? printing.unitCost + printing.clicheCost / quantity : 0;

  console.log(`Enlaces id ${id}, ${quantity} piezas`);
  console.log(`Precio distribuidor ${price.listUnitPrice} + cargo mínimo ${price.minimumCharge} → producto ${productUnit.toFixed(2)} sin IVA (${(productUnit * 1.16).toFixed(2)} con IVA)`);
  if (technique && printing) console.log(`Impresión ${technique.name} 1 tinta 1 posición → ${printingUnit.toFixed(2)} sin IVA (${(printingUnit * 1.16).toFixed(2)} con IVA)`);
  console.log(`Total por pieza con IVA: ${((productUnit + printingUnit) * 1.16).toFixed(2)}`);
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
