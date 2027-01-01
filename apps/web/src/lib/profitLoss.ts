/**
 * Profit & Loss — Laba Rugi (owner ask 2026-10-23: *"add a PnL page / report
 * … it has to follow templates like the one Olsera uses"*).
 *
 * The layout is Olsera Akunting's *Laporan Laba Rugi*: Pendapatan, Harga
 * pokok penjualan, Laba kotor, Beban operasional, EBIT (laba operasional),
 * the non-operating income and expenses, and Laba bersih, with what is taken
 * off in brackets. Olsera's account codes are left off (owner, the same day:
 * *"the number on the left … I don't think I need to see it"*).
 *
 * Six lines summarise it (owner 2026-12-09: *"Make sure the PnL covers
 * these: Revenue, COGS, GP, Opex, EBIT, Net income — in order. Then the
 * detail can be seen below these 6 lines."*) — `pnlSummary`. EBIT is
 * `operatingProfit`; net income − EBIT is the non-operating result, which
 * is explained on the net income line rather than made a seventh.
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
import {
  isRecordedPayout,
  POT_CHANNELS,
  saleMarketplaceMoney,
  type SaleMarketplaceMoney,
} from "./marketplacePot.js";
import { customerDebtOf } from "./payableReceivable.js";
import { billAfterReturns, paymentsOf } from "./salePayments.js";
import { saleReturnStatus, type SaleReturnStatus } from "./saleStatus.js";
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
  /** EBIT: `grossProfit − totalOperating`. */
  readonly operatingProfit: number;
  readonly otherIncome: readonly PnlLine[];
  readonly otherExpense: readonly PnlLine[];
  readonly totalOther: number;
  readonly netProfit: number;
  /** Sales counted — for the heading, and for "nothing in this period". */
  readonly sales: number;
}

/** The six summary lines, in the order the owner gave them (2026-12-09). */
export type PnlSummaryKey =
  "revenue" | "cogs" | "grossProfit" | "operating" | "ebit" | "netIncome";

/** One line of the six-line summary. */
export interface PnlSummaryLine {
  readonly key: PnlSummaryKey;
  /**
   * As the statement's total reads: a cost is positive in its own section,
   * and `deduct` says it is taken off — printed in brackets.
   */
  readonly amount: number;
  /** COGS and operating expenses: taken off revenue. */
  readonly deduct: boolean;
  /** Gross profit, EBIT, net income — bold with a rule above. */
  readonly subtotal: boolean;
  /**
   * The line as a share of revenue, signed as it adds up (a cost is
   * negative); 0 when there is no revenue.
   */
  readonly ofRevenue: number;
}

/** What the summary is worked out from — a period's or one sale's totals. */
export interface PnlSummaryFigures {
  readonly totalRevenue: number;
  readonly totalCogs: number;
  readonly totalOperating: number;
  /** Non-operating income less non-operating expenses. */
  readonly totalOther: number;
}

/**
 * Revenue, COGS, Gross profit, Operating expenses, EBIT, Net income — in
 * that order (owner 2026-12-09). EBIT = gross profit − operating expenses;
 * net income = EBIT + the non-operating result. For a `ProfitLoss` these are
 * its `grossProfit`, `operatingProfit` and `netProfit`.
 */
