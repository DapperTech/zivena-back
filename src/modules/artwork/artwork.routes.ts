import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { raw, Router, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import mongoose from "mongoose";
import { z } from "zod";
import { authGuard } from "../../middlewares/authGuard";
import { requireRole } from "../../middlewares/requireRole";
import { ConflictAppError, NotFoundAppError, ValidationAppError } from "../../shared/errors/AppError";
import { sendSuccess } from "../../shared/http/response";
import { orderObjectId, orders, orderScope } from "../operations/operations.store";
import { artworkView, decideProof, fileType, maxFile, nextArtwork } from "./artwork.rules";
import { artworkEditable, latestProofs } from "./requirements";
import type { ArtFile, OrderArtwork, Proof } from "./artwork.types";

const files = () => mongoose.connection.db!.collection<{ _id: string; data: Buffer }>("erp_art_files");
const keyHash = (s: string) => createHash("sha256").update(s).digest("hex");
const id = (req: Request) => orderObjectId(String(req.params.id));
const invalidLink = () => new NotFoundAppError("El enlace de artes venció o dejó de estar disponible.");
const auth = [authGuard, requireRole("admin", "sales")] as const;
const readBytes = raw({ type: "application/octet-stream", limit: maxFile });
const upload: import("express").RequestHandler = (req, res, next) =>
  readBytes(req, res, (error) => {
    if (error?.status === 413) {
      res.status(413).json({ success: false, error: { message: "El límite por archivo es de 5 MB." } });
      return;
    }
    next(error);
  });
const limit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 100,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { success: false, error: { message: "Hay demasiadas solicitudes. Intenta más tarde." } }
});
const router = Router();
export const artworkRoutes = router;

async function read(req: Request, portal: boolean) {
  const order = await orders().findOne({ _id: id(req), ...(portal ? {} : orderScope(req.user!)) });
  if (portal) {
    const access = order?.artwork.portal;
    const token = req.get("X-Art-Key") || "";
    if (
      !access ||
      !order || !artworkEditable(order) ||
      access.expires <= new Date() ||
      token.length !== 43 ||
      !timingSafeEqual(Buffer.from(access.digest, "hex"), Buffer.from(keyHash(token), "hex"))
    )
      throw invalidLink();
  }
  if (!order) throw new NotFoundAppError("Pedido no encontrado.");
  return order;
}

type ArtOrder = Awaited<ReturnType<typeof read>>;
function revision(req: Request, order: ArtOrder) {
  if (!artworkEditable(order) || req.get("If-Match") !== String(order.artwork.version))
    throw new ConflictAppError("El pedido cambió. Actualiza el expediente antes de continuar.");
}

async function save(order: ArtOrder, artwork: OrderArtwork, blob?: { _id: string; data: Buffer }, portal = false) {
  const state = nextArtwork(artwork, order);
  const update = async (session?: mongoose.mongo.ClientSession) => {
    const filter = {
      _id: order._id,
      ownerUid: order.ownerUid,
      status: order.status,
      "artwork.version": order.artwork.version,
      ...(portal && {
        "artwork.portal.digest": order.artwork.portal!.digest,
        "artwork.portal.expires": { $gt: new Date() }
      })
    };
    const result = await orders().updateOne(filter, { $set: { artwork: state } }, { session });
    if (!result.matchedCount) throw new ConflictAppError("El pedido cambió. Actualiza el expediente.");
    if (blob) await files().insertOne(blob, { session });
  };
  if (blob) await mongoose.connection.transaction((session) => update(session));
  else await update();
  return { ...order, artwork: state };
}

const decisionBody = z.object({
  status: z.enum(["approved", "changes"]),
  name: z.string().trim().min(2).max(120),
  note: z.string().trim().min(1).max(500)
});
function field(value: unknown, max: number, label: string, required = true) {
  if (value === undefined && !required) return "";
  if (typeof value !== "string" || value.length > max || (required && !value.trim()))
    throw new ValidationAppError("Revisa el campo " + label + ".");
  return value.trim();
}

function fileHeader(req: Request, key: string) {
  const value = req.get(key);
  if (value === undefined) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    throw new ValidationAppError("Revisa el nombre y las notas del archivo.");
  }
}

