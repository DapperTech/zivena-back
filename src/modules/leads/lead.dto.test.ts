import assert from "node:assert/strict";
import test from "node:test";
import { createLeadSchema, updateLeadSchema } from "./lead.dto";
import { positionAtStart, resolveLeadPosition } from "./lead-position";

const id = "6aff78ab7c488e521bf216e5";
const update = (body: object) => updateLeadSchema.parse({ params: { id }, query: {}, body }).body;

test("moving a lead only supplies fields needed for the move", () => {
  const expectedUpdatedAt = "2026-12-03T20:00:00.000Z";
  const boardPosition = `h${id}1`;
  assert.deepEqual(update({ stage: "new", boardPosition, expectedUpdatedAt }), {
    stage: "new",
    boardPosition,
    expectedUpdatedAt: new Date(expectedUpdatedAt)
  });
  assert.deepEqual(update({ stage: "contacted" }), { stage: "contacted" });
});

test("LexoRank keeps legacy positions and unranked cards in their existing order", () => {
  const date = new Date("2026-12-03T20:00:00.000Z");
  const previous = resolveLeadPosition(id, `1${id}1`, date);
  const following = resolveLeadPosition(id, undefined, date);
  assert.ok(previous < following);
  assert.equal(resolveLeadPosition(id, following, new Date()), following);
  assert.ok(positionAtStart(id, previous) < previous);
  assert.notEqual(positionAtStart(id, previous), positionAtStart("6aebd1354fc5c3e394875fb3", previous));
  assert.equal(update({ stage: "new", boardPosition: previous, expectedUpdatedAt: date }).boardPosition, previous);
});

test("partial lead edits preserve omissions and allow explicit values", () => {
  assert.deepEqual(update({ title: "Updated opportunity" }), { title: "Updated opportunity" });
  assert.deepEqual(update({ products: [], metadata: {}, estimatedValue: 0 }), { products: [], metadata: {}, estimatedValue: 0 });
});

test("manual lead creation still applies its defaults", () => {
  assert.deepEqual(createLeadSchema.parse({ params: {}, query: {}, body: { title: "Opportunity", contactName: "Contact" } }).body, {
    title: "Opportunity",
    contactName: "Contact",
    source: "manual",
    stage: "new",
    priority: "medium",
    estimatedValue: 0,
    currency: "MXN",
    products: [],
    metadata: {}
  });
});
