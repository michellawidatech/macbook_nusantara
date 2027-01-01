/**
 * The P&L of ONE purchase invoice (owner ask 2026-12-08: *"have a tab to see
 * the inbound and invoice in the PnL page, then in inbound"*). What the
 * machines a PI bought have earned so far, what they cost, what is still on
 * the shelf and what was lost — `inboundProfitLoss` is the rule, and it reads
 * every sold unit through the same pieces as the Statement and the faktur's
 * own P&L (`saleProfitLoss`), so the per-inbound profit of a sold unit IS its
 * gross profit there.
 */
import { describe, expect, it } from "vitest";
import { inboundProfitLoss, inboundProfits } from "../src/lib/inboundProfit.js";
import {
  invoiceProfits,
  monthPeriod,
  profitLoss,
  saleProfitLoss,
  unitProfits,
} from "../src/lib/profitLoss.js";
import { costIndex } from "../src/lib/service.js";
import { getDb } from "../src/mock/store.js";
import type { MockDb } from "../src/mock/seed.js";

const MONTH = monthPeriod(new Date(2030, 0, 15));
const BOUGHT = new Date(2030, 0, 5, 10).toISOString();
const SOLD = new Date(2030, 0, 10, 10).toISOString();
const BACK = new Date(2030, 0, 12, 10).toISOString();
const RESOLD = new Date(2030, 0, 14, 10).toISOString();

type Unit = MockDb["units"][number];
type Order = MockDb["orders"][number];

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
 * PI-2030/01-000001: three machines at Rp5.000.000 each, Rp300.000 shipping
 * and Rp150.000 tax spread over them (Rp150.000 each). A sold on a sale with
 * a machine from elsewhere and a Rp500.000 discount code; B on the shelf; C
 * on the shelf with Rp400.000 written off its value.
 */
function invoice() {
  const db = empty();
  const supplier = db.suppliers[0]!;
  const sku = db.skus[0]!;
  const other = db.units.find((u) => u.poId !== null && u.buy > 0)!;
  const serials = ["PNLA0000001", "PNLB0000002", "PNLC0000003"] as const;
  db.pos.push({
    id: "po-pnl",
    code: "PI-2030/01-000001",
    supplierId: supplier.id,
    invoice: "INV-PNL-1",
    date: "2030-01-05",
    locationId: "wh-1",
    items: serials.map((serial, i) => ({
      id: `poi-pnl-${i}`,
      skuId: sku.id,
      serial,
      qty: 1,
      unitCost: 5_000_000,
    })),
    payments: [],
    fees: [
      {
        id: "fee-pnl-ship",
        kind: "SHIPPING",
        label: "JNE",
        amount: 300_000,
        inCogs: true,
      },
      {
        id: "fee-pnl-tax",
        kind: "TAX",
        label: "",
        amount: 150_000,
        inCogs: true,
      },
    ],
    discount: 0,
    status: "RECEIVED",
  } as MockDb["pos"][number]);
  const unit = (serial: string, status: string): Unit =>
    ({
      serial,
      skuId: sku.id,
      status,
      locationId: "wh-1",
      buy: 5_000_000,
      description: "",
      poId: "po-pnl",
    }) as Unit;
  db.units.push(
    unit(serials[0], "TERJUAL"),
    unit(serials[1], "TERSEDIA"),
    unit(serials[2], "TERSEDIA"),
  );
  serials.forEach((serial, i) =>
    db.events.push({
      id: `ev-pnl-in-${i}`,
      serial,
      seq: 1,
      type: "DITERIMA",
      at: BOUGHT,
      fromStatus: "",
      toStatus: "QC",
      locationId: "wh-1",
      staff: "Test",
    }),
  );
  db.writeDowns.push({
    id: "wd-pnl",
    serial: serials[2],
    amount: 400_000,
    reason: "Dent",
    date: "2030-01-08",
    staff: "Test",
    createdAt: new Date(2030, 0, 8, 10).toISOString(),
    updatedAt: new Date(2030, 0, 8, 10).toISOString(),
  });
  db.discounts.push({
    id: "disc-pnl-in",
    code: "HEMAT500",
  } as unknown as MockDb["discounts"][number]);
  db.orders.push({
    id: "o-pnl-in",
    code: "SI-2030/01-000101",
    ts: SOLD,
    customerId: null,
    serials: [serials[0], other.serial],
    prices: { [serials[0]]: 6_000_000, [other.serial]: 4_000_000 },
    listPrices: { [serials[0]]: 6_500_000, [other.serial]: 4_000_000 },
    discount: 500_000,
    discountId: "disc-pnl-in",
    source: "OFFLINE",
    payMethod: "TUNAI",
    settled: true,
    total: 9_500_000,
  } as Order);
  return { db, serials, other, sku };
}

