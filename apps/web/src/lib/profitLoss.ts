/**
 * Profit & Loss — Laba Rugi (owner ask 2026-10-23: *"add a PnL page / report
 * … it has to follow templates like the one Olsera uses"*).
 *
 * The layout is Olsera Akunting's *Laporan Laba Rugi*: Pendapatan, Biaya
 * pokok penjualan, Laba kotor, Biaya operasional, Pendapatan bersih
 * operasional, the non-operating income and costs, and Laba bersih, with
 * what is taken off in brackets. Olsera's account codes are left off (owner,
 * the same day: *"the number on the left … I don't think I need to see it"*).
 *
 * Every line carries the transactions it was added up from (`items`) — the
 * page lists them beside the statement and exports them.
 *
 * ACCRUAL, by the sale's own date: a sale counts in the month it was made,
 * paid or not, because that is the only basis on which its cost (HPP) and its
 * revenue fall in the same period. One deliberate difference from Olsera:
 * Olsera works out HPP the periodic way (opening stock + purchases − closing
 * stock). This app knows what every unit cost (`costOfUnit`) and every
 * counted piece (`lineCost`), so HPP is the cost of what was SOLD — the same
 * answer without a stock count at both ends of the month.
 *
 * What is NOT here, and why:
 * - Supplier payments, deposits and invoices: buying stock is not a cost
 *   until the unit sells, and then it is HPP.
 * - Cash ↔ bank and account transfers: money moving between the shop's own
 *   pots.
 * - Refunds (`Expense`/`ManualIncome` REFUND, `Order.refunds`): a return is
 *   already taken off sales by its RETUR adjustment; counting the cash too
 *   would take it off twice.
 * - The trade-in allowance: it buys a unit, it is not a discount.
 * - Opening balances and debt payments.
 * - A withdrawal from a marketplace's seller balance (`PENARIKAN_SHOPEE`,
 *   `PENARIKAN_TOKOPEDIA`, 2026-11-13): money moving from Shopee's pot to the
 *   bank — the sale it came from is the revenue. No line below reads those
 *   reasons, and `test/marketplacePot.test.ts` holds that.
 * - Old-system debts and the owner's capital (`SISTEM_LAMA`, `MODAL`, both
 *   an `IncomeReason` and an `ExpenseKind`, owner 2026-12-07): a receivable
 *   or payable from before this app (B2Soft) settled, and the owner putting
 *   money in or taking it out. Real cash and bank movements, never income or
 *   expense — staff had typed an old customer's payment for Macs as SELISIH
 *   and an old receivable as BUNGA, and both showed here as income. Money for
 *   a unit is a sale or a purchase invoice, never an adjustment. No line below
 *   reads these, and `test/profitLoss.test.ts` holds that.
 * - A unit or counted piece taken out of stock by an adjustment whose reason
 *   is not a loss (`Reason.countsAsLoss` off, owner 2026-12-07: two iPads
 *   adjusted out as "Internal Use" showed as Rp 19.6 jt of Penyesuaian
 *   barang — *"it is just a purchase"*). Internal use, a transfer, a service
 *   trip: the shop still owns the machine, so it is an asset, not a loss.
 *   Only a reason switched to "counts as a loss" — and a stock count's
 *   shortage, which no adjustment wrote — is on that line.
 *
 * Pure: no React, no store — a test reads the arithmetic.
 */
import type { MockDb } from "../mock/seed.js";
import { customerLabel } from "./customers.js";
import { keptDps } from "./dp.js";
import { billAfterReturns } from "./salePayments.js";
import { returnedSerials } from "./saleStatus.js";
import { costIndex } from "./service.js";
import { lineCost } from "./stock.js";
import { adjustmentOfEvent } from "./stockHistory.js";
import { writeDownAt } from "./writeDown.js";

/** The half-open instant range a report covers: from ≤ t < until. */
export interface Period {
  readonly from: Date;
  readonly until: Date;
}

/** One transaction behind a line. `amount` is signed as the line adds it. */
export interface PnlItem {
  /** ISO instant or YYYY-MM-DD. */
  readonly date: string;
  /** The document — SI-…, SG-… — or empty for an expense with none. */
  readonly ref: string;
  /** What it is: the product and serial, the expense's note. */
  readonly description: string;
  readonly amount: number;
}

/** One line of the report. `amount` is signed as it adds into its section. */
export interface PnlLine {
  readonly key: string;
  readonly amount: number;
  readonly items: readonly PnlItem[];
}

