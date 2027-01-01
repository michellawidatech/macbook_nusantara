/**
 * The P&L of ONE sale (owner ask 2026-12-08: *"add a feature to see the PnL
 * per invoice"* — a full small statement, not just a profit figure).
 * `saleProfitLoss` is the rule; it is built from the same pieces as the
 * period statement (`profitLoss`) and Profit per invoice (`invoiceProfits`),
 * so the three must agree on the sale they share.
 */
import { describe, expect, it } from "vitest";
import {
  invoiceProfits,
  monthPeriod,
  profitLoss,
  saleProfitLoss,
  salePnlSummary,
  type SaleProfitLoss,
} from "../src/lib/profitLoss.js";
import { salePnlRows } from "../src/components/SaleProfitLossView.js";
import { makeT } from "../src/i18n/translate.js";
import { costIndex } from "../src/lib/service.js";
import { getDb } from "../src/mock/store.js";
import type { MockDb } from "../src/mock/seed.js";

const MONTH = monthPeriod(new Date(2030, 0, 15));
const IN = new Date(2030, 0, 10, 10).toISOString();
const BACK = new Date(2030, 0, 18, 10).toISOString();
const ALL_TIME = { from: new Date(2000, 0, 1), until: new Date(2100, 0, 1) };

function empty(): MockDb {
  const db = structuredClone(getDb());
  db.orders = [];
  db.expenses = [];
  db.incomes = [];
  db.settlements = [];
  db.returns = [];
  return db;
}

/**
 * A Shopee sale of one unit (listed 10jt, sold 9jt) and two counted pieces,
 * a Rp200.000 discount code, a Rp50.000 delivery charge, a courier fee the
 * shop paid (ONGKIR) and Shopee's admin fee on the recorded payout.
 */
function shopeeSale() {
  const db = empty();
  const unit = db.units.find((u) => costIndex(db)(u).total > 0)!;
  const unitCost = costIndex(db)(unit).total;
  const sku = db.skus.find((k) => k.id !== unit.skuId)!;
  db.discounts.push({
    id: "disc-pnl",
    code: "HEMAT200",
  } as unknown as MockDb["discounts"][number]);
  db.stockMoves.push({
    id: "sm-pnl-sold",
    skuId: sku.id,
    locationId: "wh-1",
    qty: -2,
    cost: 100_000,
    type: "TERJUAL",
    at: IN,
    refCode: "SI-2030/01-000077",
    orderId: "o-sale-pnl",
    orderLineId: "l-sale-pnl",
    staff: "Test",
  });
  db.orders.push({
    id: "o-sale-pnl",
    code: "SI-2030/01-000077",
    ts: IN,
    customerId: null,
    serials: [unit.serial],
    prices: { [unit.serial]: 9_000_000 },
    listPrices: { [unit.serial]: 10_000_000 },
    lines: [{ id: "l-sale-pnl", skuId: sku.id, qty: 2, price: 150_000 }],
    discount: 200_000,
    discountId: "disc-pnl",
    source: "SHOPEE" as never,
    payMethod: "MARKETPLACE",
    settled: false,
    extra: 50_000,
    extraNote: "Delivery",
    payments: [
      {
        id: "pay-sale-pnl",
        method: "MARKETPLACE",
        channel: "SHOPEE",
        amount: 9_150_000,
        state: "PENDING",
        at: IN,
      },
    ],
    total: 9_000_000 + 300_000 - 200_000 + 50_000,
  } as MockDb["orders"][number]);
  db.settlements.push({
    id: "st-sale-pnl",
    paymentId: "pay-sale-pnl",
    orderId: "o-sale-pnl",
    channel: "Shopee",
    gross: 9_150_000,
    fees: [
      { id: "fee-1", kind: "COMMISSION", label: "Admin", amount: 480_000 },
    ],
    received: 8_670_000,
    at: IN,
    staff: "Test",
  } as unknown as MockDb["settlements"][number]);
  const expense = (
    id: string,
    kind: string,
    amount: number,
    orderId?: string,
  ) =>
    db.expenses.push({
      id,
      kind: kind as never,
      amount,
      date: "2030-01-12",
      method: "TRANSFER",
      ...(orderId ? { orderId } : {}),
    } as MockDb["expenses"][number]);
  expense("e-ongkir", "ONGKIR", 40_000, "o-sale-pnl");
  // Not this sale's: a cost of the month, and a refund the RETUR covers.
  expense("e-payroll", "PAYROLL", 3_000_000);
  expense("e-refund", "REFUND", 500_000, "o-sale-pnl");
  return { db, unit, unitCost, sku };
}