describe("inboundProfitLoss", () => {
  it("adds up one purchase: bought, sold, on the shelf, written down", () => {
    const { db, serials } = invoice();
    const r = inboundProfitLoss(db, "po-pnl")!;

    expect(r.code).toBe("PI-2030/01-000001");
    expect(r.unitsBought).toBe(3);
    // Purchase: the machines at their invoice price plus their share of the
    // shipping and tax — the same split every cost in the app reads.
    const line = (ls: typeof r.purchase, key: string) =>
      ls.find((l) => l.key === key)?.amount ?? 0;
    expect(line(r.purchase, "inboundBuy")).toBe(15_000_000);
    expect(line(r.purchase, "inboundShipping")).toBe(450_000);
    expect(r.totalCost).toBe(15_450_000);

    // A: Rp6.000.000 less its share of the code — 500k × 6/10 = 300k — and
    // what it cost: 5jt + 150k.
    expect(r.sold.map((s) => s.serial)).toEqual([serials[0]]);
    const [a] = r.sold;
    expect(a!.code).toBe("SI-2030/01-000101");
    expect(a!.price).toBe(6_000_000);
    expect(a!.codeShare).toBe(300_000);
    expect(a!.revenue).toBe(5_700_000);
    expect(a!.cost).toBe(5_150_000);
    expect(a!.profit).toBe(550_000);
    expect(r.soldRevenue).toBe(5_700_000);
    expect(r.soldCost).toBe(5_150_000);
    expect(r.soldProfit).toBe(550_000);

    // B and C still the shop's, at what they cost now (C written down).
    expect(r.inStock.map((s) => [s.serial, s.cost])).toEqual([
      [serials[1], 5_150_000],
      [serials[2], 4_750_000],
    ]);
    expect(r.inStockCost).toBe(9_900_000);

    // The write-down is lost value; nothing went missing.
    expect(line(r.losses, "writeDown")).toBe(400_000);
    expect(line(r.losses, "inboundLost")).toBe(0);
    expect(r.totalLosses).toBe(400_000);

    expect(r.netProfit).toBe(150_000);
    expect(r.margin).toBeCloseTo(150_000 / 5_700_000, 10);
    expect(r.earnedBack).toBeCloseTo(5_700_000 / 15_450_000, 10);
    expect(r.returned).toEqual([]);
    expect(r.counted).toEqual([]);
    expect(r.missingCost).toEqual([]);
  });

  it("costs a sold unit exactly as the sale's own statement does", () => {
    const { db, serials } = invoice();
    const r = inboundProfitLoss(db, "po-pnl")!;
    const sale = saleProfitLoss(db, "o-pnl-in")!;
    const cogs = sale.cogs.find((l) => l.key === "cogsSold")!;
    const item = cogs.items.find((i) => i.description.includes(serials[0]))!;
    expect(r.sold[0]!.cost).toBe(item.amount);
    // And the code share is the one Profit per unit gives the piece.
    const perUnit = unitProfits(db, MONTH);
    const both = perUnit.reduce((n, u) => n + u.revenue, 0);
    expect(both).toBe(10_000_000 - 500_000);
  });

  it("its sold units' profit is their gross profit on the Statement", () => {
    const { db, serials } = invoice();
    // A second sale of B alone, haggled below its asking price.
    db.units.find((u) => u.serial === serials[1])!.status = "TERJUAL";
    db.orders.push({
      id: "o-pnl-in-2",
      code: "SI-2030/01-000102",
      ts: RESOLD,
      customerId: null,
      serials: [serials[1]],
      prices: { [serials[1]]: 5_900_000 },
      listPrices: { [serials[1]]: 6_200_000 },
      discount: 0,
      source: "OFFLINE",
      payMethod: "TUNAI",
      settled: true,
      total: 5_900_000,
    } as Order);
    const r = inboundProfitLoss(db, "po-pnl")!;
    const b = r.sold.find((s) => s.serial === serials[1])!;
    expect(b.profit).toBe(saleProfitLoss(db, "o-pnl-in-2")!.grossProfit);

    // The other machine on A's sale is not this invoice's: A's profit plus
    // its is that sale's gross profit, and the two sales are the month's.
    const a = r.sold.find((s) => s.serial === serials[0])!;
    const elsewhere = invoiceProfits(db, MONTH).find(
      (s) => s.orderId === "o-pnl-in",
    )!;
    const month = profitLoss(db, MONTH);
    const otherShare = 4_000_000 - 200_000;
    const otherCost = elsewhere.cost - a.cost;
    expect(a.profit + (otherShare - otherCost)).toBe(elsewhere.profit);
    expect(month.grossProfit).toBe(
      a.profit + b.profit + (otherShare - otherCost),
    );
  });

  it("counts the last sale: a unit returned is back on the shelf until sold again", () => {
    const { db, serials } = invoice();
    db.events.push({
      id: "ev-pnl-back",
      serial: serials[0],
      seq: 9,
      type: "RETUR_PELANGGAN",
      at: BACK,
      fromStatus: "TERJUAL",
      toStatus: "TERSEDIA",
      locationId: "wh-1",
      refCode: "SG-2030/01-000009",
      staff: "Test",
    });
    db.units.find((u) => u.serial === serials[0])!.status = "TERSEDIA";
    let r = inboundProfitLoss(db, "po-pnl")!;
    expect(r.sold).toEqual([]);
    expect(r.inStock.map((s) => s.serial)).toContain(serials[0]);

    // Sold again: that sale is the one that counts.
    db.units.find((u) => u.serial === serials[0])!.status = "TERJUAL";
    db.orders.push({
      id: "o-pnl-in-3",
      code: "SI-2030/01-000103",
      ts: RESOLD,
      customerId: null,
      serials: [serials[0]],
      prices: { [serials[0]]: 6_100_000 },
      discount: 0,
      source: "OFFLINE",
      payMethod: "TUNAI",
      settled: true,
      total: 6_100_000,
    } as Order);
    r = inboundProfitLoss(db, "po-pnl")!;
    expect(r.sold.map((s) => [s.serial, s.code, s.revenue])).toEqual([
      [serials[0], "SI-2030/01-000103", 6_100_000],
    ]);
  });

  it("a unit lost counts at cost under a loss reason; one adjusted out for use stays the shop's", () => {
    const { db, serials } = invoice();
    const lostAt = new Date(2030, 0, 20, 10).toISOString();
    // B went missing (a stock count's loss — no adjustment wrote it).
    db.units.find((u) => u.serial === serials[1])!.status = "HILANG";
    db.events.push({
      id: "ev-pnl-lost",
      serial: serials[1],
      seq: 5,
      type: "OPNAME_HILANG",
      at: lostAt,
      fromStatus: "TERSEDIA",
      toStatus: "HILANG",
      locationId: "wh-1",
      staff: "Test",
    });
    // C was taken out for internal use — not a loss (2026-12-07).
    db.reasons.push({
      id: "rs-pnl-use",
      activity: "ADJUSTMENT",
      label: "Internal use",
      active: true,
    } as MockDb["reasons"][number]);
    db.units.find((u) => u.serial === serials[2])!.status =
      "KOREKSI_KELUAR" as never;
    db.events.push({
      id: "ev-pnl-use",
      serial: serials[2],
      seq: 5,
      type: "KOREKSI",
      at: lostAt,
      fromStatus: "TERSEDIA",
      toStatus: "KOREKSI_KELUAR",
      locationId: "wh-1",
      staff: "Test",
    });
    db.adjustments.push({
      id: "adj-pnl-use",
      serial: serials[2],
      description: "",
      reasonId: "rs-pnl-use",
      at: lostAt,
      staff: "Test",
      kind: "OUT",
    } as MockDb["adjustments"][number]);

    const r = inboundProfitLoss(db, "po-pnl")!;
    const lost = r.losses.find((l) => l.key === "inboundLost")!;
    expect(lost.amount).toBe(5_150_000);
    expect(r.lost.map((u) => u.serial)).toEqual([serials[1]]);
    expect(r.inStock.map((u) => [u.serial, u.status])).toEqual([
      [serials[2], "KOREKSI_KELUAR"],
    ]);
    expect(r.totalLosses).toBe(400_000 + 5_150_000);
    expect(r.netProfit).toBe(550_000 - 400_000 - 5_150_000);
    // The statement's Stock adjustments line holds the same loss.
    const all = profitLoss(db, monthPeriod(new Date(2030, 0, 20)));
    const adj = all.otherExpense.find((l) => l.key === "stockAdjust")!;
    expect(
      adj.items.find((i) => i.description.includes(serials[1]))?.amount,
    ).toBe(5_150_000);
  });

  it("lists a unit returned to the supplier with its credit, outside the profit", () => {
    const { db, serials } = invoice();
    db.units.find((u) => u.serial === serials[1])!.status = "RETUR_SUPPLIER";
    db.returns.push({
      id: "r-pnl-sp",
      code: "SP-2030/01-000001",
      kind: "SUPPLIER",
      serial: serials[1],
      reason: "Dead pixel",
      date: "2030-01-09",
      status: "DONE",
      expectedCredit: 5_000_000,
    } as MockDb["returns"][number]);
    const r = inboundProfitLoss(db, "po-pnl")!;
    expect(r.returned).toEqual([
      expect.objectContaining({
        serial: serials[1],
        code: "SP-2030/01-000001",
        cost: 5_150_000,
        credit: 5_000_000,
      }),
    ]);
    expect(r.inStock.map((u) => u.serial)).toEqual([serials[2]]);
    expect(r.netProfit).toBe(150_000);
  });

  it("shows counted products as bought and on hand, never as profit", () => {
    const { db, sku } = invoice();
    const mouse = db.skus.find((k) => k.id !== sku.id)!;
    db.pos
      .find((p) => p.id === "po-pnl")!
      .items.push({
        id: "poi-pnl-mouse",
        skuId: mouse.id,
        serial: null,
        qty: 10,
        unitCost: 100_000,
      });
    db.stockMoves = db.stockMoves.filter((m) => m.skuId !== mouse.id);
    db.stockMoves.push(
      {
        id: "sm-pnl-in",
        skuId: mouse.id,
        locationId: "wh-1",
        qty: 10,
        cost: 100_000,
        type: "MASUK",
        at: BOUGHT,
        refCode: "PI-2030/01-000001",
        poId: "po-pnl",
        poItemId: "poi-pnl-mouse",
        staff: "Test",
      },
      {
        id: "sm-pnl-sold",
        skuId: mouse.id,
        locationId: "wh-1",
        qty: -4,
        cost: 100_000,
        type: "TERJUAL",
        at: SOLD,
        staff: "Test",
      },
    );
    const r = inboundProfitLoss(db, "po-pnl")!;
    // 450k of expenses over 13 positions now: the machines' shares shrink.
    expect(r.counted).toEqual([
      expect.objectContaining({
        skuId: mouse.id,
        qty: 10,
        onHand: 6,
      }),
    ]);
    const c = r.counted[0]!;
    expect(c.cost).toBe(c.qty * c.costEach);
    expect(c.costEach).toBeGreaterThan(100_000);
    expect(r.piecesBought).toBe(10);
    expect(r.totalCost).toBe(r.purchase.reduce((n, l) => n + l.amount, 0));
    expect(r.purchase.find((l) => l.key === "inboundCounted")!.amount).toBe(
      c.cost,
    );
    // Not one rupiah of the mice's sales is in the realised figures.
    expect(r.soldRevenue).toBe(5_700_000);
  });

  it("says which units have no cost", () => {
    const { db, serials } = invoice();
    db.units.find((u) => u.serial === serials[1])!.buy = 0;
    db.pos.find((p) => p.id === "po-pnl")!.fees = [];
    expect(inboundProfitLoss(db, "po-pnl")!.missingCost).toEqual([serials[1]]);
  });

  it("is undefined for an invoice that does not exist", () => {
    expect(inboundProfitLoss(empty(), "nope")).toBeUndefined();
  });
});