export function pnlSummary(f: PnlSummaryFigures): readonly PnlSummaryLine[] {
  const grossProfit = f.totalRevenue - f.totalCogs;
  const ebit = grossProfit - f.totalOperating;
  const share = (n: number) => (f.totalRevenue === 0 ? 0 : n / f.totalRevenue);
  const line = (
    key: PnlSummaryKey,
    amount: number,
    kind: "line" | "deduct" | "subtotal",
  ): PnlSummaryLine => ({
    key,
    amount,
    deduct: kind === "deduct",
    subtotal: kind === "subtotal",
    ofRevenue: share(kind === "deduct" ? -amount : amount),
  });
  return [
    line("revenue", f.totalRevenue, "line"),
    line("cogs", f.totalCogs, "deduct"),
    line("grossProfit", grossProfit, "subtotal"),
    line("operating", f.totalOperating, "deduct"),
    line("ebit", ebit, "subtotal"),
    line("netIncome", ebit + f.totalOther, "subtotal"),
  ];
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

/** Whether an instant, or a bare local day, falls in the period. */
export const within = (iso: string | undefined, p: Period): boolean => {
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
export interface SoldPiece {
  readonly order: MockDb["orders"][number];
  readonly skuId: string;
  /** Serial, or empty for a counted product. */
  readonly serial: string;
  readonly qty: number;
  readonly list: number;
  readonly price: number;
  readonly cost: number;
}

type Order = MockDb["orders"][number];
type UnitEvent = MockDb["events"][number];
type StockMove = MockDb["stockMoves"][number];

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

/**
 * Everything a sale's figures are read through, built once per report
 * (2026-12-08). The period statement, Profit per invoice and one sale's own
 * statement (`saleProfitLoss`) all take their pieces from here — what a piece
 * fetched and cost, what a return took back, what a marketplace kept — so
 * the three cannot drift into three answers for the same sale.
 */
export interface SaleContext {
  readonly db: MockDb;
  readonly unitOf: ReadonlyMap<string, MockDb["units"][number]>;
  /** What the unit cost at that moment (`costAtFor`). */
  readonly costAt: (serial: string, at: string) => number;
  readonly skuName: (skuId: string) => string;
  readonly nameOfSerial: (serial: string) => string;
  /** Return documents taken back since (`CANCELLED`): they put nothing back. */
  readonly withdrawn: ReadonlySet<string>;
  readonly orderById: ReadonlyMap<string, Order>;
  /** Each serial's `RETUR_PELANGGAN` events. */
  readonly backEvents: ReadonlyMap<string, readonly UnitEvent[]>;
  /** When each serial was sold, every time it was (ms). */
  readonly soldTimes: ReadonlyMap<string, readonly number[]>;
  /** Counted pieces a customer brought back (`RETUR_PELANGGAN` moves). */
  readonly countedBacks: readonly StockMove[];
  readonly settlementsOf: ReadonlyMap<
    string,
    readonly MockDb["settlements"][number][]
  >;
  readonly expensesOf: ReadonlyMap<
    string,
    readonly MockDb["expenses"][number][]
  >;
}

/** `xs` grouped by `key`, skipping an undefined key. */
function groupBy<T>(
  xs: readonly T[],
  key: (x: T) => string | undefined,
): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const x of xs) {
    const k = key(x);
    if (k === undefined) continue;
    const list = out.get(k);
    if (list === undefined) out.set(k, [x]);
    else list.push(x);
  }
  return out;
}

export function saleContext(db: MockDb): SaleContext {
  const unitOf = new Map(db.units.map((u) => [u.serial, u]));
  const skuName = skuNamer(db);
  return {
    db,
    unitOf,
    costAt: costAtFor(db),
    skuName,
    nameOfSerial: (serial) =>
      `${skuName(unitOf.get(serial)?.skuId ?? "")} · ${serial}`,
    withdrawn: new Set(
      db.returns.filter((r) => r.status === "CANCELLED").map((r) => r.code),
    ),
    orderById: new Map(db.orders.map((o) => [o.id, o])),
    backEvents: groupBy(
      db.events.filter((e) => e.type === "RETUR_PELANGGAN"),
      (e) => e.serial,
    ),
    soldTimes: (() => {
      const out = new Map<string, number[]>();
      for (const o of db.orders)
        for (const serial of o.serials) {
          const list = out.get(serial) ?? [];
          list.push(Date.parse(o.ts));
          out.set(serial, list);
        }
      return out;
    })(),
    countedBacks: db.stockMoves.filter((m) => m.type === "RETUR_PELANGGAN"),
    settlementsOf: groupBy(db.settlements, (s) => s.orderId),
    expensesOf: groupBy(db.expenses, (e) => e.orderId),
  };
}

/** One sale's pieces: each unit, then each counted line. */
export function piecesOf(ctx: SaleContext, o: Order): SoldPiece[] {
  const out: SoldPiece[] = [];
  for (const s of o.serials) {
    const u = ctx.unitOf.get(s);
    const price = o.prices[s] ?? 0;
    out.push({
      order: o,
      skuId: u?.skuId ?? "",
      serial: s,
      qty: 1,
      price,
      list: o.listPrices?.[s] ?? price,
      cost: u === undefined ? 0 : ctx.costAt(s, o.ts),
    });
  }
  for (const l of o.lines ?? [])
    out.push({
      order: o,
      skuId: l.skuId,
      serial: "",
      qty: l.qty,
      price: l.price,
      list: l.listPrice ?? l.price,
      cost: lineCost(ctx.db.stockMoves, l.id),
    });
  return out;
}

