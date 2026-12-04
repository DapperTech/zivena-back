import { ValidationAppError } from "../../shared/errors/AppError";

export const accounts = [
  "cash",
  "receivable",
  "inventory",
  "inputTax",
  "payable",
  "advances",
  "outputTax",
  "capital",
  "loan",
  "sales",
  "costOfSales",
  "expenses"
] as const;
export type Account = (typeof accounts)[number];
export type Kind =
  "advance" | "sale" | "purchase" | "expense" | "capital" | "loan" | "openingInventory" | "cost";
export type Line = { account: Account; amount: number }; // Positive is a debit, negative a credit.
export interface Posting {
  date: string;
  memo: string;
  actor: string;
  lines: Line[];
}
export interface Payment {
  key: string;
  date: string;
  amount: number;
  reference: string;
  actor: string;
  reversal?: { date: string; actor: string; reason: string };
}
export interface FinanceRecord {
  _id: string;
  kind: Kind;
  currency: string;
  reference: string;
  party: string;
  partyId: string | null;
  purchaseIds?: string[];
  appliedAdvances?: number;
  items?: { sku: string; name: string; quantity: number; unit: number; total: number; unitBasis?: "net" | "gross" }[];
  sourceId?: string;
  orderId?: string;
  sourceFolio?: string;
  memo: string;
  fiscalRef?: string;
  issuedOn: string;
  lastMovementOn: string;
  dueOn?: string;
  gross: number;
  tax: number;
  cost: number;
  balance: number;
  actor: string;
  createdAt: Date;
  payments: Payment[];
  requestHash: string;
}
export const isCreditDocument = (kind: Kind): boolean => ["sale", "purchase", "expense"].includes(kind);
export function cents(amount: number): number {
  const result = Math.round((amount + Number.EPSILON) * 100);
  if (!Number.isSafeInteger(result) || result < 0 || result > 999999999999)
    throw new ValidationAppError("Importe fuera de rango.");
  return result;
}
export const today = (): string =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Cancun",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
export const dayDifference = (later: string, earlier: string): number =>
  (Date.parse(later) - Date.parse(earlier)) / 86400000;
const line = (account: Account, amount: number): Line => ({ account, amount });

export function postings(record: FinanceRecord): Posting[] {
  const { kind, tax, gross, cost, issuedOn, actor } = record;
  let lines: Line[];
  switch (kind) {
    case "advance":
      lines = [line("cash", gross), line("advances", -gross)];
      break;
    case "sale":
      lines = [
        line("receivable", gross - (record.appliedAdvances || 0)),
        line("advances", record.appliedAdvances || 0),
        line("sales", tax - gross),
        line("outputTax", -tax),
        line("costOfSales", cost),
        line("inventory", -cost)
      ];
      break;
    case "purchase":
    case "expense":
      lines = [
        line(kind === "purchase" ? "inventory" : "expenses", gross - tax),
        line("inputTax", tax),
        line("payable", -gross)
      ];
      break;
    case "openingInventory":
      lines = [line("inventory", gross), line("capital", -gross)];
      break;
    case "capital":
    case "loan":
      lines = [line("cash", gross), line(kind, -gross)];
      break;
    case "cost":
      lines = [line("costOfSales", gross), line("inventory", -gross)];
      break;
  }
  const entries = [
    { date: issuedOn, memo: record.memo, actor, lines: lines.filter((item) => item.amount !== 0) }
  ];
  for (const p of record.payments) {
    const settlement =
      kind === "sale"
        ? [line("cash", p.amount), line("receivable", -p.amount)]
        : [line("payable", p.amount), line("cash", -p.amount)];
    entries.push({ date: p.date, memo: p.reference, actor: p.actor, lines: settlement });
    if (p.reversal)
      entries.push({
        date: p.reversal.date,
        memo: p.reversal.reason,
        actor: p.reversal.actor,
        lines: settlement.map((item) => line(item.account, -item.amount))
      });
  }
  return entries;
}

function emptyBalances(): Record<Account, number> {
  return Object.fromEntries(accounts.map((account) => [account, 0])) as Record<Account, number>;
}
export function emptyTotals() {
  return {
    closing: emptyBalances(),
    period: emptyBalances(),
    openingCash: 0,
    collections: 0,
    disbursements: 0,
    financing: 0,
    receivableAging: [0, 0, 0, 0, 0],
    payableAging: [0, 0, 0, 0, 0]
  };
}
export function accumulate(
  totals: ReturnType<typeof emptyTotals>,
  record: FinanceRecord,
  from: string,
  to: string
) {
  // Rebuild each historical balance from dated postings. Today's remaining balance may include later receipts.
  let outstanding = 0;
  for (const entry of postings(record)) {
    if (entry.date > to) continue;
    for (const { account, amount } of entry.lines) {
      totals.closing[account] += amount;
      if (account === "receivable") outstanding += amount;
      if (account === "payable") outstanding -= amount;
      if (entry.date < from) {
        if (account === "cash") totals.openingCash += amount;
        continue;
      }
      totals.period[account] += amount;
      if (account === "cash") {
        if (record.kind === "sale" || record.kind === "advance") totals.collections += amount;
        else if (record.kind === "capital" || record.kind === "loan") totals.financing += amount;
        else totals.disbursements -= amount;
      }
    }
  }
  if (record.dueOn && outstanding > 0) {
    const days = dayDifference(to, record.dueOn);
    const bucket = days <= 0 ? 0 : days <= 30 ? 1 : days <= 60 ? 2 : days <= 90 ? 3 : 4;
    (record.kind === "sale" ? totals.receivableAging : totals.payableAging)[bucket] += outstanding;
  }
}
export function statements(t: ReturnType<typeof emptyTotals>) {
  const closing = t.closing,
    period = t.period;
  const profit = 0 - period.sales - period.costOfSales - period.expenses;
  const accumulated = 0 - closing.sales - closing.costOfSales - closing.expenses;
  const assets = closing.cash + closing.receivable + closing.inventory + closing.inputTax;
  const liabilities = 0 - closing.payable - closing.outputTax - closing.loan - closing.advances;
  const equity = 0 - closing.capital + accumulated;
  return {
    income: { sales: 0 - period.sales, costOfSales: period.costOfSales, expenses: period.expenses, profit },
    cashFlow: {
      opening: t.openingCash,
      collections: t.collections,
      disbursements: t.disbursements,
      financing: t.financing,
      closing: closing.cash
    },
    balanceSheet: {
      accounts: closing,
      assets,
      liabilities,
      equity,
      accumulated,
      difference: assets - liabilities - equity
    },
    receivableAging: t.receivableAging,
    payableAging: t.payableAging
  };
}