export interface ProfitLoss {
  readonly revenue: readonly PnlLine[];
  readonly totalRevenue: number;
  readonly cogs: readonly PnlLine[];
  readonly totalCogs: number;
  readonly grossProfit: number;
  readonly operating: readonly PnlLine[];
  readonly totalOperating: number;
  readonly operatingProfit: number;
  readonly otherIncome: readonly PnlLine[];
  readonly otherExpense: readonly PnlLine[];
  readonly totalOther: number;
  readonly netProfit: number;
  /** Sales counted — for the heading, and for "nothing in this period". */
  readonly sales: number;
}

/** Expense kinds that are the cost of running the shop, in report order. */
export const OPERATING_KINDS = [
  "OPERATIONAL",
  "PAYROLL",
  "MARKETING",
  "RENT",
  "PROFESSIONAL",
  "SOFTWARE",
  // What a bank or a marketplace kept (owner 2026-10-27): a cost of running
  // the shop, on its own line beside the itemised marketplace payouts.
  "BIAYA_ADMIN",
  // A courier fee kept as the shop's own cost (owner 2026-10-30).
  "ONGKIR",
] as const;

/** The two categories no longer offered; listed only while something uses them. */
const RETIRED = new Set(["PROFESSIONAL", "SOFTWARE"]);

const within = (iso: string | undefined, p: Period): boolean => {
  if (iso === undefined || iso === "") return false;
  // A bare date (an expense's `date`) is that LOCAL day.
  const t = /^\d{4}-\d{2}-\d{2}$/.test(iso)
    ? new Date(`${iso}T00:00:00`)
    : new Date(iso);
  return t >= p.from && t < p.until;
};

/** Collects a line's items and its total together, so the two cannot drift. */
class LineBuilder {
  readonly items: PnlItem[] = [];
  add(item: PnlItem): void {
    if (item.amount !== 0) this.items.push(item);
  }
  line(key: string): PnlLine {
    const amount = this.items.reduce((n, i) => n + i.amount, 0);
    return { key, amount: amount === 0 ? 0 : amount, items: this.items };
  }
}

/** A sale's pieces, each with what it fetched and what it cost. */
interface SoldPiece {
  readonly order: MockDb["orders"][number];
  readonly skuId: string;
  /** Serial, or empty for a counted product. */
  readonly serial: string;
  readonly qty: number;
  readonly list: number;
  readonly price: number;
  readonly cost: number;
}

/**
 * What a unit cost at a moment: today's cost with today's write-down put
 * back and the write-down as it stood then taken off (2026-11-24). Without
 * it a unit bought back after a sale would give that sale's HPP its
 * write-downs back while they still sit on their own line.
 */
function costAtFor(db: MockDb): (serial: string, at: string) => number {
  const cost = costIndex(db);
  const unitOf = new Map(db.units.map((u) => [u.serial, u]));
  const wdAt = writeDownAt(db.writeDowns ?? [], db.events);
  return (serial, at) => {
    const u = unitOf.get(serial);
    if (u === undefined) return 0;
    const c = cost(u);
    return c.total + c.writeDown - wdAt(serial, at);
  };
}

function soldPieces(db: MockDb, p: Period): SoldPiece[] {
  const costAt = costAtFor(db);
  const unitOf = new Map(db.units.map((u) => [u.serial, u]));
  const out: SoldPiece[] = [];
  for (const o of db.orders) {
    if (!within(o.ts, p)) continue;
    for (const s of o.serials) {
      const u = unitOf.get(s);
      const price = o.prices[s] ?? 0;
      out.push({
        order: o,
        skuId: u?.skuId ?? "",
        serial: s,
        qty: 1,
        price,
        list: o.listPrices?.[s] ?? price,
        cost: u === undefined ? 0 : costAt(s, o.ts),
      });
    }
    for (const l of o.lines ?? []) {
      out.push({
        order: o,
        skuId: l.skuId,
        serial: "",
        qty: l.qty,
        price: l.price,
        list: l.listPrice ?? l.price,
        cost: lineCost(db.stockMoves, l.id),
      });
    }
  }
  return out;
}