/** The unit and one of the two counted pieces brought back, on two returns. */
function addReturns(db: MockDb, unit: MockDb["units"][number]) {
  const order = db.orders[0]!;
  order.adjustments = [
    {
      id: "adj-u",
      type: "RETUR",
      code: "SG-2030/01-000001",
      amount: 8_800_000,
      reason: `Returned ${unit.serial}`,
      at: BACK,
    },
    {
      id: "adj-l",
      type: "RETUR",
      code: "SG-2030/01-000002",
      amount: 140_000,
      reason: "Returned 1 × mouse",
      at: BACK,
    },
  ];
  order.lines![0]!.returnedQty = 1;
  db.events.push({
    id: "ev-sale-pnl-back",
    serial: unit.serial,
    seq: 99_999,
    type: "RETUR_PELANGGAN",
    at: BACK,
    fromStatus: "TERJUAL",
    toStatus: "TERSEDIA",
    locationId: unit.locationId,
    refCode: "SG-2030/01-000001",
    staff: "Test",
  });
  db.stockMoves.push({
    id: "sm-sale-pnl-back",
    skuId: order.lines![0]!.skuId,
    locationId: "wh-1",
    qty: 1,
    cost: 100_000,
    type: "RETUR_PELANGGAN",
    at: BACK,
    refCode: "SG-2030/01-000002",
    orderId: order.id,
    orderLineId: "l-sale-pnl",
    staff: "Test",
  });
  return order;
}

const amount = (lines: SaleProfitLoss["revenue"], key: string) =>
  lines.find((l) => l.key === key)?.amount ?? 0;

