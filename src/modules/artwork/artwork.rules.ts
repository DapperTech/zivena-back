import { ConflictAppError, ValidationAppError } from "../../shared/errors/AppError";
import type { ArtFile, OrderArtwork, Proof } from "./artwork.types";
import type { Order } from "../operations/operations.types";
import { requiresArtwork } from "../operations/operations.rules";

export const maxFile = 5 * 1024 * 1024;

export function fileType(data: Buffer, proof: boolean): string {
  if (!Buffer.isBuffer(data) || !data.length || data.length > maxFile)
    throw new ValidationAppError("El archivo debe pesar entre 1 byte y 5 MB.");
  if (data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
  if (data[0] === 255 && data[1] === 216 && data[2] === 255) return "image/jpeg";
  if (!proof && data.subarray(0, 5).toString() === "%PDF-") return "application/pdf";
  throw new ValidationAppError(proof ? "El mockup debe ser PNG o JPG." : "El logo debe ser PNG, JPG o PDF.");
}

export function latestProofs(proofs: Proof[]): Map<number, Proof> {
  return new Map(proofs.map((proof) => [proof.line, proof]));
}

export function nextArtwork(current: OrderArtwork, techniques: (string | undefined)[]): OrderArtwork {
  const latest = latestProofs(current.proofs);
  const version = current.version + 1;
  const required = techniques.map((technique, line) => requiresArtwork(technique) || latest.has(line));
  const approved =
    required.some(Boolean) &&
    required.every((needed, line) => !needed || latest.get(line)?.decision?.status === "approved");
  return { ...current, version, approvedVersion: approved ? version : null };
}

export function decideProof(art: OrderArtwork, id: string, decision: NonNullable<Proof["decision"]>) {
  const proof = art.proofs.find((file) => file.id === id);
  if (!proof || latestProofs(art.proofs).get(proof.line)?.id !== id || proof.decision)
    throw new ConflictAppError("Solo se puede decidir una vez sobre la versión vigente de la partida.");
  return { ...art, proofs: art.proofs.map((file) => (file.id === id ? { ...file, decision } : file)) };
}

export function artworkView(
  order: Pick<Order, "_id" | "folio" | "status" | "products" | "artwork">,
  portal: boolean
) {
  const { proofs, logos = [], version, approvedVersion } = order.artwork;
  const safeFile = ({ id, name, mime, at, bytes }: ArtFile) => ({ id, name, mime, at, bytes });
  return {
    id: order._id.toString(),
    folio: order.folio,
    editable: order.status === "confirmed",
    version,
    approvedVersion,
    products: order.products.map(({ sku, name, technique, imageUrl, metadata }) => {
      if (!portal) return { sku, name, technique, imageUrl };
      const publicSku = typeof metadata?.publicSku === "string" ? metadata.publicSku.trim() : "";
      const publicName = typeof metadata?.publicName === "string" ? metadata.publicName.trim() : "";
      return { sku: publicSku, name: publicName || name, technique };
    }),
    logos: logos.map(safeFile),
    proofs: (portal ? [...latestProofs(proofs).values()] : proofs).map((p) => ({
      ...safeFile(p),
      ...(portal && {
        name: `Mockup-partida-${p.line + 1}-v${p.revision}.${p.mime === "image/jpeg" ? "jpg" : "png"}`
      }),
      line: p.line,
      revision: p.revision,
      logoId: p.logoId,
      notes: p.notes,
      ...(p.decision && {
        decision: {
          status: p.decision.status,
          name: p.decision.name,
          at: p.decision.at,
          ...((!portal || p.decision.by === "client-link") && { note: p.decision.note })
        }
      })
    })),
    ...(!portal && { linkExpires: order.artwork.portal?.expires })
  };
}