/** Profit & Loss for one period. */
export function profitLoss(db: MockDb, p: Period): ProfitLoss {
  const unitOf = new Map(db.units.map((u) => [u.serial, u]));
  /** What the unit cost at that moment (`costAtFor`). */
  const unitCost = costAtFor(db);
  const skuName = skuNamer(db);
  const nameOfSerial = (serial: string) =>
    `${skuName(unitOf.get(serial)?.skuId ?? "")} · ${serial}`;
  const pieceName = (x: SoldPiece) =>
    x.serial !== "" ? nameOfSerial(x.serial) : `${skuName(x.skuId)} ×${x.qty}`;

  // ── Pendapatan ────────────────────────────────────────────────────────
  const sales = new LineBuilder();
  const outside = new LineBuilder();
  const charges = new LineBuilder();
  const discounts = new LineBuilder();
  const returns = new LineBuilder();
  const cogsSold = new LineBuilder();
  const pieces = soldPieces(db, p);
  for (const x of pieces) {
    // The shop's asking price, plus anything charged above it; what was
    // knocked off it is a discount, as Olsera's Potongan penjualan.
    sales.add({
      date: x.order.ts,
      ref: x.order.code,
      description: pieceName(x),
      amount: Math.max(x.list, x.price) * x.qty,
    });
    discounts.add({
      date: x.order.ts,
      ref: x.order.code,
      description: pieceName(x),
      amount: -Math.max(0, x.list - x.price) * x.qty,
    });
    cogsSold.add({
      date: x.order.ts,
      ref: x.order.code,
      description: pieceName(x),
      amount: x.cost,
    });
  }
  const salesInPeriod = db.orders.filter((o) => within(o.ts, p));
  for (const o of salesInPeriod) {
    discounts.add({
      date: o.ts,
      ref: o.code,
      description: db.discounts.find((d) => d.id === o.discountId)?.code ?? "",
      amount: -o.discount,
    });
    charges.add({
      date: o.ts,
      ref: o.code,
      description: o.extraNote ?? "",
      amount: o.extra ?? 0,
    });
  }
  // Takings this app did not ring up, entered by hand.
  for (const i of db.incomes)
    if (i.reason === "SALES" && within(i.date, p))
      outside.add({
        date: i.date,
        ref: "",
        description: i.note ?? "",
        amount: i.amount,
      });
  // Returns fall on their OWN date, whatever month the sale was in.
  for (const o of db.orders)
    for (const a of o.adjustments ?? [])
      if (a.type === "RETUR" && within(a.at, p))
        returns.add({
          date: a.at,
          ref: a.code ?? o.code,
          description: `${o.code} · ${a.reason}`,
          amount: -a.amount,
        });

  const revenue: PnlLine[] = [
    sales.line("sales"),
    outside.line("outsideSales"),
    charges.line("charges"),
    discounts.line("discounts"),
    returns.line("returns"),
  ];
  const totalRevenue = sum(revenue);

  // ── Biaya pokok penjualan ─────────────────────────────────────────────
  // What came back goes back into stock at what it cost — unless the return
  // was taken back since, which put the unit back out.
  const withdrawn = new Set(
    db.returns.filter((r) => r.status === "CANCELLED").map((r) => r.code),
  );
  const cogsBack = new LineBuilder();
  for (const e of db.events)
    if (
      e.type === "RETUR_PELANGGAN" &&
      within(e.at, p) &&
      !(e.refCode !== undefined && withdrawn.has(e.refCode))
    )
      cogsBack.add({
        date: e.at,
        ref: e.refCode ?? "",
        description: nameOfSerial(e.serial),
        amount: -unitCost(e.serial, e.at),
      });
  for (const m of db.stockMoves)
    if (m.type === "RETUR_PELANGGAN" && within(m.at, p))
      cogsBack.add({
        date: m.at,
        ref: m.refCode ?? "",
        description: `${skuName(m.skuId)} ×${m.qty}`,
        amount: -m.qty * m.cost,
      });
  const cogs: PnlLine[] = [
    cogsSold.line("cogsSold"),
    cogsBack.line("cogsReturned"),
  ];
  const totalCogs = sum(cogs);
  const grossProfit = totalRevenue - totalCogs;

  // ── Biaya operasional ─────────────────────────────────────────────────
  // What a marketplace kept, on the sales of this period. Only where somebody
  // itemised the payout — an unitemised one is still inside the sale. Since
  // 2026-10-30 it is on the SAME line as a bank's fees (owner: "why have
  // double?"): both are what somebody kept on the way to the shop's account.
  const saleOf = new Map(salesInPeriod.map((o) => [o.id, o]));
  const marketplaceFees: PnlItem[] = [];
  for (const s of db.settlements) {
    const o = saleOf.get(s.orderId);
    if (o === undefined) continue;
    for (const f of s.fees)
      marketplaceFees.push({
        date: o.ts,
        ref: o.code,
        description: `${s.channel} · ${f.label ?? f.kind}`,
        amount: f.amount,
      });
  }
  const expenseLine = (kind: string): PnlLine => {
    const b = new LineBuilder();
    for (const e of db.expenses)
      if (e.kind === kind && within(e.date, p))
        b.add({
          date: e.date,
          ref: db.orders.find((o) => o.id === e.orderId)?.code ?? "",
          description: [e.label, e.note].filter(Boolean).join(" · "),
          amount: e.amount,
        });
    if (kind === "BIAYA_ADMIN") for (const f of marketplaceFees) b.add(f);
    return b.line(kind);
  };
  const operating: PnlLine[] = OPERATING_KINDS.map(expenseLine).filter(
    (l) => l.amount !== 0 || !RETIRED.has(l.key),
  );
  const totalOperating = sum(operating);
  const operatingProfit = grossProfit - totalOperating;

  // ── Non operasional ───────────────────────────────────────────────────
  const incomeLine = (reason: string, key: string): PnlLine => {
    const b = new LineBuilder();
    for (const i of db.incomes)
      if (i.reason === reason && within(i.date, p))
        b.add({
          date: i.date,
          ref: "",
          description: i.note ?? "",
          amount: i.amount,
        });
    return b.line(key);
  };
  /*
   * A DP the customer forfeited (owner, 2026-10-27) is other income, on the
   * day the hold ended. An unapplied DP is NOT revenue — it is the customer's
   * money until a sale takes it, and the sale's revenue then comes off the
   * order as it always has; the DP is only how part of that bill was paid.
   */
  const forfeited = new LineBuilder();
  for (const k of keptDps(db))
    if (within(k.at, p))
      forfeited.add({
        date: k.at,
        ref: k.reservation.code,
        description: (() => {
          const c = db.customers.find((x) => x.id === k.reservation.customerId);
          return c ? customerLabel(c) : "";
        })(),
        amount: k.amount,
      });
  const otherIncome: PnlLine[] = [
    incomeLine("BUNGA", "interestIn"),
    incomeLine("SELISIH", "mismatchIn"),
    forfeited.line("dpForfeited"),
  ];
  const otherExpense: PnlLine[] = [
    { ...expenseLine("BUNGA"), key: "interestOut" },
    { ...expenseLine("SELISIH"), key: "mismatchOut" },
    { ...expenseLine("KOMPENSASI"), key: "compensation" },
    stockWriteOffs(db, p, unitCost, nameOfSerial, skuName),
    // Penurunan harga barang (2026-11-24): a held unit's value written down,
    // in the month it was lost. Its later sale costs the lowered figure.
    writeDownLine(db, p, nameOfSerial),
  ];
  const totalOther = sum(otherIncome) - sum(otherExpense);

  return {
    revenue,
    totalRevenue,
    cogs,
    totalCogs,
    grossProfit,
    operating,
    totalOperating,
    operatingProfit,
    otherIncome,
    otherExpense,
    totalOther,
    netProfit: operatingProfit + totalOther,
    sales: salesInPeriod.length,
  };
}