describe("saleProfitLoss", () => {
  it("is the sale's own statement: revenue, cost of goods, the costs tied to it, net", () => {
    const { db, unitCost } = shopeeSale();
    const r = saleProfitLoss(db, "o-sale-pnl")!;

    expect(r.code).toBe("SI-2030/01-000077");
    expect(r.revenue.map((l) => l.key)).toEqual([
      "sales",
      "charges",
      "discounts",
      "returns",
    ]);
    // At the asking price; the bargain and the code are Potongan.
    expect(amount(r.revenue, "sales")).toBe(10_000_000 + 300_000);
    expect(amount(r.revenue, "discounts")).toBe(-1_000_000 - 200_000);
    expect(amount(r.revenue, "charges")).toBe(50_000);
    expect(amount(r.revenue, "returns")).toBe(0);
    expect(r.totalRevenue).toBe(9_150_000);

    // Each piece with its cost: the unit by serial, the counted line.
    const sold = r.cogs.find((l) => l.key === "cogsSold")!;
    expect(sold.amount).toBe(unitCost + 200_000);
    expect(sold.items.map((i) => i.amount)).toEqual([unitCost, 200_000]);
    expect(sold.items[0]!.description).toContain(db.orders[0]!.serials[0]!);
    expect(r.totalCogs).toBe(unitCost + 200_000);
    expect(r.grossProfit).toBe(9_150_000 - unitCost - 200_000);

    // Shopee's fee from the payout, and the courier the shop paid. Payroll
    // and the refund are not this sale's.
    expect(r.costs.map((l) => [l.key, l.amount])).toEqual([
      ["BIAYA_ADMIN", 480_000],
      ["ONGKIR", 40_000],
    ]);
    expect(r.totalCosts).toBe(520_000);
    expect(r.netProfit).toBe(r.grossProfit - 520_000);
    expect(r.margin).toBeCloseTo(r.netProfit / 9_150_000, 10);
    expect(r.feesPending).toBe(false);
    expect(r.missingCost).toEqual([]);
    expect(r.returned).toBe("COMPLETED");
  });

  it("summarises in the period statement's six lines, EBIT equal to net income (owner 2026-12-09)", () => {
    const { db } = shopeeSale();
    const r = saleProfitLoss(db, "o-sale-pnl")!;
    const s = salePnlSummary(r);
    expect(s.map((l) => [l.key, l.amount])).toEqual([
      ["revenue", r.totalRevenue],
      ["cogs", r.totalCogs],
      ["grossProfit", r.grossProfit],
      // The sale's selling costs are its operating expenses.
      ["operating", r.totalCosts],
      // One sale has no non-operating result: EBIT IS the net income.
      ["ebit", r.netProfit],
      ["netIncome", r.netProfit],
    ]);
    expect(s.at(-1)!.ofRevenue).toBeCloseTo(r.margin, 10);
  });

  it("agrees with Profit per invoice on revenue, cost and gross profit", () => {
    const { db } = shopeeSale();
    const r = saleProfitLoss(db, "o-sale-pnl")!;
    const [row] = invoiceProfits(db, MONTH);
    expect(row!.orderId).toBe("o-sale-pnl");
    expect(row!.revenue).toBe(r.totalRevenue);
    expect(row!.cost).toBe(r.totalCogs);
    expect(row!.profit).toBe(r.grossProfit);
    // The Per invoice tab's net figures are the faktur P&L's (2026-12-08).
    expect(row!.costs).toBe(r.totalCosts);
    expect(row!.netProfit).toBe(r.netProfit);
    expect(row!.netMargin).toBe(r.margin);
  });

  it("agrees with what the month's statement attributes to the sale", () => {
    const { db } = shopeeSale();
    const r = saleProfitLoss(db, "o-sale-pnl")!;
    const month = profitLoss(db, MONTH);
    const stmt = (key: string) =>
      [...month.revenue, ...month.cogs, ...month.operating].find(
        (l) => l.key === key,
      )!.amount;
    for (const key of ["sales", "charges", "discounts", "returns"])
      expect(amount(r.revenue, key)).toBe(stmt(key));
    expect(r.totalRevenue).toBe(month.totalRevenue);
    expect(r.totalCogs).toBe(month.totalCogs);
    expect(r.grossProfit).toBe(month.grossProfit);
    expect(amount(r.costs, "BIAYA_ADMIN")).toBe(stmt("BIAYA_ADMIN"));
    expect(amount(r.costs, "ONGKIR")).toBe(stmt("ONGKIR"));
  });

  it("takes a return off revenue and puts the pieces' cost back", () => {
    const { db, unit, unitCost } = shopeeSale();
    const order = addReturns(db, unit);

    const r = saleProfitLoss(db, order.id)!;
    expect(amount(r.revenue, "returns")).toBe(-8_940_000);
    expect(r.totalRevenue).toBe(9_150_000 - 8_940_000);
    expect(r.cogs.find((l) => l.key === "cogsReturned")!.amount).toBe(
      -unitCost - 100_000,
    );
    expect(r.totalCogs).toBe(100_000);
    expect(r.returned).toBe("PARTLY_RETURNED");

    // Profit per invoice reads the same sale the same way.
    const [row] = invoiceProfits(db, MONTH);
    expect(row!.revenue).toBe(r.totalRevenue);
    expect(row!.cost).toBe(r.totalCogs);
    expect(row!.profit).toBe(r.grossProfit);
    // And the statement, over every month the sale and its return touch.
    const all = profitLoss(db, ALL_TIME);
    const back = all.cogs.find((l) => l.key === "cogsReturned")!;
    expect(back.items.filter((i) => i.ref.startsWith("SG-2030/01"))).toEqual(
      r.cogs.find((l) => l.key === "cogsReturned")!.items,
    );
  });

  it("says when a payout is not itemised yet, and when a cost is unknown", () => {
    const { db } = shopeeSale();
    db.settlements = [];
    db.orders[0]!.serials.push("NO-SUCH-SERIAL");
    db.orders[0]!.prices["NO-SUCH-SERIAL"] = 1_000_000;
    const r = saleProfitLoss(db, "o-sale-pnl")!;
    expect(r.feesPending).toBe(true);
    expect(amount(r.costs, "BIAYA_ADMIN")).toBe(0);
    expect(r.missingCost.map((i) => i.description)).toEqual([
      expect.stringContaining("NO-SUCH-SERIAL"),
    ]);
  });

  it("is undefined for a sale that does not exist", () => {
    expect(saleProfitLoss(empty(), "nope")).toBeUndefined();
  });
});

/**
 * Made and making on a sale (owner ask 2026-12-09). Projected profit is the
 * net profit — what the sale makes once it is paid. Realised profit is what
 * the money collected so far covers: the net profit less what is still
 * outstanding, so it equals the projection once the bill is paid and can be
 * below zero while most of it is not.
 */
function cashSale(payments: MockDb["orders"][number]["payments"]) {
  const db = empty();
  const unit = db.units.find((u) => costIndex(db)(u).total > 0)!;
  const unitCost = costIndex(db)(unit).total;
  db.orders.push({
    id: "o-cash-pnl",
    code: "SI-2030/01-000078",
    ts: IN,
    customerId: null,
    serials: [unit.serial],
    prices: { [unit.serial]: 9_000_000 },
    discount: 0,
    source: "OFFLINE",
    payMethod: "TUNAI",
    settled: false,
    total: 9_000_000,
    payments,
  } as MockDb["orders"][number]);
  return { db, unit, unitCost, order: db.orders[0]! };
}

