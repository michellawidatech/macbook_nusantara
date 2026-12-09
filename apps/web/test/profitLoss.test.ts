/**
 * Profit & Loss (owner ask 2026-10-23) — `lib/profitLoss.ts` is the rule.
 * A copy of the demo store with its money emptied and one month in 2030, so
 * every figure below is put there by the test.
 */
import { describe, expect, it } from "vitest";
import {
  monthPeriod,
  monthlyProfitLoss,
  pnlSummary,
  profitLoss,
  unitProfits,
} from "../src/lib/profitLoss.js";
import { costIndex } from "../src/lib/service.js";
import { getDb } from "../src/mock/store.js";
import type { MockDb } from "../src/mock/seed.js";

const MONTH = monthPeriod(new Date(2030, 0, 15));
const IN = new Date(2030, 0, 10, 10).toISOString();
const OUT = new Date(2030, 1, 3, 10).toISOString();

function empty(): MockDb {
  const db = structuredClone(getDb());
  db.orders = [];
  db.expenses = [];
  db.incomes = [];
  db.settlements = [];
  db.returns = [];
  return db;
}

const line = (r: ReturnType<typeof profitLoss>, key: string) =>
  [
    ...r.revenue,
    ...r.cogs,
    ...r.operating,
    ...r.otherIncome,
    ...r.otherExpense,
  ].find((l) => l.key === key)!.amount;