/**
 * Penyesuaian barang — stock LOST or found, at cost. A unit marked lost or
 * written off is its cost; one found again gives back what its loss took. A
 * counted product's stock-count and correction moves count the same way,
 * except a correction that belongs to a sale (Edit transaction), which is the
 * sale's own cost.
 *
 * A loss only (owner 2026-12-07). A move out done by a stock adjustment
 * counts when the adjustment's reason `countsAsLoss`; one under internal use,
 * transfer or service is the shop's own machine moving and stays out. A move
 * no adjustment wrote — a stock count's `OPNAME_HILANG` — counts as before.
 * A unit's way back follows the move out it undoes: it gives back a counted
 * loss and nothing else, so an out and its undo always net to nothing. A
 * counted correction carrying a reason counts only under a loss reason; a
 * stock count's move always does.
 */
function stockWriteOffs(
  db: MockDb,
  p: Period,
  unitCost: (serial: string, at: string) => number,
  nameOfSerial: (serial: string) => string,
  skuName: (skuId: string) => string,
): PnlLine {
  const b = new LineBuilder();
  const bySerial = new Map<string, MockDb["events"]>();
  for (const e of db.events) {
    const list = bySerial.get(e.serial) ?? [];
    list.push(e);
    bySerial.set(e.serial, list);
  }
  const isLoss = lossReasons(db);
  const adjustmentOf = adjustmentOfEvent(db.adjustments);
  const GONE = new Set(["HILANG", "KOREKSI_KELUAR"]);
  for (const [serial, list] of bySerial) {
    list.sort((a, b) => a.seq - b.seq);
    // Whether the unit's current spell out of stock is a counted loss — read
    // across every event, not just the period's, since a unit lost last
    // month may be found in this one.
    let counted = false;
    for (let i = 0; i < list.length; i += 1) {
      const e = list[i]!;
      const before = i > 0 ? list[i - 1]!.toStatus : "";
      const lost = GONE.has(e.toStatus) && !GONE.has(before);
      const found = !GONE.has(e.toStatus) && GONE.has(before);
      if (lost) {
        const adj = adjustmentOf(e);
        counted = adj === undefined || isLoss(adj.reasonId);
      }
      if (!lost && !found) continue;
      const counts = counted;
      if (found) counted = false;
      if (counts && within(e.at, p))
        b.add({
          date: e.at,
          ref: e.refCode ?? "",
          description: nameOfSerial(serial),
          amount: (lost ? 1 : -1) * unitCost(serial, e.at),
        });
    }
  }
  for (const m of db.stockMoves) {
    if (!within(m.at, p)) continue;
    if (m.type !== "OPNAME" && m.type !== "KOREKSI") continue;
    if (m.orderId !== undefined || m.orderLineId !== undefined) continue;
    // An adjustment's move under a reason that is not a loss: internal use,
    // a transfer, a service trip — the pieces are still the shop's.
    if (m.type === "KOREKSI" && m.reasonId !== undefined && !isLoss(m.reasonId))
      continue;
    b.add({
      date: m.at,
      ref: m.refCode ?? "",
      description: `${skuName(m.skuId)} ×${m.qty}`,
      amount: -m.qty * m.cost,
    });
  }
  return b.line("stockAdjust");
}

