import { randomUUID } from "node:crypto";
import { Schema, model } from "mongoose";
import { env } from "../../config/env";

type NoticeKind = "team" | "customer" | "quote_update" | "quote_selection";
type NoticeInput = { leadId: string; reference: string; customerEmail?: string; requestType: "contact" | "quotation" };
const isReady = () => env.nodeEnv === "production" && Boolean(env.brevoApiKey);
const MAX_ATTEMPTS = 4;
const DEDUP_RETRY_WINDOW_MS = 25 * 60_000;

const noticeSchema = new Schema({
  _id: String,
  kind: { type: String, enum: ["team", "customer", "quote_update", "quote_selection"], required: true },
  reference: { type: String, required: true },
  requestType: { type: String, enum: ["contact", "quotation"], required: true },
  // Quotation notices carry their own copy; lead notices build it at delivery.
  subject: String,
  textContent: String,
  recipient: { type: String },
  key: { type: String, required: true },
  status: { type: String, enum: ["pending", "sending", "accepted", "failed"], required: true },
  nextAttemptAt: { type: Date, required: true },
  attempts: { type: Number, default: 0 },
  leaseToken: String,
  firstAttemptAt: Date,
  acceptedAt: Date,
  messageId: String,
  failure: String
}, { collection: "commercialNotifications", timestamps: true, versionKey: false });

export const CommercialNotificationModel = model("CommercialNotification", noticeSchema);

export async function queueLeadNotices(input: NoticeInput): Promise<void> {
  const add = async (kind: NoticeKind, recipient?: string) => {
    const now = new Date();
    try {
      await CommercialNotificationModel.updateOne(
        { _id: input.leadId + ":" + kind },
        { $setOnInsert: {
          kind, reference: input.reference, requestType: input.requestType, recipient,
          key: randomUUID(), status: "pending", nextAttemptAt: now, attempts: 0, createdAt: now, updatedAt: now
        } },
        { upsert: true, timestamps: false }
      );
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
    }
  };
  await Promise.all([
    add("team"),
    ...(input.customerEmail ? [add("customer", input.customerEmail)] : [])
  ]);
}

/** Queues a one-off quotation email. The id makes repeated requests idempotent. */
export async function queueQuotationNotice(input: {
  id: string; kind: Extract<NoticeKind, "quote_update" | "quote_selection">;
  reference: string; recipient: string; subject: string; textContent: string;
}): Promise<boolean> {
  const now = new Date();
  try {
    const result = await CommercialNotificationModel.updateOne(
      { _id: input.id },
      { $setOnInsert: {
        kind: input.kind, reference: input.reference, requestType: "quotation", recipient: input.recipient,
        subject: input.subject, textContent: input.textContent,
        key: randomUUID(), status: "pending", nextAttemptAt: now, attempts: 0, createdAt: now, updatedAt: now
      } },
      { upsert: true, timestamps: false }
    );
    scheduleLeadNotices();
    return result.upsertedCount > 0;
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
    return false;
  }
}

export class BrevoDeliveryError extends Error {
  constructor(readonly code: string, readonly retryable: boolean, readonly retryAfterMs = 0) { super(code); }
}

export async function deliverLeadNotice(
  notice: {
    kind: string; reference: string; requestType: string; recipient?: string | null; key: string;
    subject?: string | null; textContent?: string | null;
  },
  config: { apiKey: string; sender: string; name: string; team: string },
  send: typeof fetch = fetch
): Promise<{ messageId?: string }> {
  const recipient = notice.kind === "team" ? config.team : notice.recipient;
  if (!recipient) throw new BrevoDeliveryError("missing_recipient", false);
  const request = notice.requestType === "quotation" ? "solicitud de cotización" : "mensaje";
  const subject = notice.subject || (notice.kind === "team" ? "Nueva solicitud web " + notice.reference : "Recibimos tu solicitud " + notice.reference);
  const textContent = notice.textContent || (notice.kind === "team"
    ? "Hay un nuevo " + request + " en la bandeja web de Zivena. Referencia " + notice.reference + "."
    : "Recibimos tu " + request + ". El equipo de Zivena revisará los datos. Tu referencia es " + notice.reference + ".");
  let response: Response;
  try {
    response = await send("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { accept: "application/json", "api-key": config.apiKey, "content-type": "application/json" },
      body: JSON.stringify({
        sender: { email: config.sender, name: config.name },
        to: [{ email: recipient }],
        subject,
        textContent,
        headers: { idempotencyKey: notice.key },
        tags: [notice.kind.startsWith("quote_") ? "zivena-quotes" : "zivena-leads", notice.kind]
      }),
      signal: AbortSignal.timeout(15_000)
    });
  } catch {
    throw new BrevoDeliveryError("provider_unreachable", true);
  }
  const body = await response.json().catch(() => ({})) as { code?: string; messageId?: string };
  if (!response.ok && body.code === "duplicate_parameter") return {};
  if (!response.ok) {
    const header = response.headers.get("retry-after");
    const seconds = Number(header);
    const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header ?? "") - Date.now();
    throw new BrevoDeliveryError("provider_" + response.status, response.status === 429 || response.status >= 500,
      Number.isFinite(delay) ? Math.max(0, delay) : 0);
  }
  if (typeof body.messageId !== "string" || !body.messageId) throw new BrevoDeliveryError("provider_invalid_receipt", true);
  return { messageId: body.messageId };
}