function configure(base: string, portal: boolean) {
  const guards = portal ? [limit] : [...auth];
  router.get(base, ...guards, async (req, res) => {
    res.set("Cache-Control", "no-store");
    sendSuccess(res, artworkView(await read(req, portal), portal));
  });
  router.get(base + "/files/:file", ...guards, async (req, res) => {
    const order = await read(req, portal);
    const archive = artworkView(order, portal);
    const meta = [...archive.logos, ...archive.proofs].find((f) => f.id === req.params.file);
    if (!meta) throw new NotFoundAppError("Archivo no encontrado.");
    const blob = await files().findOne({ _id: meta.id }, { promoteBuffers: true });
    if (!blob) throw new NotFoundAppError("Archivo no disponible.");
    const current = await read(req, portal);
    if (current.artwork.version !== order.artwork.version) {
      throw new ConflictAppError("El expediente cambió mientras se cargaba el archivo. Actualiza la vista.");
    }
    res
      .set({
        "Cache-Control": "no-store",
        "Content-Type": meta.mime,
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition":
          (meta.mime === "application/pdf" ? "attachment" : "inline") +
          "; filename*=UTF-8''" +
          encodeURIComponent(meta.name)
      })
      .send(blob.data);
  });
  router.post(base + "/logos", ...guards, upload, (req, res) => addFile(req, res, portal, false));
  if (!portal) router.post(base + "/proofs", ...guards, upload, (req, res) => addFile(req, res, false, true));
  router.post(base + "/proofs/:proof/decision", ...guards, async (req, res) => {
    const order = await read(req, portal);
    revision(req, order);
    const body = decisionBody.safeParse(req.body);
    if (!body.success)
      throw new ValidationAppError("Indica el nombre, la decisión y una referencia o comentario.");
    const state = decideProof(order.artwork, String(req.params.proof), {
      ...body.data,
      at: new Date(),
      by: portal ? "client-link" : req.user!.uid
    });
    sendSuccess(res, artworkView(await save(order, state, undefined, portal), portal));
  });
}

async function addFile(req: Request, res: Response, portal: boolean, proof: boolean) {
  const order = await read(req, portal);
  revision(req, order);
  const art = order.artwork;
  if (((art.logos?.length || 0) >= 40 && !proof) || (art.proofs.length >= 200 && proof))
    throw new ConflictAppError("Este pedido alcanzó el límite de archivos.");
  const mime = fileType(req.body, proof);
  const rawName = field(fileHeader(req, "X-Art-Name"), 160, "nombre de archivo").replace(
    /[\\/\x00-\x1f\x7f]/g,
    "_"
  );
  const file: ArtFile = {
    id: randomBytes(16).toString("hex"),
    name: rawName,
    mime,
    bytes: req.body.length,
    at: new Date(),
    by: portal ? "client-link" : req.user!.uid
  };
  let state: OrderArtwork;
  if (proof) {
    const line = typeof req.query.line === "string" && /^\d+$/.test(req.query.line) ? Number(req.query.line) : -1;
    if (!order.products[line]) throw new ValidationAppError("Selecciona una partida del pedido.");
    const logoId = field(req.query.logo, 32, "logo", false);
    if (logoId && !art.logos?.some((f) => f.id === logoId))
      throw new ValidationAppError("Selecciona un logo del pedido.");
    const p: Proof = {
      ...file,
      line,
      logoCountAtUpload: art.logos?.length ?? 0,
      revision: (latestProofs(art.proofs).get(line)?.revision || 0) + 1,
      ...(logoId && { logoId }),
      notes: field(fileHeader(req, "X-Art-Notes"), 500, "notas", false)
    };
    state = { ...art, proofs: [...art.proofs, p] };
  } else state = { ...art, logos: [...(art.logos || []), file] };
  sendSuccess(res, artworkView(await save(order, state, { _id: file.id, data: req.body }, portal), portal), 201);
}

configure("/orders/:id", false);
configure("/portal/:id", true);
router.post("/orders/:id/link", ...auth, async (req, res) => {
  const order = await read(req, false);
  revision(req, order);
  const token = randomBytes(32).toString("base64url");
  const portal = { digest: keyHash(token), expires: new Date(Date.now() + 7 * 86400_000) };
  const updated = await save(order, { ...order.artwork, portal });
  res.set("Cache-Control", "no-store");
  sendSuccess(res, { token, order: artworkView(updated, false) });
});
router.delete("/orders/:id/link", ...auth, async (req, res) => {
  const order = await read(req, false);
  revision(req, order);
  const { portal: removed, ...artwork } = order.artwork;
  sendSuccess(res, artworkView(await save(order, artwork), false));
});