function soldPieces(db: MockDb, p: Period): SoldPiece[] {
  const ctx = saleContext(db);
  return db.orders
    .filter((o) => within(o.ts, p))
    .flatMap((o) => piecesOf(ctx, o));
}

const pieceName = (ctx: SaleContext, x: SoldPiece): string =>
  x.serial !== ""
    ? ctx.nameOfSerial(x.serial)
    : `${ctx.skuName(x.skuId)} ×${x.qty}`;

/** The lines a sale adds to when it is made. */
interface SaleBuilders {
  readonly sales: LineBuilder;
  readonly charges: LineBuilder;
  readonly discounts: LineBuilder;
  readonly cogsSold: LineBuilder;
}

/**
 * A sale's revenue and the cost of what it sold, on the day it was made:
 * each piece at the shop's asking price (plus anything charged above it),
 * what was knocked off that price and the discount code as Olsera's
 * Potongan penjualan, the sale's charges, and what each piece cost.
 */
function addSale(ctx: SaleContext, o: Order, b: SaleBuilders): SoldPiece[] {
  const pieces = piecesOf(ctx, o);
  for (const x of pieces) {
    const description = pieceName(ctx, x);
    b.sales.add({
      date: o.ts,
      ref: o.code,
      description,
      amount: Math.max(x.list, x.price) * x.qty,
    });
    b.discounts.add({
      date: o.ts,
      ref: o.code,
      description,
      amount: -Math.max(0, x.list - x.price) * x.qty,
    });
    b.cogsSold.add({ date: o.ts, ref: o.code, description, amount: x.cost });
  }
  b.discounts.add({
    date: o.ts,
    ref: o.code,
    description:
      ctx.db.discounts.find((d) => d.id === o.discountId)?.code ?? "",
    amount: -o.discount,
  });
  b.charges.add({
    date: o.ts,
    ref: o.code,
    description: o.extraNote ?? "",
    amount: o.extra ?? 0,
  });
  return pieces;
}

/** What a return took off a sale's bill (its RETUR adjustment). */
const returnItem = (
  o: Order,
  a: NonNullable<Order["adjustments"]>[number],
): PnlItem => ({
  date: a.at,
  ref: a.code ?? o.code,
  description: `${o.code} · ${a.reason}`,
  amount: -a.amount,
});

/** A returned unit back into stock at what it cost — unless taken back since. */
function unitBackItem(ctx: SaleContext, e: UnitEvent): PnlItem | undefined {
  if (e.refCode !== undefined && ctx.withdrawn.has(e.refCode)) return undefined;
  return {
    date: e.at,
    ref: e.refCode ?? "",
    description: ctx.nameOfSerial(e.serial),
    amount: -ctx.costAt(e.serial, e.at),
  };
}

/** Returned counted pieces back into stock at what they cost going out. */
const countedBackItem = (ctx: SaleContext, m: StockMove): PnlItem => ({
  date: m.at,
  ref: m.refCode ?? "",
  description: `${ctx.skuName(m.skuId)} ×${m.qty}`,
  amount: -m.qty * m.cost,
});

/** What a marketplace kept on a sale's itemised payouts. */
function settlementFeeItems(ctx: SaleContext, o: Order): PnlItem[] {
  const out: PnlItem[] = [];
  for (const s of ctx.settlementsOf.get(o.id) ?? [])
    for (const f of s.fees)
      out.push({
        date: o.ts,
        ref: o.code,
        description: `${s.channel} · ${f.label ?? f.kind}`,
        amount: f.amount,
      });
  return out;
}

/** An expense as a line's item, named by the sale it is about. */
const expenseItem = (
  ctx: SaleContext,
  e: MockDb["expenses"][number],
): PnlItem => ({
  date: e.date,
  ref:
    e.orderId === undefined ? "" : (ctx.orderById.get(e.orderId)?.code ?? ""),
  description: [e.label, e.note].filter(Boolean).join(" · "),
  amount: e.amount,
});

/**
 * The expense kinds below the gross profit that the statement counts, and
 * the line each is on — the operating costs, then the non-operating ones.
 */
const EXPENSE_LINES: readonly (readonly [kind: string, key: string])[] = [
  ...OPERATING_KINDS.map((k) => [k, k] as const),
  ["BUNGA", "interestOut"],
  ["SELISIH", "mismatchOut"],
  ["KOMPENSASI", "compensation"],
];