/** Whether a reason's stock-out is a real loss (`Reason.countsAsLoss`). */
function lossReasons(db: MockDb): (reasonId: string) => boolean {
  const loss = new Set(
    db.reasons.filter((r) => r.countsAsLoss === true).map((r) => r.id),
  );
  return (id) => loss.has(id);
}

/** Penurunan harga barang — each write-down, on its own day. */
function writeDownLine(
  db: MockDb,
  p: Period,
  nameOfSerial: (serial: string) => string,
): PnlLine {
  const b = new LineBuilder();
  for (const w of db.writeDowns ?? [])
    if (within(w.date, p))
      b.add({
        date: w.date,
        ref: w.serial,
        description: `${nameOfSerial(w.serial)} · ${w.reason}`,
        amount: w.amount,
      });
  return b.line("writeDown");
}

const sum = (lines: readonly PnlLine[]): number =>
  lines.reduce((n, l) => n + l.amount, 0);

function skuNamer(db: MockDb): (skuId: string) => string {
  const skus = new Map(db.skus.map((k) => [k.id, k]));
  return (id) => {
    const k = skus.get(id);
    return k ? `${k.name} ${k.variantLabel}`.trim() : id;
  };
}

/** The calendar month containing `d`, local time. */
export function monthPeriod(d: Date): Period {
  return {
    from: new Date(d.getFullYear(), d.getMonth(), 1),
    until: new Date(d.getFullYear(), d.getMonth() + 1, 1),
  };
}

/** One month of the trend: the three figures a graph and its table need. */
export interface MonthFigures {
  /** First day of the month. */
  readonly month: Date;
  readonly revenue: number;
  readonly grossProfit: number;
  readonly netProfit: number;
}

/** The `count` months ending with the one containing `last`, oldest first. */
export function monthlyProfitLoss(
  db: MockDb,
  last: Date,
  count: number,
): MonthFigures[] {
  const out: MonthFigures[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const month = new Date(last.getFullYear(), last.getMonth() - i, 1);
    const r = profitLoss(db, monthPeriod(month));
    out.push({
      month,
      revenue: r.totalRevenue,
      grossProfit: r.grossProfit,
      netProfit: r.netProfit,
    });
  }
  return out;
}

/** What one product made, per piece sold, in a period. */
export interface UnitProfitRow {
  readonly skuId: string;
  readonly name: string;
  readonly sold: number;
  readonly revenue: number;
  readonly cost: number;
  readonly profit: number;
  /** `profit / sold`. */
  readonly perUnit: number;
  /** `profit / revenue`, 0–1; 0 when nothing was fetched. */
  readonly margin: number;
}