describe("profit & loss", () => {
  it("is revenue at list, the bargain and the code discount off it, and the unit's cost", () => {
    const db = empty();
    const unit = db.units[0]!;
    const cost = costIndex(db)(unit).total;
    db.orders.push({
      id: "o-pnl",
      code: "SI-2030/01-000001",
      ts: IN,
      customerId: null,
      serials: [unit.serial],
      prices: { [unit.serial]: 9_000_000 },
      listPrices: { [unit.serial]: 10_000_000 },
      discount: 200_000,
      source: "OFFLINE" as never,
      payMethod: "TUNAI",
      settled: true,
      extra: 50_000,
      total: 8_850_000,
    } as MockDb["orders"][number]);

    const r = profitLoss(db, MONTH);
    expect(r.sales).toBe(1);
    expect(line(r, "sales")).toBe(10_000_000);
    expect(line(r, "discounts")).toBe(-1_200_000);
    expect(line(r, "charges")).toBe(50_000);
    // Revenue is what the sale's bill says.
    expect(r.totalRevenue).toBe(8_850_000);
    expect(line(r, "cogsSold")).toBe(cost);
    expect(r.grossProfit).toBe(8_850_000 - cost);
    expect(r.netProfit).toBe(r.grossProfit);
  });

  it("counts operating costs and other income, and leaves what is not profit out", () => {
    const db = empty();
    const day = "2030-01-20";
    const exp = (kind: string, amount: number) =>
      db.expenses.push({
        id: `e-${kind}`,
        kind: kind as never,
        amount,
        date: day,
        method: "TUNAI",
      } as MockDb["expenses"][number]);
    exp("PAYROLL", 3_000_000);
    exp("RENT", 1_000_000);
    exp("BUNGA", 20_000);
    // A bank's fee is an operating cost on its own line (2026-10-27).
    exp("BIAYA_ADMIN", 6_500);
    // A courier kept as the shop's own cost (2026-10-30).
    exp("ONGKIR", 40_000);
    // Not costs: stock bought, money moved, a refund the RETUR already counts.
    exp("SUPPLIER", 50_000_000);
    exp("TRANSFER", 2_000_000);
    exp("REFUND", 500_000);
    db.incomes.push({
      id: "i-bunga",
      reason: "BUNGA",
      amount: 5_000,
      date: day,
      method: "TRANSFER",
    } as MockDb["incomes"][number]);
    db.incomes.push({
      id: "i-transfer",
      reason: "TRANSFER",
      amount: 2_000_000,
      date: day,
      method: "TUNAI",
    } as MockDb["incomes"][number]);
    // Outside the month.
    db.expenses.push({
      id: "e-feb",
      kind: "PAYROLL",
      amount: 9_999,
      date: OUT.slice(0, 10),
      method: "TUNAI",
    } as MockDb["expenses"][number]);

    const r = profitLoss(db, MONTH);
    expect(r.totalOperating).toBe(4_046_500);
    expect(line(r, "BIAYA_ADMIN")).toBe(6_500);
    expect(line(r, "ONGKIR")).toBe(40_000);
    // Listed after the running costs. The marketplace payouts no longer have a
    // line of their own (2026-10-30) — see the next test.
    expect(r.operating.map((l) => l.key).slice(-2)).toEqual([
      "BIAYA_ADMIN",
      "ONGKIR",
    ]);
    expect(r.operating.some((l) => l.key === "marketplaceFees")).toBe(false);
    expect(line(r, "interestIn")).toBe(5_000);
    expect(line(r, "interestOut")).toBe(20_000);
    expect(r.totalOther).toBe(5_000 - 20_000);
    expect(r.netProfit).toBe(-4_046_500 + 5_000 - 20_000);
  });

  it("leaves old-system debts and the owner's capital out of every line (2026-12-07)", () => {
    // Owner: an old-system customer's payment for Macs was typed as a
    // mismatch and an old-system receivable as interest, and P&L showed both
    // as income. Units are bought and sold; these two categories are money
    // moving, never profit.
    const db = empty();
    const day = "2030-01-20";
    db.expenses.push({
      id: "e-payroll",
      kind: "PAYROLL",
      amount: 3_000_000,
      date: day,
      method: "TUNAI",
    } as MockDb["expenses"][number]);
    db.incomes.push({
      id: "i-bunga",
      reason: "BUNGA",
      amount: 5_000,
      date: day,
      method: "TRANSFER",
    } as MockDb["incomes"][number]);
    const before = profitLoss(db, MONTH);

    for (const reason of ["SISTEM_LAMA", "MODAL"])
      db.incomes.push({
        id: `i-${reason}`,
        reason: reason as never,
        amount: 50_000_000,
        date: day,
        method: "TRANSFER",
      } as MockDb["incomes"][number]);
    for (const kind of ["SISTEM_LAMA", "MODAL"])
      db.expenses.push({
        id: `e-${kind}`,
        kind: kind as never,
        amount: 20_000_000,
        date: day,
        method: "TRANSFER",
      } as MockDb["expenses"][number]);
    const after = profitLoss(db, MONTH);

    expect(after).toEqual(before);
    expect(after.netProfit).toBe(-3_000_000 + 5_000);
  });

  it("puts what a marketplace kept on the same line as a bank's fees (2026-10-30)", () => {
    const db = empty();
    const unit = db.units[0]!;
    db.orders.push({
      id: "o-shopee",
      code: "SI-2030/01-000009",
      ts: IN,
      customerId: null,
      serials: [unit.serial],
      prices: { [unit.serial]: 5_000_000 },
      listPrices: { [unit.serial]: 5_000_000 },
      discount: 0,
      source: "SHOPEE" as never,
      payMethod: "MARKETPLACE",
      settled: true,
      extra: 0,
      total: 5_000_000,
    } as MockDb["orders"][number]);
    db.settlements.push({
      orderId: "o-shopee",
      channel: "Shopee",
      fees: [{ id: "f1", kind: "COMMISSION", amount: 300_000 }],
    } as unknown as MockDb["settlements"][number]);
    db.expenses.push({
      id: "e-adm",
      kind: "BIAYA_ADMIN",
      amount: 6_500,
      date: "2030-01-20",
      method: "TRANSFER",
    } as MockDb["expenses"][number]);
    const r = profitLoss(db, MONTH);
    expect(line(r, "BIAYA_ADMIN")).toBe(306_500);
  });

  it("counts a paid service charge once — in the unit's cost, never as operating (2026-10-26)", () => {
    const db = empty();
    const unit = db.units[0]!;
    db.services = [
      {
        id: "svc-pnl",
        serial: unit.serial,
        fromLocationId: unit.locationId,
        openedAt: IN,
        arrivedAt: IN,
        fees: [
          {
            id: "sf-pnl",
            kind: "LABOUR",
            amount: 800_000,
            at: IN,
            staff: "Test",
          },
        ],
        raisedBy: "QC",
        staff: "Test",
      } as MockDb["services"][number],
    ];
    // The charge was paid: an expense of kind UNIT names it.
    db.expenses.push({
      id: "e-unit",
      kind: "UNIT",
      amount: 800_000,
      date: "2030-01-10",
      method: "TRANSFER",
      serviceFeeId: "sf-pnl",
    });
    const cost = costIndex(db)(unit).total;
    db.orders.push({
      id: "o-pnl-unit",
      code: "SI-2030/01-000002",
      ts: IN,
      customerId: null,
      serials: [unit.serial],
      prices: { [unit.serial]: 9_000_000 },
      listPrices: { [unit.serial]: 9_000_000 },
      discount: 0,
      source: "OFFLINE" as never,
      payMethod: "TUNAI",
      settled: true,
      total: 9_000_000,
    } as MockDb["orders"][number]);

    const r = profitLoss(db, MONTH);
    expect(line(r, "cogsSold")).toBe(cost);
    expect(r.totalOperating).toBe(0);
    expect(r.totalOther).toBe(0);
    expect(r.netProfit).toBe(9_000_000 - cost);
  });

  it("takes a return off on its own date, and puts the unit's cost back", () => {
    const db = empty();
    const unit = db.units[0]!;
    const cost = costIndex(db)(unit).total;
    db.orders.push({
      id: "o-old",
      code: "SI-2029/12-000001",
      ts: new Date(2029, 11, 20).toISOString(),
      customerId: null,
      serials: [unit.serial],
      prices: { [unit.serial]: 5_000_000 },
      discount: 0,
      source: "OFFLINE" as never,
      payMethod: "TUNAI",
      settled: true,
      total: 5_000_000,
      adjustments: [
        {
          id: "adj",
          type: "RETUR",
          code: "SG-2030/01-000001",
          amount: 4_800_000,
          reason: "Returned",
          at: IN,
        },
      ],
    } as MockDb["orders"][number]);
    db.events.push({
      id: "ev-ret",
      serial: unit.serial,
      seq: 9_999,
      type: "RETUR_PELANGGAN",
      at: IN,
      toStatus: "TERSEDIA",
      locationId: unit.locationId,
      refCode: "SG-2030/01-000001",
      staff: "Test",
    } as MockDb["events"][number]);

    const r = profitLoss(db, MONTH);
    expect(r.sales).toBe(0);
    expect(line(r, "returns")).toBe(-4_800_000);
    expect(line(r, "cogsReturned")).toBe(-cost);
    expect(r.grossProfit).toBe(-4_800_000 + cost);

    // Taken back since: the unit went out again, so no cost comes back.
    db.returns.push({
      id: "r",
      code: "SG-2030/01-000001",
      kind: "CUSTOMER",
      serial: unit.serial,
      reason: "x",
      date: "2030-01-10",
      status: "CANCELLED",
    });
    expect(line(profitLoss(db, MONTH), "cogsReturned")).toBe(0);
  });

  it("nets an unpaid sale returned in the same month to nothing", () => {
    // Owner ask 2026-10-26: Debit Sales Returns / Credit Accounts Receivable,
    // Debit Inventory / Credit COGS. Nobody paid, the unit came back, and the
    // month must show neither a sale nor its cost.
    const db = empty();
    const unit = db.units[0]!;
    const cost = costIndex(db)(unit).total;
    db.orders.push({
      id: "o-unpaid",
      code: "SI-2030/01-000002",
      ts: IN,
      customerId: null,
      serials: [unit.serial],
      prices: { [unit.serial]: 6_000_000 },
      discount: 0,
      source: "OFFLINE" as never,
      payMethod: "TUNAI",
      settled: true,
      total: 6_000_000,
      // The return cancelled the DUE part, so nothing is left on the list.
      payments: [],
      adjustments: [
        {
          id: "adj-unpaid",
          type: "RETUR",
          code: "SG-2030/01-000002",
          amount: 6_000_000,
          reason: "Returned",
          at: new Date(2030, 0, 12, 10).toISOString(),
        },
      ],
    } as MockDb["orders"][number]);
    db.events.push({
      id: "ev-unpaid-back",
      serial: unit.serial,
      seq: 9_998,
      type: "RETUR_PELANGGAN",
      at: new Date(2030, 0, 12, 10).toISOString(),
      toStatus: "TERSEDIA",
      locationId: unit.locationId,
      refCode: "SG-2030/01-000002",
      staff: "Test",
    } as MockDb["events"][number]);

    const r = profitLoss(db, MONTH);
    expect(line(r, "sales")).toBe(6_000_000);
    expect(line(r, "returns")).toBe(-6_000_000);
    expect(r.totalRevenue).toBe(0);
    expect(line(r, "cogsSold")).toBe(cost);
    expect(line(r, "cogsReturned")).toBe(-cost);
    expect(r.grossProfit).toBe(0);
  });

  it("lists the transactions behind every line, adding up to it", () => {
    const db = structuredClone(getDb());
    const p = monthPeriod(new Date());
    const r = profitLoss(db, p);
    for (const l of [
      ...r.revenue,
      ...r.cogs,
      ...r.operating,
      ...r.otherIncome,
      ...r.otherExpense,
    ])
      expect(l.items.reduce((n, i) => n + i.amount, 0)).toBe(l.amount);
    expect(r.revenue[0]!.items.length).toBeGreaterThan(0);
  });

  it("averages profit per unit per product, the discount code shared by price", () => {
    const db = empty();
    const sku = db.units.find(
      (u) => db.units.filter((x) => x.skuId === u.skuId).length >= 2,
    )!.skuId;
    const [a, b] = db.units.filter((u) => u.skuId === sku);
    const cost = costIndex(db);
    db.orders.push({
      id: "o-avg",
      code: "SI-2030/01-000002",
      ts: IN,
      customerId: null,
      serials: [a!.serial, b!.serial],
      prices: { [a!.serial]: 6_000_000, [b!.serial]: 4_000_000 },
      discount: 1_000_000,
      source: "OFFLINE" as never,
      payMethod: "TUNAI",
      settled: true,
      total: 9_000_000,
    } as MockDb["orders"][number]);
    const [row] = unitProfits(db, MONTH);
    const spent = cost(a!).total + cost(b!).total;
    expect(row!.sold).toBe(2);
    expect(row!.revenue).toBe(9_000_000);
    expect(row!.profit).toBe(9_000_000 - spent);
    expect(row!.perUnit).toBe(Math.round((9_000_000 - spent) / 2));
  });

  describe("stock adjustments count only a real loss (owner 2026-12-07)", () => {
    // Two iPads adjusted out as "Internal Use" showed as Rp 19.6 jt of
    // "Penyesuaian barang". The shop bought them and keeps them: an asset,
    // not a loss. Only a reason switched to "counts as a loss" is one.
    const AT = new Date(2030, 0, 1, 9).toISOString();
    const BACK = new Date(2030, 0, 20, 9).toISOString();

    /** A unit on the shelf, moved to HILANG by `type` at AT. */
    function goneUnit(db: MockDb, type: string) {
      const unit = db.units.find((u) => u.status === "TERSEDIA")!;
      const seq = Math.max(
        0,
        ...db.events.filter((e) => e.serial === unit.serial).map((e) => e.seq),
      );
      db.events.push({
        id: `ev-pnl-${type}`,
        serial: unit.serial,
        seq: seq + 1,
        type,
        at: AT,
        fromStatus: "TERSEDIA",
        toStatus: "HILANG",
        locationId: unit.locationId,
        note: "Adjusted out — Internal Use — Hilang",
        staff: "Test",
      });
      unit.status = "HILANG";
      return { unit, seq: seq + 1, cost: costIndex(db)(unit).total };
    }

    function adjustedOut(db: MockDb, reasonId: string) {
      const g = goneUnit(db, "KOREKSI");
      db.adjustments.unshift({
        id: "adj-pnl",
        serial: g.unit.serial,
        description: "",
        reasonId,
        at: AT,
        staff: "Test",
        kind: "OUT",
        batchId: "adjb-pnl",
      });
      return g;
    }

    function adjustedBackIn(
      db: MockDb,
      g: { unit: MockDb["units"][number]; seq: number },
      reasonId: string,
    ) {
      db.events.push({
        id: "ev-pnl-back",
        serial: g.unit.serial,
        seq: g.seq + 1,
        type: "KOREKSI",
        at: BACK,
        fromStatus: "HILANG",
        toStatus: "TERSEDIA",
        locationId: g.unit.locationId,
        staff: "Test",
      });
      db.adjustments.unshift({
        id: "adj-pnl-back",
        serial: g.unit.serial,
        description: "",
        reasonId,
        at: BACK,
        staff: "Test",
        kind: "IN",
        batchId: "adjb-pnl-back",
      });
    }

    const reason = (db: MockDb, id: string, countsAsLoss: boolean) => {
      db.reasons.find((r) => r.id === id)!.countsAsLoss = countsAsLoss;
      return id;
    };

    it("leaves a unit adjusted out under a reason that is not a loss out", () => {
      const db = empty();
      adjustedOut(db, reason(db, "rsn-adj-internal", false));
      const r = profitLoss(db, MONTH);
      expect(line(r, "stockAdjust")).toBe(0);
      expect(r.netProfit).toBe(0);
    });

    it("leaves its undo out too, so the month nets to nothing", () => {
      const db = empty();
      const g = adjustedOut(db, reason(db, "rsn-adj-internal", false));
      adjustedBackIn(db, g, "rsn-adj-internal");
      expect(line(profitLoss(db, MONTH), "stockAdjust")).toBe(0);
    });

    it("counts a unit adjusted out under a loss reason at cost, and its return back", () => {
      const db = empty();
      const g = adjustedOut(db, reason(db, "rsn-adj-internal", true));
      expect(g.cost).toBeGreaterThan(0);
      const r = profitLoss(db, MONTH);
      expect(line(r, "stockAdjust")).toBe(g.cost);
      expect(r.netProfit).toBe(-g.cost);
      // Found again — under whichever reason — gives back what the loss took.
      adjustedBackIn(db, g, reason(db, "rsn-adj-service", false));
      expect(line(profitLoss(db, MONTH), "stockAdjust")).toBe(0);
    });

    it("still counts a stock-count shortage, which no adjustment wrote", () => {
      const db = empty();
      const g = goneUnit(db, "OPNAME_HILANG");
      expect(line(profitLoss(db, MONTH), "stockAdjust")).toBe(g.cost);
    });

    it("counts a counted product's correction only under a loss reason; a count always", () => {
      const db = empty();
      const sku = db.skus[0]!.id;
      const move = (
        id: string,
        type: "KOREKSI" | "OPNAME",
        reasonId?: string,
      ): MockDb["stockMoves"][number] => ({
        id,
        skuId: sku,
        locationId: "wh-1",
        qty: -2,
        cost: 100_000,
        type,
        at: AT,
        ...(reasonId ? { reasonId } : {}),
        staff: "Test",
      });
      db.stockMoves.push(
        move("sm-pnl-use", "KOREKSI", reason(db, "rsn-adj-internal", false)),
      );
      expect(line(profitLoss(db, MONTH), "stockAdjust")).toBe(0);
      db.stockMoves.push(
        move("sm-pnl-lost", "KOREKSI", reason(db, "rsn-adj-service", true)),
        move("sm-pnl-count", "OPNAME"),
      );
      expect(line(profitLoss(db, MONTH), "stockAdjust")).toBe(400_000);
    });
  });

  it("gives twelve months, oldest first, each its own statement", () => {
    const db = structuredClone(getDb());
    const now = new Date();
    const months = monthlyProfitLoss(db, now, 12);
    expect(months).toHaveLength(12);
    expect(months.at(-1)!.month.getMonth()).toBe(now.getMonth());
    const r = profitLoss(db, monthPeriod(now));
    // The six summary figures, in the summary's order (owner 2026-12-09).
    const { revenue, cogs, grossProfit, operating, ebit, netProfit } =
      months.at(-1)!;
    expect([revenue, cogs, grossProfit, operating, ebit, netProfit]).toEqual([
      r.totalRevenue,
      r.totalCogs,
      r.grossProfit,
      r.totalOperating,
      r.operatingProfit,
      r.netProfit,
    ]);
  });

  describe("the six-line summary (owner 2026-12-09)", () => {
    // "Make sure the PnL covers these: Revenue, COGS, GP, Opex, EBIT, Net
    // income — in order."
    function month(): MockDb {
      const db = empty();
      const unit = db.units[0]!;
      db.orders.push({
        id: "o-six",
        code: "SI-2030/01-000006",
        ts: IN,
        customerId: null,
        serials: [unit.serial],
        prices: { [unit.serial]: 12_000_000 },
        listPrices: { [unit.serial]: 12_000_000 },
        discount: 0,
        source: "OFFLINE" as never,
        payMethod: "TUNAI",
        settled: true,
        total: 12_000_000,
      } as MockDb["orders"][number]);
      const exp = (kind: string, amount: number) =>
        db.expenses.push({
          id: `e-${kind}`,
          kind: kind as never,
          amount,
          date: "2030-01-20",
          method: "TUNAI",
        } as MockDb["expenses"][number]);
      exp("PAYROLL", 1_500_000);
      exp("RENT", 500_000);
      exp("BUNGA", 30_000);
      db.incomes.push({
        id: "i-bunga",
        reason: "BUNGA",
        amount: 10_000,
        date: "2030-01-20",
        method: "TRANSFER",
      } as MockDb["incomes"][number]);
      return db;
    }

    it("is Revenue, COGS, Gross profit, Opex, EBIT and Net income, in order, as the totals", () => {
      const r = profitLoss(month(), MONTH);
      const s = pnlSummary(r);
      expect(s.map((l) => l.key)).toEqual([
        "revenue",
        "cogs",
        "grossProfit",
        "operating",
        "ebit",
        "netIncome",
      ]);
      expect(s.map((l) => l.amount)).toEqual([
        r.totalRevenue,
        r.totalCogs,
        r.grossProfit,
        r.totalOperating,
        r.operatingProfit,
        r.netProfit,
      ]);
      // COGS and Opex are taken off (printed in brackets); the three results
      // are subtotals.
      expect(s.filter((l) => l.deduct).map((l) => l.key)).toEqual([
        "cogs",
        "operating",
      ]);
      expect(s.filter((l) => l.subtotal).map((l) => l.key)).toEqual([
        "grossProfit",
        "ebit",
        "netIncome",
      ]);
    });

    it("has EBIT = gross profit − Opex and net income = EBIT + other income − other expense", () => {
      const r = profitLoss(month(), MONTH);
      const by = Object.fromEntries(pnlSummary(r).map((l) => [l.key, l]));
      expect(r.totalOperating).toBe(2_000_000);
      expect(by.ebit!.amount).toBe(r.grossProfit - r.totalOperating);
      const otherIn = r.otherIncome.reduce((n, l) => n + l.amount, 0);
      const otherOut = r.otherExpense.reduce((n, l) => n + l.amount, 0);
      expect(otherIn).toBe(10_000);
      expect(otherOut).toBe(30_000);
      expect(by.netIncome!.amount).toBe(by.ebit!.amount + otherIn - otherOut);
    });

    it("gives each line as a share of revenue", () => {
      const r = profitLoss(month(), MONTH);
      // Signed as it adds up: a cost takes its share off.
      for (const l of pnlSummary(r))
        expect(l.ofRevenue).toBeCloseTo(
          (l.deduct ? -l.amount : l.amount) / r.totalRevenue,
          10,
        );
      expect(pnlSummary(r)[0]!.ofRevenue).toBe(1);
      expect(
        pnlSummary(profitLoss(empty(), MONTH)).every((l) => l.ofRevenue === 0),
      ).toBe(true);
    });
  });
});