/** Profit & Loss for one period. */
export function profitLoss(db: MockDb, p: Period): ProfitLoss {
  const ctx = saleContext(db);
  const { costAt: unitCost, nameOfSerial, skuName } = ctx;

  // ── Pendapatan ────────────────────────────────────────────────────────
  const sale: SaleBuilders = {
    sales: new LineBuilder(),
    charges: new LineBuilder(),
    discounts: new LineBuilder(),
    cogsSold: new LineBuilder(),
  };
  const outside = new LineBuilder();
  const returns = new LineBuilder();
  const salesInPeriod = db.orders.filter((o) => within(o.ts, p));
  for (const o of salesInPeriod) addSale(ctx, o, sale);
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
      if (a.type === "RETUR" && within(a.at, p)) returns.add(returnItem(o, a));

  const revenue: PnlLine[] = [
    sale.sales.line("sales"),
    outside.line("outsideSales"),
    sale.charges.line("charges"),
    sale.discounts.line("discounts"),
    returns.line("returns"),
  ];
  const totalRevenue = sum(revenue);

  // ── Biaya pokok penjualan ─────────────────────────────────────────────
  // What came back goes back into stock at what it cost — unless the return
  // was taken back since, which put the unit back out.
  const cogsBack = new LineBuilder();
  for (const e of db.events)
    if (e.type === "RETUR_PELANGGAN" && within(e.at, p)) {
      const item = unitBackItem(ctx, e);
      if (item !== undefined) cogsBack.add(item);
    }
  for (const m of db.stockMoves)
    if (m.type === "RETUR_PELANGGAN" && within(m.at, p))
      cogsBack.add(countedBackItem(ctx, m));
  const cogs: PnlLine[] = [
    sale.cogsSold.line("cogsSold"),
    cogsBack.line("cogsReturned"),
  ];
  const totalCogs = sum(cogs);
  const grossProfit = totalRevenue - totalCogs;

  // ── Beban operasional ─────────────────────────────────────────────────
  // What a marketplace kept, on the sales of this period. Only where somebody
  // itemised the payout — an unitemised one is still inside the sale. Since
  // 2026-10-30 it is on the SAME line as a bank's fees (owner: "why have
  // double?"): both are what somebody kept on the way to the shop's account.
  const marketplaceFees = salesInPeriod.flatMap((o) =>
    settlementFeeItems(ctx, o),
  );
  const expenseLine = (kind: string): PnlLine => {
    const b = new LineBuilder();
    for (const e of db.expenses)
      if (e.kind === kind && within(e.date, p)) b.add(expenseItem(ctx, e));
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
    // Interest, a balance short, a customer's compensation.
    ...EXPENSE_LINES.slice(OPERATING_KINDS.length).map(([kind, key]) => ({
      ...expenseLine(kind),
      key,
    })),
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
  for (const l of unitLosses(db, unitCost))
    if (within(l.at, p))
      b.add({
        date: l.at,
        ref: l.ref,
        description: nameOfSerial(l.serial),
        amount: l.amount,
      });
  const isLoss = lossReasons(db);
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

/** A unit leaving stock as a counted loss (+), or found again (−), at cost. */
export interface UnitLoss {
  readonly serial: string;
  readonly at: string;
  readonly ref: string;
  readonly amount: number;
}

/**
 * Every counted loss of a unit and every find that gives one back, over all
 * time — the units' half of `stockWriteOffs`, which takes the period's. One
 * purchase invoice's P&L (2026-12-08) takes its own units' from here, so a
 * loss reads the same on both.
 */
export function unitLosses(
  db: MockDb,
  unitCost: (serial: string, at: string) => number,
): UnitLoss[] {
  const out: UnitLoss[] = [];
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
    // across every event, since a unit lost last month may be found in this
    // one.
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
      if (counts)
        out.push({
          serial,
          at: e.at,
          ref: e.refCode ?? "",
          amount: (lost ? 1 : -1) * unitCost(serial, e.at),
        });
    }
  }
  return out;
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

/**
 * One month of the trend: the six summary figures, in the summary's order
 * (owner 2026-12-09), for a graph and its table.
 */
export interface MonthFigures {
  /** First day of the month. */
  readonly month: Date;
  readonly revenue: number;
  readonly cogs: number;
  readonly grossProfit: number;
  readonly operating: number;
  /** `operatingProfit`. */
  readonly ebit: number;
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
      cogs: r.totalCogs,
      grossProfit: r.grossProfit,
      operating: r.totalOperating,
      ebit: r.operatingProfit,
      netProfit: r.netProfit,
    });
  }
  return out;
}

