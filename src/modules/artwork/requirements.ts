import type { OrderArtwork, Proof } from "./artwork.types";

type ArtLine = { requiresArtwork?: boolean | null; technique?: string | null; websiteArtworkPending?: boolean; metadata?: Record<string, unknown> };
export type ArtworkOrder = { products: ArtLine[]; notes?: string | null; artwork: OrderArtwork };

const plainTechniques = new Set([
  "sin impresion", "sin personalizacion", "sin imprimir", "sin marcaje", "sin tecnica",
  "sin logo", "sin logotipo", "sin grabado", "sin bordado", "liso", "lisa", "no aplica", "n/a"
]);

function normalized(text: string) {
  return text.trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

export function techniqueNeedsArtwork(technique?: string | null) {
  return Boolean(technique?.trim() && !plainTechniques.has(normalized(technique)));
}

// Older web submissions only carried free-form instructions. Remove explicit
// negatives before looking for a positive request (e.g. "sin logo ni bordado").
export function notesRequestArtwork(notes?: string | null) {
  if (!notes) return false;
  const mark = "(?:logos?|logotipos?|personaliza(?:cion|dos?|das?|r)|impresion(?:es)?|imprimir|bordad[oa]s?|grabad[oa]s?|marcaje|serigrafia|estampad[oa]s?|sublimacion|tampografia)";
  const negative = new RegExp("\\b(?:sin|no (?:requiere[n]?|lleva[n]?|inclu(?:ye[n]?|ir)|necesit[a-z]*|queremos|deseamos))\\s+(?:(?:un|el|la|ningun[a]?)\\s+)?" + mark + "(?:\\s+(?:ni|y)\\s+" + mark + ")*\\b", "g");
  return new RegExp("\\b" + mark + "\\b").test(normalized(notes).replace(negative, ""));
}

export function lineArtworkIntent(line: ArtLine, notes?: string | null): boolean | undefined {
  if (typeof line.requiresArtwork === "boolean") return line.requiresArtwork;
  if (line.technique?.trim()) return techniqueNeedsArtwork(line.technique);
  // A legacy catalog suggestion is not a choice made by the customer. Wait for a line-level decision.
  if (line.websiteArtworkPending || line.metadata?.websiteArtworkPending === true) return undefined;
  if (notesRequestArtwork(notes)) return true;
  if (notes && /\bsin (?:logo(?:tipo)?|personalizaci[oó]n|impresi[oó]n|marcaje|imprimir)\b/i.test(notes)) return false;
  return undefined;
}

export function latestProofs(proofs: Proof[]): Map<number, Proof> {
  const latest = new Map<number, Proof>();
  for (const proof of proofs) {
    if (!latest.has(proof.line) || proof.revision > latest.get(proof.line)!.revision) latest.set(proof.line, proof);
  }
  return latest;
}

export function needsNewMockup(proof: Proof, artwork: OrderArtwork) {
  const logos = artwork.logos ?? [];
  if (proof.logoCountAtUpload !== undefined) return proof.logoCountAtUpload < logos.length;
  return logos.some(logo => logo.at > proof.at);
}

export function artworkRequirements(order: ArtworkOrder) {
  const latest = latestProofs(order.artwork.proofs);
  const intents = order.products.map(product => lineArtworkIntent(product, order.notes));
  // An unassigned uploaded logo is evidence of customization even on older orders.
  const unassignedLogo = Boolean(order.artwork.logos?.length) && !intents.includes(true);
  return intents.map((intent, line) => {
    const proof = latest.get(line);
    return {
      required: !!proof || intent === true || (intent === undefined && unassignedLogo),
      approved: proof?.decision?.status === "approved" && proof.decision.by === "client-link" && !needsNewMockup(proof, order.artwork)
    };
  });
}

export function approvedArtworkVersion(order: ArtworkOrder) {
  const lines = artworkRequirements(order);
  return lines.some(line => line.required) && lines.every(line => !line.required || line.approved)
    ? order.artwork.version : null;
}

export function pendingCustomerApproval(order: ArtworkOrder) {
  return artworkRequirements(order).some(line => line.required && !line.approved);
}

export function artworkEditable(order: ArtworkOrder & { status: string }) {
  return order.status === "confirmed" || (order.status === "production" && pendingCustomerApproval(order));
}
