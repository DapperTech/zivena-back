import { ConflictAppError, ForbiddenAppError, ValidationAppError } from "../../shared/errors/AppError";
import type { ArtFile, OrderArtwork, Proof } from "./artwork.types";
import type { Order } from "../operations/operations.types";
import { approvedArtworkVersion, artworkEditable, artworkRequirements, latestProofs, needsNewMockup, type ArtworkOrder } from "./requirements";

export const maxFile = 5 * 1024 * 1024;

export function fileType(data: Buffer, proof: boolean): string {
  if (!Buffer.isBuffer(data) || !data.length || data.length > maxFile)
    throw new ValidationAppError("El archivo debe pesar entre 1 byte y 5 MB.");
  if (data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
  if (data[0] === 255 && data[1] === 216 && data[2] === 255) return "image/jpeg";
  if (!proof && data.subarray(0, 5).toString() === "%PDF-") return "application/pdf";
  throw new ValidationAppError(proof ? "El mockup debe ser PNG o JPG." : "El logo debe ser PNG, JPG o PDF.");
}

export function nextArtwork(current: OrderArtwork, order: Pick<ArtworkOrder, "products" | "notes">): OrderArtwork {
  const artwork = { ...current, version: current.version + 1 };
  return { ...artwork, approvedVersion: approvedArtworkVersion({ ...order, artwork }) };
}

export function decideProof(art: OrderArtwork, id: string, decision: NonNullable<Proof["decision"]>) {
  const proof = art.proofs.find((file) => file.id === id);
  if (decision.status === "approved" && decision.by !== "client-link")
    throw new ForbiddenAppError("El cliente debe aprobar el mockup desde su enlace de revisión.");
  if (proof && needsNewMockup(proof, art))
    throw new ConflictAppError("Se recibió un logo nuevo. Publica un mockup actualizado antes de solicitar la aprobación.");
  const priorStaffApproval = proof?.decision?.status === "approved" && proof.decision.by !== "client-link"
    ? proof.decision : undefined;
  if (!proof || latestProofs(art.proofs).get(proof.line)?.id !== id ||
      (proof.decision && !(priorStaffApproval && decision.by === "client-link")))
    throw new ConflictAppError("Solo se puede decidir una vez sobre la versión vigente de la partida.");
  return { ...art, proofs: art.proofs.map(file => file.id === id ? { ...file, priorStaffApproval, decision } : file) };
}

export function artworkView(
order: Pick<Order, "_id" | "folio" | "status" | "products" | "artwork" | "notes">,
  portal: boolean
) {
  const { proofs, logos = [], version } = order.artwork;
  const requirements = artworkRequirements(order);
  const safeFile = ({ id, name, mime, at, bytes }: ArtFile) => ({ id, name, mime, at, bytes });
  return {
    id: order._id.toString(),
    folio: order.folio,
    editable: artworkEditable(order),
    version,
    approvedVersion: approvedArtworkVersion(order),
    products: order.products.map(({ sku, name, technique, imageUrl, metadata }, line) => {
      const requiresArtwork = requirements[line].required;
      if (!portal) return { sku, name, technique, imageUrl, requiresArtwork };
      const publicSku = typeof metadata?.publicSku === "string" ? metadata.publicSku.trim() : "";
      const publicName = typeof metadata?.publicName === "string" ? metadata.publicName.trim() : "";
      return { sku: publicSku, name: publicName || name, technique, requiresArtwork };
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
      needsReplacement: needsNewMockup(p, order.artwork),
      notes: p.notes,
      ...(p.decision && (!portal || p.decision.status !== "approved" || p.decision.by === "client-link") && {
        decision: {
          status: p.decision.status,
          ...(p.decision.status === "approved" && { customerApproved: p.decision.by === "client-link" }),
          name: p.decision.name,
          at: p.decision.at,
          ...((!portal || p.decision.by === "client-link") && { note: p.decision.note })
        }
      })
    })),
    ...(!portal && { linkExpires: order.artwork.portal?.expires })
  };
}