/** A piece and what it fetched once the sale's discount code is shared out. */
export interface NetPiece {
  readonly piece: SoldPiece;
  /** Its share of the sale's discount code, split by price. */
  readonly codeShare: number;
  /** What it sold for, less `codeShare`. */
  readonly revenue: number;
}

/**
 * Each piece worth what it sold for less its share of its sale's discount
 * code, the code split over the sale's pieces by price (owner ask
 * 2026-10-23, Profit per unit). Pass every piece of a sale — the split is
 * over the pieces given, grouped by sale. Profit per unit and one purchase
 * invoice's P&L (`inboundProfitLoss`, 2026-12-08) both read a piece's
 * revenue from here, so the two cannot split one code two ways.
 */
export function netOfCode(pieces: readonly SoldPiece[]): NetPiece[] {
  const orderValue = new Map<string, number>();
  for (const x of pieces)
    orderValue.set(
      x.order.id,
      (orderValue.get(x.order.id) ?? 0) + x.price * x.qty,
    );
  return pieces.map((x) => {
    const value = orderValue.get(x.order.id) ?? 0;
    const gross = x.price * x.qty;
    const codeShare =
      value === 0 ? 0 : Math.round((x.order.discount * gross) / value);
    return { piece: x, codeShare, revenue: gross - codeShare };
  });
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
  const rows = new Map<
    string,
    { sold: number; revenue: number; cost: number }
  >();
  for (const { piece: x, revenue } of netOfCode(soldPieces(db, p))) {
    if (x.serial !== "" && returned.has(x.serial)) continue;
    const row = rows.get(x.skuId) ?? { sold: 0, revenue: 0, cost: 0 };
    row.sold += x.qty;
    row.revenue += revenue;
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
  /** The sale's revenue on the statement, less what returns took off it. */
  readonly revenue: number;
  /** What the pieces still sold cost (`costOfUnit`, `lineCost`). */
  readonly cost: number;
  readonly profit: number;
  /** `profit / revenue`, 0–1; 0 when the sale is worth nothing now. */
  readonly margin: number;
  /**
   * The costs naming this sale — its payout's marketplace fees, its courier,
   * a compensation (`SaleProfitLoss.totalCosts`). For the Per invoice tab
   * (2026-12-08); the Statement's Invoice profit column stays gross.
   */
  readonly costs: number;
  /** `profit − costs`: the faktur P&L's net profit. */
  readonly netProfit: number;
  /** `netProfit / revenue`; 0 when the sale is worth nothing now. */
  readonly netMargin: number;
  /** What the customer has paid of the bill (`SaleProfitLoss.collected`). */
  readonly collected: number;
  /** What is still to be paid (`SaleProfitLoss.outstanding`). */
  readonly outstanding: number;
  /** `netProfit − outstanding` (`SaleProfitLoss.realisedProfit`). */
  readonly realisedProfit: number;
  /** What of `collected` a marketplace holds (`SaleProfitLoss.marketplace`). */
  readonly marketplace: readonly SaleMarketplaceMoney[];
  /**
   * What was sold, one entry per product with how many are still sold (a
   * piece a customer brought back is not) — the Sales tab's *Items* column
   * (owner ask 2026-12-09: *"what was sold and the profit"*).
   */
  readonly items: readonly { readonly name: string; readonly qty: number }[];
}

/** "AIR 13\" M1 8/256 ×2, MAGSAFE 60W" — a sale's items on one line. */
export const itemsText = (items: InvoiceProfitRow["items"]): string =>
  items.map((i) => (i.qty > 1 ? `${i.name} ×${i.qty}` : i.name)).join(", ");

/** A sale's pieces, one entry per product name, returned pieces left out. */
function itemsOf(
  pieces: readonly SalePnlItem[],
): { readonly name: string; readonly qty: number }[] {
  const byName = new Map<string, number>();
  for (const p of pieces) {
    const qty = p.qty - p.returnedQty;
    if (qty <= 0) continue;
    byName.set(p.name, (byName.get(p.name) ?? 0) + qty);
  }
  return [...byName].map(([name, qty]) => ({ name, qty }));
}

/**
 * Profit per invoice, for the sales made in a period — the Statement's
 * Revenue less its Cost of units sold, one sale at a time: each row is the
 * gross profit of that sale's own statement (`saleProfitLoss`).
 *
 * Revenue is the goods at what they sold for, less the discount code, plus
 * the sale's charges — less what a return took off it (the RETUR
 * adjustments). Cost is what every piece cost, less the pieces a customer
 * brought back on THIS receipt (a unit sold, returned and sold again costs
 * the second sale, not the first). What a marketplace kept stays an
 * operating cost on the Statement and is not taken off here, as it is not
 * taken off the gross profit there.
 *
 * ⚠️ 2026-12-08: built from the statement's own pieces rather than the bill
 * (`billAfterReturns`). The two differ only on a sale from before the
 * trade-in was recorded gross (2026-10-31), whose `total` had the trade-in
 * netted off — which the statement never counted as a discount — and on a
 * return that was taken back since, whose unit had stayed out of the cost
 * while its bill came back. The column on the Statement now adds up to the
 * Statement.
 */
export function invoiceProfits(db: MockDb, p: Period): InvoiceProfitRow[] {
  const ctx = saleContext(db);
  const customers = new Map(db.customers.map((c) => [c.id, c]));
  return db.orders
    .filter((o) => within(o.ts, p))
    .map((o) => {
      const s = saleStatement(ctx, o);
      const who = o.customerId ? customers.get(o.customerId) : undefined;
      return {
        orderId: o.id,
        code: o.code,
        at: o.ts,
        customer: who ? customerLabel(who) : "",
        revenue: s.totalRevenue,
        cost: s.totalCogs,
        profit: s.grossProfit,
        margin: s.totalRevenue === 0 ? 0 : s.grossProfit / s.totalRevenue,
        costs: s.totalCosts,
        netProfit: s.netProfit,
        netMargin: s.margin,
        collected: s.collected,
        outstanding: s.outstanding,
        realisedProfit: s.realisedProfit,
        marketplace: s.marketplace,
        items: itemsOf(s.items),
      };
    })
    .sort((a, b) => b.at.localeCompare(a.at));
}

/**
 * One sale's own Profit & Loss (owner ask 2026-12-08: *"add a feature to see
 * the PnL per invoice"* — a full small statement for one sale, not just a
 * profit figure; shown on the sale's faktur to finance accounts only).
 */
export interface SaleProfitLoss {
  readonly orderId: string;
  readonly code: string;
  /** When it was sold, ISO. */
  readonly at: string;
  /** Sales at the asking price, charges, discounts, returns — in that order. */
  readonly revenue: readonly PnlLine[];
  readonly totalRevenue: number;
  /** What the pieces cost, and what came back into stock. */
  readonly cogs: readonly PnlLine[];
  readonly totalCogs: number;
  readonly grossProfit: number;
  /**
   * The costs tied to this sale, on the statement's lines: what a
   * marketplace kept on its payout (BIAYA_ADMIN), and every expense naming
   * it — the courier (ONGKIR), a customer's compensation, a bank's fee. Only
   * the lines with something on them.
   */
  readonly costs: readonly PnlLine[];
  readonly totalCosts: number;
  readonly netProfit: number;
  /** `netProfit / totalRevenue`; 0 when the sale is worth nothing now. */
  readonly margin: number;
  /**
   * The same revenue and cost, one row per piece sold (owner ask
   * 2026-12-09: *"make this a table as well"*): each piece's share of Sales,
   * of Discounts (the price knocked off plus its share of the discount code,
   * split as `netOfCode` splits it) and of Cost of units sold. With
   * `codeRemainder`, the charges, the returns and `cogsReturned` they add up
   * to `totalRevenue` and `totalCogs` exactly.
   */
  readonly items: readonly SalePnlItem[];
  /**
   * What of the discount code the split over `items` leaves unplaced — a
   * rupiah or two of rounding, or the whole code on a sale whose pieces sold
   * for nothing. Usually 0.
   */
  readonly codeRemainder: number;
  /** The discount code's name, or empty. */
  readonly discountCode: string;
  /** Pieces with no known cost: the profit is overstated by their cost. */
  readonly missingCost: readonly PnlItem[];
  /**
   * Paid through a marketplace whose payout is not recorded yet, so what
   * the marketplace keeps is not in `costs` (`isRecordedPayout`).
   */
  readonly feesPending: boolean;
  readonly returned: SaleReturnStatus;
  /** The bill after returns (`billAfterReturns`) — what is to be paid. */
  readonly bill: number;
  /**
   * What the customer has paid of the bill: `bill − outstanding`. Settled
   * money net of refunds, money a marketplace holds for the sale, and a
   * trade-in's TUKAR_TAMBAH share — what the sale's balance counts as paid.
   */
  readonly collected: number;
  /**
   * What is still to be paid: `customerDebtOf` (the Receivables rule — DUE
   * parts, the unaccounted gap, pending money no marketplace holds), capped
   * at the bill.
   */
  readonly outstanding: number;
  /**
   * Made (owner ask 2026-12-09): `netProfit − outstanding` — the profit the
   * money collected so far covers. Equals `netProfit` (the projected profit)
   * once the sale is paid; below zero while most of it is not.
   */
  readonly realisedProfit: number;
  /**
   * What of `collected` is with Shopee or Tokopedia rather than in the
   * shop's cash or bank (owner 2026-12-09: *"Collected, but give note still
   * in Shopee balance"*) — `saleMarketplaceMoney`. A note; `collected` and
   * `realisedProfit` count it either way.
   */
  readonly marketplace: readonly SaleMarketplaceMoney[];
}

/** One piece of a sale, as its P&L table draws it (`SaleProfitLoss.items`). */
export interface SalePnlItem {
  /** The product, without the serial. */
  readonly name: string;
  /** Empty for a counted product. */
  readonly serial: string;
  readonly qty: number;
  /** At the asking price (or what it was charged, if above) — of Sales. */
  readonly sale: number;
  /** Knocked off `sale`, its discount-code share included — of Discounts. */
  readonly discount: number;
  /** Of `discount`, its share of the discount code. */
  readonly codeShare: number;
  /** `sale − discount`. */
  readonly revenue: number;
  /** What it cost — of Cost of units sold. */
  readonly cost: number;
  /** Of `qty`, how many a customer brought back on this sale. */
  readonly returnedQty: number;
}

/**
 * What a sale's customer has paid and still owes (2026-12-09): the bill
 * after returns; outstanding by the Receivables rule (`customerDebtOf`),
 * capped at the bill; collected the rest — settled money net of refunds,
 * money a marketplace holds for it, and a trade-in's share.
 */
export function saleCollection(o: Order): {
  readonly bill: number;
  readonly collected: number;
  readonly outstanding: number;
} {
  const bill = billAfterReturns(o);
  const outstanding = Math.max(0, Math.min(bill, customerDebtOf(o)));
  return { bill, collected: bill - outstanding, outstanding };
}

/** The statement of one sale (see `SaleProfitLoss`), or undefined. */
export function saleProfitLoss(
  db: MockDb,
  orderId: string,
): SaleProfitLoss | undefined {
  const o = db.orders.find((x) => x.id === orderId);
  return o === undefined ? undefined : saleStatement(saleContext(db), o);
}

/**
 * One sale in the period statement's six lines (owner 2026-12-09): its
 * selling costs (`costs` — marketplace fees, the courier, a compensation)
 * are its operating expenses, and a single sale has no non-operating result,
 * so EBIT and net income are both its `netProfit`.
 */
export function salePnlSummary(r: SaleProfitLoss): readonly PnlSummaryLine[] {
  return pnlSummary({
    totalRevenue: r.totalRevenue,
    totalCogs: r.totalCogs,
    totalOperating: r.totalCosts,
    totalOther: 0,
  });
}

/**
 * The lines one sale adds, wherever in time they fall: the sale on its day
 * (`addSale`, as the statement adds it), its returns on theirs, and the
 * costs that name it. Summed over every month, the period statement
 * attributes exactly these to the sale.
 */
function saleStatement(ctx: SaleContext, o: Order): SaleProfitLoss {
  const { db } = ctx;
  const sale: SaleBuilders = {
    sales: new LineBuilder(),
    charges: new LineBuilder(),
    discounts: new LineBuilder(),
    cogsSold: new LineBuilder(),
  };
  const pieces = addSale(ctx, o, sale);

  const returns = new LineBuilder();
  const returnCodes = new Set<string>();
  for (const a of o.adjustments ?? [])
    if (a.type === "RETUR") {
      returns.add(returnItem(o, a));
      if (a.code !== undefined) returnCodes.add(a.code);
    }

  // A unit is back from THIS sale when it came back after it and before it
  // was sold again — the same unit can be on several receipts.
  const soldAt = Date.parse(o.ts);
  const back = new Set<string>();
  const cogsBack = new LineBuilder();
  for (const serial of o.serials) {
    const resold = Math.min(
      ...(ctx.soldTimes.get(serial) ?? []).filter((t) => t > soldAt),
    );
    for (const e of ctx.backEvents.get(serial) ?? []) {
      const at = Date.parse(e.at);
      if (at < soldAt || at >= resold) continue;
      const item = unitBackItem(ctx, e);
      if (item === undefined) continue;
      cogsBack.add(item);
      back.add(serial);
    }
  }
  const lineIds = new Set((o.lines ?? []).map((l) => l.id));
  for (const m of ctx.countedBacks)
    if (
      m.orderId === o.id ||
      (m.orderLineId !== undefined && lineIds.has(m.orderLineId)) ||
      (m.orderId === undefined &&
        m.refCode !== undefined &&
        returnCodes.has(m.refCode))
    )
      cogsBack.add(countedBackItem(ctx, m));

  const revenue = [
    sale.sales.line("sales"),
    sale.charges.line("charges"),
    sale.discounts.line("discounts"),
    returns.line("returns"),
  ];
  const cogs = [sale.cogsSold.line("cogsSold"), cogsBack.line("cogsReturned")];
  const totalRevenue = sum(revenue);
  const totalCogs = sum(cogs);
  const grossProfit = totalRevenue - totalCogs;

  const fees = settlementFeeItems(ctx, o);
  const costs = EXPENSE_LINES.map(([kind, key]) => {
    const b = new LineBuilder();
    for (const e of ctx.expensesOf.get(o.id) ?? [])
      if (e.kind === kind) b.add(expenseItem(ctx, e));
    if (kind === "BIAYA_ADMIN") for (const f of fees) b.add(f);
    return b.line(key);
  }).filter((l) => l.amount !== 0);
  const totalCosts = sum(costs);
  const netProfit = grossProfit - totalCosts;

  // The same Sales, Discounts and Cost of units sold, piece by piece. `pieces`
  // is the serials in order, then the counted lines in order (`piecesOf`).
  const lines = o.lines ?? [];
  const items = netOfCode(pieces).map(({ piece: x, codeShare }, i) => {
    const sale = Math.max(x.list, x.price) * x.qty;
    const discount = Math.max(0, x.list - x.price) * x.qty + codeShare;
    const line = i < o.serials.length ? undefined : lines[i - o.serials.length];
    return {
      name: ctx.skuName(x.skuId),
      serial: x.serial,
      qty: x.qty,
      sale,
      discount,
      codeShare,
      revenue: sale - discount,
      cost: x.cost,
      returnedQty:
        line === undefined
          ? back.has(x.serial)
            ? 1
            : 0
          : Math.min(line.qty, line.returnedQty ?? 0),
    };
  });
  const codeRemainder = o.discount - items.reduce((n, x) => n + x.codeShare, 0);

  const feesPending = paymentsOf(o).some(
    (p) =>
      p.state !== "DUE" &&
      (POT_CHANNELS as readonly (string | undefined)[]).includes(p.channel) &&
      !isRecordedPayout(db.settlements.find((s) => s.paymentId === p.id)),
  );

  const { bill, collected, outstanding } = saleCollection(o);

  return {
    orderId: o.id,
    code: o.code,
    at: o.ts,
    revenue,
    totalRevenue,
    cogs,
    totalCogs,
    grossProfit,
    costs,
    totalCosts,
    netProfit,
    margin: totalRevenue === 0 ? 0 : netProfit / totalRevenue,
    items,
    codeRemainder,
    discountCode:
      ctx.db.discounts.find((d) => d.id === o.discountId)?.code ?? "",
    missingCost: pieces
      .filter((x) => x.cost <= 0)
      .map((x) => ({
        date: o.ts,
        ref: o.code,
        description: pieceName(ctx, x),
        amount: 0,
      })),
    feesPending,
    returned: saleReturnStatus(o.serials, back, o.lines),
    bill,
    collected,
    outstanding,
    realisedProfit: netProfit - outstanding,
    marketplace: saleMarketplaceMoney(db, o),
  };
}
