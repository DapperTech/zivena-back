import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { advanceSchema, expenseSchema, paymentSchema, reportSchema, saleSchema } from "./finance.dto";
import { accumulate, cents, emptyTotals, FinanceRecord, postings, statements } from "./ledger";
import { financePermission } from "./finance.routes";

const base: FinanceRecord = {
  _id: "test",
  kind: "sale",
  party: "Prueba",
  partyId: null,
  currency: "MXN",
  gross: 11600,
  tax: 1600,
  cost: 4000,
  balance: 2600,
  payments: [{ key: "p", date: "2026-02-01", amount: 6000, reference: "Cobro de prueba", actor: "admin" }],
  memo: "Venta",
  issuedOn: "2026-01-01",
  lastMovementOn: "2026-02-01",
  dueOn: "2026-01-20",
  actor: "admin",
  createdAt: new Date(),
  requestHash: "test",
  reference: "PRUEBA",
  appliedAdvances: 3000
};

test("Cada asiento cuadra en centavos para ventas, compras, gasto, capital, préstamo e inventario", () => {
  for (const kind of [
    "sale",
    "purchase",
    "expense",
    "advance",
    "capital",
    "loan",
    "openingInventory",
    "cost"
  ] as const) {
    const doc = { ...base, kind, payments: [] };
    for (const entry of postings(doc))
      assert.equal(
        entry.lines.reduce((sum, l) => sum + l.amount, 0),
        0
      );
  }
  assert.equal(cents(0.1 + 0.2), 30);
});
test("Cartera histórica, ingresos devengados y caja conservan fechas independientes", () => {
  const advance: FinanceRecord = {
    ...base,
    kind: "advance",
    issuedOn: "2025-12-31",
    gross: 3000,
    tax: 0,
    cost: 0,
    payments: [],
    dueOn: undefined
  };
  const totals = emptyTotals();
  for (const row of [advance, base]) accumulate(totals, row, "2026-01-01", "2026-01-31");
  const r = statements(totals);
  assert.equal(r.balanceSheet.difference, 0);
  assert.deepEqual(r.income, { sales: 10000, costOfSales: 4000, expenses: 0, profit: 6000 });
  assert.equal(r.cashFlow.opening, 3000);
  assert.equal(r.cashFlow.collections, 0);
  assert.equal(r.cashFlow.closing, 3000);
  assert.equal(r.balanceSheet.accounts.advances, 0);
  assert.equal(r.receivableAging[1], 8600);
  const feb = emptyTotals();
  for (const row of [advance, base]) accumulate(feb, row, "2026-02-01", "2026-02-28");
  assert.equal(statements(feb).income.profit, 0);
  assert.equal(statements(feb).cashFlow.collections, 6000);
  assert.equal(statements(feb).receivableAging[2], 2600);
});
test("Un reverso repone la cartera en la fecha del reverso y conserva ambas entradas", () => {
  const doc = {
    ...base,
    payments: [
      { ...base.payments[0], reversal: { date: "2026-03-01", reason: "Devolución", actor: "admin" } }
    ]
  };
  const totals = emptyTotals();
  accumulate(totals, doc, "2026-03-01", "2026-03-31");
  assert.equal(postings(doc).length, 3);
  assert.equal(totals.period.cash, -6000);
  assert.equal(totals.closing.receivable, 8600);
  assert.equal(statements(totals).balanceSheet.difference, 0);
});
test("DTOs de finanzas rechazan sobreprecisión, fecha inválida, importes negativos e impuestos superiores al total", () => {
  const common = { requestId: randomUUID(), reference: "R", issuedOn: "2025-01-01", dueOn: "2025-01-30" };
  const id = "123456789012345678901234";
  assert.ok(saleSchema.safeParse({ ...common, orderId: id, cost: 0 }).success);
  assert.ok(!saleSchema.safeParse({ ...common, orderId: id, cost: -1 }).success);
  assert.ok(
    !expenseSchema.safeParse({ ...common, supplierId: id, currency: "MXN", memo: "Flete", gross: 3, tax: 4 })
      .success
  );
  assert.ok(
    !advanceSchema.safeParse({
      requestId: randomUUID(),
      reference: "R",
      orderId: id,
      issuedOn: "2025-02-30",
      gross: 12
    }).success
  );
  assert.ok(
    !paymentSchema.safeParse({ requestId: randomUUID(), reference: "R", date: "2025-01-01", amount: 0.001 })
      .success
  );
  assert.ok(!reportSchema.safeParse({ from: "2025-02-01", to: "2025-01-01" }).success);
});
test("La protección financiera exige sesión admin aun si Ventas conoce la ruta", () => {
  for (const [user, expected] of [
    [undefined, 401],
    [{ roles: ["sales"] }, 403],
    [{ roles: ["admin"] }, undefined]
  ] as const) {
    let actual: number | undefined;
    financePermission({ user } as never, {} as never, (e?: unknown) => {
      actual = (e as { statusCode?: number })?.statusCode;
    });
    assert.equal(actual, expected);
  }
});