/**
 * Made and making (owner ask 2026-12-09): *"how much they are making, and how
 * much they have made"*. Made = the realised profit above; making = the
 * projected profit — realised, plus every unit still in stock at its asking
 * price less what it costs now. A unit with no asking price is left out and
 * named.
 */
function fourUnits() {
  const { db, serials, sku } = invoice();
  const d = "PNLD0000004";
  const po = db.pos.find((p) => p.id === "po-pnl")!;
  po.items.push({
    id: "poi-pnl-3",
    skuId: sku.id,
    serial: d,
    qty: 1,
    unitCost: 5_000_000,
  } as (typeof po.items)[number]);
  db.units.push({
    serial: d,
    skuId: sku.id,
    status: "TERJUAL",
    locationId: "wh-1",
    buy: 5_000_000,
    description: "",
    poId: "po-pnl",
  } as Unit);
  db.events.push({
    id: "ev-pnl-in-3",
    serial: d,
    seq: 1,
    type: "DITERIMA",
    at: BOUGHT,
    fromStatus: "",
    toStatus: "QC",
    locationId: "wh-1",
    staff: "Test",
  });
  db.orders.push({
    id: "o-pnl-d",
    code: "SI-2030/01-000102",
    ts: RESOLD,
    customerId: null,
    serials: [d],
    prices: { [d]: 6_000_000 },
    discount: 0,
    source: "OFFLINE",
    payMethod: "TUNAI",
    settled: true,
    total: 6_000_000,
  } as Order);
  // B asks Rp6.200.000 of its own; C has none, and its variant asks nothing.
  sku.price = 0;
  db.units.find((u) => u.serial === serials[1])!.price = 6_200_000;
  return { db, serials, d };
}

