import type { Response } from "express";

const maxBytes = 8_000_000;
const photoTypes = new Set(["image/jpeg", "image/png", "image/webp"]);

async function readPhoto(url: URL, signal: AbortSignal) {
  const upstream = await fetch(url, { redirect: "error", signal });
  const mime = upstream.headers.get("content-type")?.split(";")[0];
  if (!upstream.ok || !upstream.body || !mime || !photoTypes.has(mime) ||
      Number(upstream.headers.get("content-length")) > maxBytes) {
    await upstream.body?.cancel();
    return upstream.status === 404 ? 404 : 502;
  }

  let size = 0;
  const chunks: Uint8Array[] = [];
  for await (const chunk of upstream.body) {
    size += chunk.length;
    if (size > maxBytes) return 502;
    chunks.push(chunk);
  }
  return size ? { mime, body: Buffer.concat(chunks) } : 502;
}

export const sendCatalogPhoto = async (sources: URL[], res: Response) => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  const stop = () => controller.abort();
  res.on("close", stop);
  try {
    let failure = 404;
    for (const url of sources) {
      const photo = await readPhoto(url, controller.signal).catch(() => 502 as const);
      if (typeof photo !== "number") {
        // Catalog photos are public: the panel (another origin) shows them in quotations, so relax helmet's same-origin CORP.
        res.set({
          "Cache-Control": "public, max-age=86400", "Content-Type": photo.mime, "X-Content-Type-Options": "nosniff",
          "Cross-Origin-Resource-Policy": "cross-origin"
        })
          .send(photo.body);
        return;
      }
      if (photo === 502) failure = photo;
      if (controller.signal.aborted) break;
    }
    if (!res.destroyed) res.set("Cache-Control", "no-store").sendStatus(failure);
  } finally {
    clearTimeout(timeout);
    controller.abort();
    res.off("close", stop);
  }
};