export async function drainLeadNotices(): Promise<number> {
  if (!isReady() || !env.brevoApiKey) return 0;
  let processed = 0;
  // A lease serializes dispatch even when the API has multiple instances.
  while (processed < 25) {
    const now = new Date();
    const dedupDeadline = new Date(now.getTime() - DEDUP_RETRY_WINDOW_MS);
    const token = randomUUID();
    const notice = await CommercialNotificationModel.findOneAndUpdate(
      { status: { $in: ["pending", "sending"] }, nextAttemptAt: { $lte: now } },
      [{ $set: {
        status: "sending", leaseToken: token, nextAttemptAt: new Date(now.getTime() + 90_000),
        firstAttemptAt: { $ifNull: ["$firstAttemptAt", now] }, attempts: { $add: ["$attempts", 1] }
      } }],
      { returnDocument: "after", sort: { nextAttemptAt: 1 }, updatePipeline: true }
    ).lean();
    if (!notice) break;
    const filter = { _id: notice._id, leaseToken: token };
    let result: { messageId?: string };
    try {
      if (notice.attempts > MAX_ATTEMPTS || (notice.firstAttemptAt && notice.firstAttemptAt < dedupDeadline)) {
        throw new BrevoDeliveryError("dispatch_needs_review", false);
      }
      result = await deliverLeadNotice(notice, {
        apiKey: env.brevoApiKey, sender: env.brevoSenderEmail, name: env.brevoSenderName, team: env.commercialAlertsEmail
      });
    } catch (error) {
      const retry = error instanceof BrevoDeliveryError && error.retryable && notice.attempts < MAX_ATTEMPTS;
      const delay = error instanceof BrevoDeliveryError ? error.retryAfterMs : 0;
      const backoff = Math.max(delay, 30_000 * notice.attempts);
      const failure = error instanceof BrevoDeliveryError ? error.code : "dispatch_error";
      await CommercialNotificationModel.updateOne(filter, {
        $set: { status: retry && backoff < DEDUP_RETRY_WINDOW_MS ? "pending" : "failed", failure, nextAttemptAt: new Date(Date.now() + Math.min(backoff, DEDUP_RETRY_WINDOW_MS)) },
        $unset: { leaseToken: 1 }
      });
      if (!retry || backoff >= DEDUP_RETRY_WINDOW_MS) {
        console.warn(JSON.stringify({ event: "lead_notification_failed", kind: notice.kind, reference: notice.reference, failure }));
      }
      processed++;
      continue;
    }
    await CommercialNotificationModel.updateOne(filter, {
      $set: { status: "accepted", acceptedAt: new Date(), ...(result.messageId && { messageId: result.messageId }) },
      $unset: { leaseToken: 1, failure: 1, recipient: 1, textContent: 1 }
    });
    processed++;
  }
  return processed;
}

let running = false;
export function scheduleLeadNotices(): void {
  if (running || !isReady()) return;
  running = true;
  void drainLeadNotices()
    .catch(() => console.warn(JSON.stringify({ event: "lead_notification_worker_failed" })))
    .finally(() => { running = false; });
}

export function startLeadNoticeWorker(): () => void {
  if (!isReady()) return () => {};
  scheduleLeadNotices();
  const timer = setInterval(scheduleLeadNotices, 30_000);
  timer.unref();
  return () => clearInterval(timer);
}