describe("projected profit", () => {
  it("adds the units in stock at their asking price, and names the ones with none", () => {
    const { db, serials } = fourUnits();
    const r = inboundProfitLoss(db, "po-pnl")!;
    // Four machines at 5jt; 450k of shipping and tax, 112.5k each.
    expect(r.totalCost).toBe(20_450_000);
    // Two sold: A (5.7jt after its code share) and D (6jt), 5.1125jt each.
    expect(r.sold.map((s) => s.serial)).toEqual([serials[0], "PNLD0000004"]);
    expect(r.soldRevenue).toBe(11_700_000);
    expect(r.soldCost).toBe(10_225_000);
    // Less C's 400k write-down: the realised profit — what it has made.
    expect(r.netProfit).toBe(1_075_000);

    // B at 6.2jt against 5.1125jt; C (4.7125jt after its write-down) has no
    // asking price, so it is out of the projection and flagged.
    expect(r.inStock.map((u) => [u.serial, u.asking])).toEqual([
      [serials[1], 6_200_000],
      [serials[2], undefined],
    ]);
    expect(r.unpriced).toEqual([serials[2]]);
    expect(r.projectedRevenue).toBe(17_900_000);
    expect(r.projectedProfit).toBe(1_075_000 + 1_087_500);
    expect(r.projectedMargin).toBeCloseTo(2_162_500 / 17_900_000, 10);
    // Capital recovered: revenue of the units sold over the purchase cost.
    expect(r.earnedBack).toBeCloseTo(11_700_000 / 20_450_000, 10);
  });

  it("uses the variant's asking price for a unit with none of its own", () => {
    const { db, serials, sku } = invoice();
    sku.price = 5_500_000;
    const r = inboundProfitLoss(db, "po-pnl")!;
    expect(r.unpriced).toEqual([]);
    // B at 5.5jt − 5.15jt, C at 5.5jt − 4.75jt.
    expect(r.inStock.map((u) => [u.serial, u.asking])).toEqual([
      [serials[1], 5_500_000],
      [serials[2], 5_500_000],
    ]);
    expect(r.projectedProfit).toBe(r.netProfit + 350_000 + 750_000);
    expect(r.projectedRevenue).toBe(r.soldRevenue + 11_000_000);
  });

  it("carries the projection onto the Per inbound row", () => {
    const { db } = fourUnits();
    const one = inboundProfitLoss(db, "po-pnl")!;
    const [row] = inboundProfits(db, MONTH);
    expect(row).toEqual(
      expect.objectContaining({
        projectedProfit: one.projectedProfit,
        projectedMargin: one.projectedMargin,
        unpriced: 1,
      }),
    );
  });
});

