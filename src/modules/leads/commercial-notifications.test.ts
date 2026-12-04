import assert from "node:assert/strict";
import { test } from "node:test";
import { BrevoDeliveryError, deliverLeadNotice } from "./commercial-notifications";

const notice = { kind: "team", reference: "ZIV-QA123", requestType: "quotation", key: "40ab86d3-2d35-4387-811d-9417e2219bc4" };
const config = { apiKey: "simulated-token", sender: "sender@example.test", name: "Zivena QA", team: "team@example.test" };

test("commercial notifications use the stored idempotency key and address team and customer separately", async () => {
  const recipients: string[] = [];
  const fetchMock: typeof fetch = async (url, request) => {
    assert.equal(url, "https://api.brevo.com/v3/smtp/email");
    assert.equal(request?.method, "POST");
    assert.equal(new Headers(request?.headers).get("api-key"), config.apiKey);
    const body = JSON.parse(String(request?.body));
    assert.deepEqual(body.sender, { email: config.sender, name: config.name });
    assert.equal(body.headers.idempotencyKey, notice.key);
    assert.match(body.subject, /ZIV-QA123/);
    assert.match(body.textContent, /ZIV-QA123/);
    recipients.push(body.to[0].email);
    return Response.json({ messageId: "mock-message" }, { status: 201 });
  };
  assert.deepEqual(await deliverLeadNotice(notice, config, fetchMock), { messageId: "mock-message" });
  await deliverLeadNotice({ ...notice, kind: "customer", recipient: "customer@example.test" }, config, fetchMock);
  assert.deepEqual(recipients, [config.team, "customer@example.test"]);
});

test("commercial notifications recognize duplicate receipts and respect provider rate limits", async () => {
  assert.deepEqual(await deliverLeadNotice(notice, config, async () =>
    Response.json({ code: "duplicate_parameter" }, { status: 400 })), {});
  await assert.rejects(deliverLeadNotice(notice, config, async () =>
    Response.json({}, { status: 429, headers: { "Retry-After": "40" } })),
    (error: unknown) => error instanceof BrevoDeliveryError && error.retryable && error.retryAfterMs === 40_000);
  await assert.rejects(deliverLeadNotice(notice, config, async () =>
    Response.json({}, { status: 401 })),
    (error: unknown) => error instanceof BrevoDeliveryError && !error.retryable);
});