/**
 * Average profit per unit, per product (owner ask 2026-10-23). A piece is
 * worth what it sold for less its share of the sale's discount code (split by
 * price), against what it cost. A unit that came back (a customer return
 * still standing) is not counted: it was not, in the end, sold.
 */
export function unitProfits(db: MockDb, p: Period): UnitProfitRow[] {
  const returned = new Set(
    db.returns
      .filter((r) => r.kind === "CUSTOMER" && r.status !== "CANCELLED")
      .map((r) => r.serial),
  );
  const skuName = skuNamer(db);
  const pieces = soldPieces(db, p);
  const orderValue = new Map<string, number>();
  for (const x of pieces)
    orderValue.set(
      x.order.id,
      (orderValue.get(x.order.id) ?? 0) + x.price * x.qty,
    );
  const rows = new Map<
    string,
    { sold: number; revenue: number; cost: number }
  >();
  for (const x of pieces) {
    if (x.serial !== "" && returned.has(x.serial)) continue;
    const value = orderValue.get(x.order.id) ?? 0;
    const gross = x.price * x.qty;
    const share =
      value === 0 ? 0 : Math.round((x.order.discount * gross) / value);
    const row = rows.get(x.skuId) ?? { sold: 0, revenue: 0, cost: 0 };
    row.sold += x.qty;
    row.revenue += gross - share;
    row.cost += x.cost;
    rows.set(x.skuId, row);
  }
  return [...rows.entries()]
    .map(([skuId, r]) => {
      const profit = r.revenue - r.cost;
      return {
        skuId,
        name: skuName(skuId),
        sold: r.sold,
        revenue: r.revenue,
        cost: r.cost,
        profit,
        perUnit: r.sold === 0 ? 0 : Math.round(profit / r.sold),
        margin: r.revenue === 0 ? 0 : profit / r.revenue,
      };
    })
    .sort((a, b) => b.profit - a.profit);
}

/** What one sale made (owner ask 2026-11-13: profit per invoice). */
export interface InvoiceProfitRow {
  readonly orderId: string;
  readonly code: string;
  /** When it was sold, ISO. */
  readonly at: string;
  /** The customer's label, or "" for a walk-in. */
  readonly customer: string;
  /** What the sale is worth now: its bill after returns (`billAfterReturns`). */
  readonly revenue: number;
  /** What the pieces still sold cost (`costOfUnit`, `lineCost`). */
  readonly cost: number;
  readonly profit: number;
  /** `profit / revenue`, 0–1; 0 when the sale is worth nothing now. */
  readonly margin: number;
}

/**
 * Profit per invoice, for the sales made in a period — the Statement's
 * Revenue less its Cost of units sold, one sale at a time.
 *
 * Revenue is the bill: the goods at what they sold for, less the discount
 * code, plus the sale's charges — less what a return took off it (the RETUR
 * adjustments, `billAfterReturns`). Cost is what every piece cost, less the
 * pieces a customer brought back on THIS receipt (a unit sold, returned and
 * sold again costs the second sale, not the first). What a marketplace kept
 * stays an operating cost on the Statement and is not taken off here, as it
 * is not taken off the gross profit there.
 */
export function invoiceProfits(db: MockDb, p: Period): InvoiceProfitRow[] {
  const costAt = costAtFor(db);
  const customers = new Map(db.customers.map((c) => [c.id, c]));
  const sales = db.orders.filter((o) => within(o.ts, p));
  const back = returnedSerials(sales, db.events);
  return sales
    .map((o) => {
      const returned = back.get(o.id);
      let spent = 0;
      for (const s of o.serials) {
        if (returned?.has(s) === true) continue;
        spent += costAt(s, o.ts);
      }
      for (const l of o.lines ?? []) {
        const whole = lineCost(db.stockMoves, l.id);
        const kept = Math.max(0, l.qty - (l.returnedQty ?? 0));
        spent += l.qty === 0 ? 0 : Math.round((whole * kept) / l.qty);
      }
      const revenue = billAfterReturns(o);
      const profit = revenue - spent;
      const who = o.customerId ? customers.get(o.customerId) : undefined;
      return {
        orderId: o.id,
        code: o.code,
        at: o.ts,
        customer: who ? customerLabel(who) : "",
        revenue,
        cost: spent,
        profit,
        margin: revenue === 0 ? 0 : profit / revenue,
      };
    })
    .sort((a, b) => b.at.localeCompare(a.at));
}