describe("realised and projected profit", () => {
  it("is the projection less what is outstanding, on a half-paid sale", () => {
    const { db, unitCost } = cashSale([
      {
        id: "p-half",
        method: "TUNAI",
        amount: 4_500_000,
        state: "SETTLED",
        at: IN,
      },
      {
        id: "p-due",
        method: "TUNAI",
        amount: 4_500_000,
        state: "DUE",
        at: IN,
        dueAt: "2030-02-10",
      },
    ]);
    const r = saleProfitLoss(db, "o-cash-pnl")!;
    expect(r.netProfit).toBe(9_000_000 - unitCost);
    expect(r.bill).toBe(9_000_000);
    expect(r.collected).toBe(4_500_000);
    expect(r.outstanding).toBe(4_500_000);
    expect(r.realisedProfit).toBe(4_500_000 - unitCost);
    expect(r.realisedProfit).toBe(r.netProfit - r.outstanding);
    const [row] = invoiceProfits(db, MONTH);
    expect(row!.realisedProfit).toBe(r.realisedProfit);
    expect(row!.collected).toBe(4_500_000);
    expect(row!.outstanding).toBe(4_500_000);
  });

  it("is below zero while most of the bill is unpaid", () => {
    const { db, unitCost } = cashSale([
      {
        id: "p-dp",
        method: "TUNAI",
        amount: 500_000,
        state: "SETTLED",
        at: IN,
      },
    ]);
    const r = saleProfitLoss(db, "o-cash-pnl")!;
    // Nothing recorded for the rest: an unaccounted 8.5jt is outstanding.
    expect(r.outstanding).toBe(8_500_000);
    expect(r.realisedProfit).toBe(500_000 - unitCost);
    expect(r.realisedProfit).toBeLessThan(0);
  });

  it("equals the projection once the sale is fully paid", () => {
    const { db } = cashSale([
      {
        id: "p-all",
        method: "TUNAI",
        amount: 9_000_000,
        state: "SETTLED",
        at: IN,
      },
    ]);
    const r = saleProfitLoss(db, "o-cash-pnl")!;
    expect(r.collected).toBe(9_000_000);
    expect(r.outstanding).toBe(0);
    expect(r.realisedProfit).toBe(r.netProfit);
  });

  it("counts a trade-in as paid, as the sale's balance does", () => {
    const { db } = cashSale([
      {
        id: "p-ti",
        method: "TUKAR_TAMBAH",
        amount: 3_000_000,
        state: "SETTLED",
        at: IN,
        inBalance: false,
      },
      {
        id: "p-rest",
        method: "TUNAI",
        amount: 6_000_000,
        state: "SETTLED",
        at: IN,
      },
    ]);
    const r = saleProfitLoss(db, "o-cash-pnl")!;
    expect(r.collected).toBe(9_000_000);
    expect(r.realisedProfit).toBe(r.netProfit);
  });

  it("takes a refund off what was collected", () => {
    const { db, order, unitCost } = cashSale([
      {
        id: "p-all",
        method: "TUNAI",
        amount: 9_000_000,
        state: "SETTLED",
        at: IN,
      },
    ]);
    order.refunds = [
      { id: "rf-1", method: "TUNAI", amount: 2_000_000, at: BACK },
    ];
    let r = saleProfitLoss(db, "o-cash-pnl")!;
    // Handed back with nothing taken off the bill: 2jt is owed again.
    expect(r.collected).toBe(7_000_000);
    expect(r.outstanding).toBe(2_000_000);
    expect(r.realisedProfit).toBe(r.netProfit - 2_000_000);

    // With the return that the refund paid for, the bill comes down too.
    order.adjustments = [
      {
        id: "adj-rf",
        type: "RETUR",
        code: "SG-2030/01-000009",
        amount: 2_000_000,
        reason: "Partial refund",
        at: BACK,
      },
    ];
    r = saleProfitLoss(db, "o-cash-pnl")!;
    expect(r.bill).toBe(7_000_000);
    expect(r.collected).toBe(7_000_000);
    expect(r.outstanding).toBe(0);
    expect(r.netProfit).toBe(7_000_000 - unitCost);
    expect(r.realisedProfit).toBe(r.netProfit);
  });

  it("counts money a marketplace holds for the sale as collected", () => {
    const { db } = shopeeSale();
    const r = saleProfitLoss(db, "o-sale-pnl")!;
    expect(r.outstanding).toBe(0);
    expect(r.realisedProfit).toBe(r.netProfit);
  });
});

