import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import mongoose, { Types } from "mongoose";
import * as store from "./finance.store";

const port = process.env.FINANCE_TEST_MONGO_PORT;
test(
  "Mongo replica set · anticipos concurrentes, facturas, cobros, reversos, UUID, diario, CxP y reportes históricos",
  { skip: !port },
  async () => {
    if (!/^\d{1,5}$/.test(port!)) throw new Error("Puerto de Mongo local inválido.");
    const dbName = "zivena_erp_finance_test_" + randomUUID().replaceAll("-", "");
    await mongoose.connect("mongodb://127.0.0.1:" + port + "/?directConnection=true", {
      dbName,
      serverSelectionTimeoutMS: 5000
    });
    const db = mongoose.connection.db!;
    try {
      await db
        .collection("erp_finance")
        .createIndex(
          { fiscalRef: 1 },
          { unique: true, partialFilterExpression: { fiscalRef: { $type: "string" } } }
        );
      const oid = new Types.ObjectId(),
        supplier = new Types.ObjectId(),
        pid = new Types.ObjectId().toHexString(),
        secondId = new Types.ObjectId().toHexString(),
        orderId = oid.toHexString();
      await db
        .collection("erp_suppliers")
        .insertOne({ _id: supplier, name: "Proveedor de prueba", active: true });
      await db.collection("erp_orders").insertOne({
        _id: oid,
        folio: "PED-PRUEBA",
        contact: { name: "Cliente de prueba" },
        clientId: null,
        currency: "MXN",
        tax: 16,
        total: 116,
        products: [{ sku: "T-01", name: "Termo", quantity: 2, unitPrice: 50, totalPrice: 100 }],
        purchases: [
          {
            id: pid,
            supplierId: supplier.toHexString(),
            supplierName: "Proveedor de prueba",
            lineIndex: 0,
            quantity: 2,
            unitCost: 20,
            pricing: { basis: "net", taxRate: 16, grossCents: 4640, netCents: 4000, taxCents: 640 },
            currency: "MXN",
            received: 2
          },
          {
            id: secondId,
            supplierId: supplier.toHexString(),
            supplierName: "Proveedor de prueba",
            lineIndex: 0,
            quantity: 1,
            unitCost: 11.6,
            currency: "MXN",
            received: 1
          }
        ]
      });
      const adv = { requestId: randomUUID(), orderId, issuedOn: "2025-12-20", gross: 60, reference: "A-1" };
      await Promise.all([store.advance(adv, "admin"), store.advance(adv, "admin")]);
      await assert.rejects(
        store.advance({ ...adv, requestId: randomUUID(), reference: "A-2" }, "admin"),
        /superarían/
      );
      const early = await store.reports("2025-12-01", "2025-12-31");
      assert.equal(early[0].income.sales, 0);
      assert.equal(early[0].balanceSheet.liabilities, 6000);
      const sale = {
        requestId: randomUUID(),
        reference: "F-1",
        orderId,
        issuedOn: "2026-01-02",
        dueOn: "2026-01-20",
        cost: 40,
        fiscalRef: randomUUID()
      };
      assert.equal((await store.sources({ type: "sale", search: "PRUEBA", page: 1 })).items.length, 1);
      const [first, again] = await Promise.all([
        store.sale(sale, "admin"),
        store.sale({ ...sale, requestId: randomUUID() }, "admin")
      ]);
      assert.equal(first.id, again.id);
      assert.equal(first.appliedAdvances, 6000);
      assert.equal(first.balance, 5600);
      assert.equal(first.items![0].name, "Termo");
      assert.equal((await store.sources({ type: "sale", search: "", page: 1 })).items.length, 0);
      await assert.rejects(
        store.advance({ ...adv, requestId: randomUUID(), gross: 1 }, "admin"),
        /facturado/
      );
      const payment = { requestId: randomUUID(), date: "2026-01-04", amount: 40, reference: "Banco" };
      const settled = await Promise.allSettled([
        store.pay(first.id, payment, "admin"),
        store.pay(first.id, { ...payment, requestId: randomUUID() }, "admin")
      ]);
      assert.equal(settled.filter((r) => r.status === "fulfilled").length, 1);
      const paid = await store.detail(first.id);
      assert.equal(paid.balance, 1600);
      assert.equal(paid.payments.length, 1);
      await store.pay(first.id, { ...payment, requestId: paid.payments[0].key }, "admin");
      await assert.rejects(
        store.pay(first.id, { ...payment, requestId: randomUUID(), date: "2026-01-03", amount: 5 }, "admin"),
        /saldo/
      );
      await Promise.all(
        [1, 2].map(() =>
          store.reverse(first.id, paid.payments[0].key, { date: "2026-02-01", reason: "Devuelto" }, "admin")
        )
      );
      assert.equal((await store.detail(first.id)).balance, 5600);
      const source = (await store.sources({ type: "purchase", search: "", page: 1 })).items.find(
        (item) => item.id === pid
      )!;
      const bookable = await store.purchaseLines(orderId, pid);
      assert.equal(bookable.length, 2);
      assert.equal(source.gross, 46.4);
      assert.equal(source.tax, 6.4);
      assert.equal(bookable.find(p => p.id === pid)?.gross, 4640);
      assert.equal(bookable.find(p => p.id === secondId)?.tax, null);
      await assert.rejects(store.purchase({ requestId: randomUUID(), orderId, purchaseId: pid, issuedOn: "2026-01-01",
        dueOn: "2026-01-10", reference: "IVA incorrecto", tax: 0 }, "admin"), /IVA debe coincidir/);
      assert.equal(source.id, pid);
      assert.match(source.label, /T-01/);
      const buy = await store.purchase(
        {
          requestId: randomUUID(),
          orderId,
          purchaseId: pid,
          additionalIds: [secondId],
          issuedOn: "2026-01-01",
          dueOn: "2026-01-10",
          reference: "P-1",
          tax: 8
        },
        "admin"
      );
      assert.equal(buy.gross, 5800);
      assert.equal((await store.sources({ type: "purchase", search: "", page: 1 })).items.length, 0);
      await assert.rejects(
        store.purchase(
          {
            requestId: randomUUID(),
            orderId,
            purchaseId: secondId,
            issuedOn: "2026-01-01",
            dueOn: "2026-01-10",
            reference: "P-2",
            tax: 1.6
          },
          "admin"
        ),
        /vinculada/
      );
      const vendorPayment = { ...payment, requestId: randomUUID(), amount: 20 };
      await store.pay(buy.id, vendorPayment, "admin");
      await assert.rejects(store.fiscal(buy.id, sale.fiscalRef), /otro documento/);
      const different = await store.expense(
        {
          requestId: randomUUID(),
          supplierId: supplier.toHexString(),
          currency: "USD",
          gross: 12,
          tax: 2,
          memo: "Flete",
          issuedOn: "2026-01-05",
          dueOn: "2026-01-08",
          reference: "EXP-1"
        },
        "admin"
      );
      await store.fiscal(different.id, randomUUID());
      const r = await store.reports("2026-01-01", "2026-01-31");
      const mxn = r.find((i) => i.currency === "MXN")!,
        usd = r.find((i) => i.currency === "USD")!;
      assert.equal(mxn.balanceSheet.difference, 0);
      assert.equal(usd.balanceSheet.difference, 0);
      assert.equal(mxn.income.profit, 6000);
      assert.equal(mxn.cashFlow.closing, 8000);
      assert.equal(mxn.balanceSheet.accounts.inventory, 1000);
      assert.equal(mxn.receivableAging[1], 1600);
      assert.equal(mxn.payableAging[1], 3800);
      assert.equal(usd.income.expenses, 1000);
      const feb = await store.journalPage("2026-02-01", "2026-02-01", 1);
      assert.equal(feb.items.length, 1);
      assert.equal(feb.items[0].memo, "Devuelto");
      const journal = await store.journalPage("2025-12-01", "2026-02-01", 1);
      assert.equal(journal.items.length, 7);
      assert.ok(journal.items.every((e) => e.lines.reduce((s, i) => s + i.amount, 0) === 0));
    } finally {
      if (db.databaseName === dbName) await db.dropDatabase();
      await mongoose.disconnect();
    }
  }
);