describe("inboundProfits", () => {
  it("is a row per purchase invoice dated in the period", () => {
    const { db } = invoice();
    db.pos.push({
      ...structuredClone(db.pos.find((p) => p.id === "po-pnl")!),
      id: "po-pnl-feb",
      code: "PI-2030/02-000001",
      date: "2030-02-03",
      items: [],
      fees: [],
    });
    const rows = inboundProfits(db, MONTH);
    expect(rows.map((r) => r.code)).toEqual(["PI-2030/01-000001"]);
    const [row] = rows;
    const one = inboundProfitLoss(db, "po-pnl")!;
    expect(row).toEqual(
      expect.objectContaining({
        poId: "po-pnl",
        supplier: db.suppliers[0]!.name,
        unitsBought: 3,
        unitsSold: 1,
        totalCost: one.totalCost,
        soldRevenue: one.soldRevenue,
        soldCost: one.soldCost,
        losses: one.totalLosses,
        netProfit: one.netProfit,
        unitsInStock: 2,
        inStockCost: one.inStockCost,
        earnedBack: one.earnedBack,
      }),
    );
  });

  it("matches what costIndex says a held unit costs", () => {
    const { db, serials } = invoice();
    const cost = costIndex(db);
    const c = db.units.find((u) => u.serial === serials[2])!;
    expect(inboundProfitLoss(db, "po-pnl")!.inStock[1]!.cost).toBe(
      cost(c).total,
    );
  });
});