describe("every sale's statement, added up", () => {
  it("is the statement of all time, less the takings entered by hand", () => {
    const db = structuredClone(getDb());
    const all = profitLoss(db, ALL_TIME);
    const each = db.orders.map((o) => saleProfitLoss(db, o.id)!);
    const total = (f: (s: SaleProfitLoss) => number) =>
      each.reduce((n, s) => n + f(s), 0);
    const outside = all.revenue.find((l) => l.key === "outsideSales")!.amount;
    expect(each.length).toBeGreaterThan(0);
    expect(total((s) => s.totalRevenue)).toBe(all.totalRevenue - outside);
    expect(total((s) => s.totalCogs)).toBe(all.totalCogs);
    expect(total((s) => s.grossProfit)).toBe(all.grossProfit - outside);
  });
});

/**
 * The sale's P&L as a table (owner 2026-12-09: *"I think should make this a
 * table as well"*): a row per item, the charges and returns as rows, and a
 * total row that is the statement's own totals — the rows are the same
 * numbers cut the other way, so they must add up to it.
 */
describe("the sale's P&L table", () => {
  const t = makeT("en");
  const sums = (rows: ReturnType<typeof salePnlRows>) => {
    const body = rows.filter((x) => x.kind !== "total");
    const add = (f: (x: (typeof body)[number]) => number | undefined) =>
      body.reduce((n, x) => n + (f(x) ?? 0), 0);
    return {
      revenue: add((x) => x.revenue),
      cost: add((x) => x.cost),
      profit: add((x) => x.profit),
      total: rows.find((x) => x.kind === "total")!,
    };
  };
  const agrees = (r: SaleProfitLoss) => {
    const s = sums(salePnlRows(r, t));
    expect(s.revenue).toBe(r.totalRevenue);
    expect(s.cost).toBe(r.totalCogs);
    expect(s.profit).toBe(r.grossProfit);
    expect(s.total.revenue).toBe(r.totalRevenue);
    expect(s.total.cost).toBe(r.totalCogs);
    expect(s.total.profit).toBe(r.grossProfit);
  };

  it("has a row per item with its share of the discount code, and the charge", () => {
    const { db, unit, unitCost } = shopeeSale();
    const r = saleProfitLoss(db, "o-sale-pnl")!;
    const rows = salePnlRows(r, t);
    const [u, line] = rows;
    // The code (Rp200.000) split by price over 9jt and 300rb.
    expect(u).toMatchObject({
      kind: "item",
      sub: unit.serial,
      sale: 10_000_000,
      discount: 1_000_000 + 193_548,
      revenue: 9_000_000 - 193_548,
      cost: unitCost,
    });
    expect(line).toMatchObject({
      kind: "item",
      sub: "×2",
      sale: 300_000,
      discount: 6_452,
      revenue: 300_000 - 6_452,
      cost: 200_000,
    });
    expect(r.codeRemainder).toBe(0);
    expect(rows.find((x) => x.kind === "charge")).toMatchObject({
      label: "Delivery",
      revenue: 50_000,
    });
    // Sale price and discount add up to the statement's Sales and Discounts.
    const total = rows.find((x) => x.kind === "total")!;
    expect(total.sale).toBe(amount(r.revenue, "sales"));
    expect(-total.discount!).toBe(amount(r.revenue, "discounts"));
    agrees(r);
  });

  it("puts the discount code's rounding on a row of its own", () => {
    const { db, unit } = shopeeSale();
    const order = db.orders[0]!;
    // Two pieces worth the same, a code of Rp1: each rounds to Rp1.
    order.prices[unit.serial] = 300_000;
    order.listPrices![unit.serial] = 300_000;
    order.discount = 1;
    const r = saleProfitLoss(db, order.id)!;
    expect(r.codeRemainder).toBe(-1);
    expect(salePnlRows(r, t).find((x) => x.kind === "code")).toMatchObject({
      label: "Discount code HEMAT200",
      revenue: 1,
    });
    agrees(r);
  });

  it("shows the returns, and what came back into stock, as rows", () => {
    const { db, unit, unitCost } = shopeeSale();
    const order = addReturns(db, unit);
    const r = saleProfitLoss(db, order.id)!;
    const rows = salePnlRows(r, t);
    expect(
      rows.filter((x) => x.kind === "item").map((x) => x.returnedQty),
    ).toEqual([1, 1]);
    expect(rows.filter((x) => x.kind === "return")).toMatchObject([
      { label: "Return SG-2030/01-000001", revenue: -8_800_000 },
      { label: "Return SG-2030/01-000002", revenue: -140_000 },
    ]);
    expect(rows.filter((x) => x.kind === "back").map((x) => x.cost)).toEqual([
      -unitCost,
      -100_000,
    ]);
    agrees(r);
  });
});
