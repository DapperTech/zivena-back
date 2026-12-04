export type ArtFile = {
  id: string;
  name: string;
  mime: string;
  bytes: number;
  at: Date;
  by: string;
};
export type Proof = ArtFile & {
  line: number;
  revision: number;
  logoId?: string;
  logoCountAtUpload?: number;
  notes: string;
  decision?: { status: "approved" | "changes"; name: string; note: string; by: string; at: Date };
  priorStaffApproval?: Proof["decision"];
};
export type OrderArtwork = {
  version: number;
  approvedVersion: number | null;
  logos?: ArtFile[];
  proofs: Proof[];
  portal?: { digest: string; expires: Date };
};
