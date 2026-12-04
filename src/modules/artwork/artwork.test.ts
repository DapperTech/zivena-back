import { test } from "node:test";
import assert from "node:assert/strict";
import { Types } from "mongoose";
import { artworkView, decideProof, fileType, nextArtwork } from "./artwork.rules";
import { OrderArtwork, Proof } from "./artwork.types";

const file = (id: string, line: number, revision: number): Proof => ({
  id,
  line,
  revision,
  name: "Mockup.png",
  mime: "image/png",
  bytes: 2048,
  by: "ventas",
  at: new Date(),
  notes: ""
});
const approve = {
  status: "approved" as const,
  by: "client-link",
  name: "Cliente",
  note: "Color autorizado",
  at: new Date()
};
test("el cliente sólo recibe identidad pública, la versión vigente y sus observaciones", () => {
  const proof = {
    ...file("v2", 0, 2),
    name: "archivo-de-proveedor.png",
    decision: { ...approve, by: "ventas", note: "Referencia interna" }
  };
  const product = {
    name: "Nombre de origen",
    sku: "SKU-ORIGEN",
    quantity: 1,
    unitPrice: 1,
    totalPrice: 1,
    imageUrl: "foto-del-proveedor",
    metadata: { publicName: "Termo Zivena", publicSku: "ZV-01" }
  };
  const order = {
    _id: new Types.ObjectId(),
    folio: "PED-QA",
    status: "confirmed" as const,
    products: [product],
    artwork: {
      version: 4,
      approvedVersion: 4,
      proofs: [file("v1", 0, 1), proof],
      portal: { digest: "huella-privada", expires: new Date() }
    }
  };
  const customer = artworkView(order, true);
  assert.deepEqual(customer.products[0], { name: "Termo Zivena", sku: "ZV-01", technique: undefined, requiresArtwork: true });
  assert.equal(customer.proofs.length, 1);
  assert.equal(customer.proofs[0].name, "Mockup-partida-1-v2.png");
  assert.equal(customer.proofs[0].decision?.note, undefined);
  assert.ok(!JSON.stringify(customer).includes("huella-privada"));
  const staff = artworkView(order, false);
  assert.equal(staff.proofs.length, 2);
  assert.equal(staff.proofs[1].decision?.note, "Referencia interna");
  proof.decision = approve;
  assert.equal(artworkView(order, true).proofs[0].decision?.note, approve.note);
});
test("la aprobación de una partida no libera las demás y reemplazar su mockup reabre la revisión", () => {
  const techniques = { products: ["Serigrafía", "Bordado", "Sin impresión"].map(technique => ({ technique })) };
  let art: OrderArtwork = { version: 1, proofs: [file("a", 0, 1), file("b", 1, 1)], approvedVersion: null };
  art = nextArtwork(decideProof(art, "a", approve), techniques);
  assert.equal(art.approvedVersion, null);
  art = nextArtwork(decideProof(art, "b", approve), techniques);
  assert.equal(art.approvedVersion, art.version);
  art = nextArtwork({ ...art, proofs: [...art.proofs, file("a2", 0, 2)] }, techniques);
  assert.equal(art.approvedVersion, null);
  assert.throws(() => decideProof(art, "a", approve));
  art = nextArtwork(decideProof(art, "a2", { ...approve, status: "changes" }), techniques);
  assert.equal(art.approvedVersion, null);
  assert.throws(() => decideProof(art, "a2", approve));
});
test("la decisión se conserva por archivo y las propuestas opcionales también se revisan", () => {
  let art: OrderArtwork = { version: 0, proofs: [file("sin", 0, 1)], approvedVersion: null };
  art = nextArtwork(decideProof(art, "sin", approve), { products: [{ technique: "N/A" }] });
  assert.equal(art.approvedVersion, art.version);
  assert.equal(art.proofs[0].decision?.name, "Cliente");
});
test("una aprobación interna anterior puede confirmarse en el portal; ventas no puede sustituir al cliente", () => {
  const internal = { ...approve, by: "ventas" };
  const art = { version: 3, approvedVersion: 3, proofs: [{ ...file("v1", 0, 1), decision: internal }] };
  const order = { products: [{ requiresArtwork: true }] };
  assert.equal(nextArtwork(art, order).approvedVersion, null);
  assert.throws(() => decideProof(art, "v1", internal), /cliente/);
  const confirmed = nextArtwork(decideProof(art, "v1", approve), order);
  assert.equal(confirmed.approvedVersion, confirmed.version);
  assert.deepEqual(confirmed.proofs[0].priorStaffApproval, internal);
});
test("un nuevo logo reabre las partidas indeterminadas y una aprobación no se traslada al logo nuevo", () => {
  const stamp = new Date();
  const two = { products: [{}, {}] };
  const approvedProof = { ...file("p", 0, 1), logoCountAtUpload: 1, decision: approve };
  let art: OrderArtwork = { version: 4, approvedVersion: 4, proofs: [approvedProof], logos: [{ ...file("l", 0, 1), at: stamp }] };
  assert.equal(nextArtwork(art, two).approvedVersion, null);
  const single = { products: [{ requiresArtwork: true }, { requiresArtwork: false }] };
  assert.ok(nextArtwork(art, single).approvedVersion);
  art = { ...art, logos: [...art.logos!, file("otro-logo", 0, 2)] };
  assert.equal(nextArtwork(art, single).approvedVersion, null);
  assert.throws(() => decideProof(art, "p", approve), /logo nuevo/);
  art.proofs.push({ ...file("v2", 0, 2), logoCountAtUpload: 2 });
  const valid = nextArtwork(decideProof(art, "v2", approve), single);
  assert.equal(valid.approvedVersion, valid.version);
});
test("los archivos aceptados se identifican por firma y los PDF se reservan a logos", () => {
  assert.equal(fileType(Buffer.from("%PDF-1.7"), false), "application/pdf");
  assert.throws(() => fileType(Buffer.from("%PDF-1.7"), true));
  assert.throws(() => fileType(Buffer.from("<svg/>"), false));
  assert.throws(() => fileType(Buffer.alloc(5 * 1024 * 1024 + 1), false));
});
