/**
 * Profit & Loss of a purchase — one inbound (PI-…) at a time (owner ask
 * 2026-12-08: *"have a tab to see the inbound and invoice in the PnL page,
 * then in inbound"*). What the machines an invoice bought have earned so far,
 * what they cost, what is still on the shelf, what went back to the supplier
 * and what was lost.
 *
 * ## How a unit is read
 *
 * A unit belongs to the invoice it came off (`Unit.poId`). Each one is, today,
 * exactly one of:
 *
 * - **Sold** — on its LAST sale since the shop last bought it back
 *   (`boughtBackAt`), unless a customer return after that sale stands (one
 *   taken back since puts nothing back, as on the Statement). A unit sold,
 *   returned and sold again counts on the second receipt; one returned and
 *   not sold again is back on the shelf.
 * - **Returned to the supplier** — with the credit the return recorded. It is
 *   money coming back against the invoice, not a profit or a loss here.
 * - **Lost** — out of stock as a counted loss (`unitLosses`, which respects
 *   `Reason.countsAsLoss`, 2026-12-07), at its cost then.
 * - **In stock** — everything else the shop still owns, at what it costs now,
 *   including a unit adjusted out for internal use, a transfer or a service
 *   trip (not a loss — the machine is still the shop's).
 *
 * ## The figures, and why they agree with the Statement
 *
 * - A sold unit's revenue is its price on the sale less its share of the
 *   sale's discount code, split by price (`netOfCode`, Profit per unit's own
 *   split). Its cost is the Statement's (`saleContext().costAt`: buy +
 *   shipping & tax share + repairs − write-downs as they stood at the sale).
 *   So its profit is exactly what that unit adds to the sale's gross profit,
 *   and an invoice whose units are a sale's only pieces makes that sale's
 *   gross profit to the rupiah (`test/inboundProfitLoss.test.ts`).
 * - **Not attributed**: a sale's charges (delivery), its marketplace fees
 *   and its other costs. They belong to the sale, not to any one machine, and
 *   no helper splits them per piece — the faktur's own P&L shows them.
 * - Write-downs of the invoice's units (since their last buy-back) and their
 *   counted losses come off: **net realised profit** = profit on the units
 *   sold − write-downs − losses. The margin is that over their revenue.
 * - **Total cost** is the purchase at cost of goods: the machines at their
 *   invoice price, their shipping & tax share, the repairs since, and the
 *   counted lines at their arrival cost. *Earned back* is the revenue of the
 *   units sold over it.
 *
 * ## Counted products
 *
 * A counted product (an accessory, `lib/stock.ts`) is costed by moving
 * average per variant across every invoice, and a sale's `TERJUAL` move does
 * not say which purchase its pieces came from. So a counted line here is
 * what was BOUGHT — pieces, cost each at arrival, returned to the supplier —
 * and what is on hand now across all purchases at the average cost. Its sales
 * are in no realised figure: attributing them would be invented.
 *
 * Every sale counted is every sale TO DATE: "in stock" is today's shelf, so
 * the sales beside it have to be today's too.
 *
 * ## Made and making (owner ask 2026-12-09)
 *
 * *"The P&L should show … how much they are making, and how much they have
 * made."* Decided the same day: **made = realised profit** (`netProfit`
 * above); **making = projected profit** = realised + every unit still in
 * stock at its asking price less what it costs now (`priceOf`: the unit's
 * own price, else its variant's — what the till would quote). A unit in
 * stock with no asking price (Rp 0 or none) is left OUT of the projection
 * and named in `unpriced`, so the screen can say so rather than project a
 * giveaway. Counted products stay out, as above. The projected margin is
 * that profit over the projected revenue (units sold + priced units in
 * stock at asking); *capital recovered* is `earnedBack`.
 *
 * Pure: no React, no store. `test/inboundProfitLoss.test.ts` is the spec.
 */
import type { MockDb } from "../mock/seed.js";
import {
  netOfCode,
  piecesOf,
  saleContext,
  unitLosses,
  within,
  type NetPiece,
  type Period,
  type PnlItem,
  type PnlLine,
  type SaleContext,
  type UnitLoss,
} from "./profitLoss.js";
import { costIndex, isBuyBack, type UnitCost } from "./service.js";
import { averageCost, onHand, pieceCostIn } from "./stock.js";
import { priceOf } from "./unitPrice.js";

type Unit = MockDb["units"][number];
type Order = MockDb["orders"][number];
type Po = MockDb["pos"][number];

/** A unit of the invoice, sold. */
export interface InboundSoldUnit {
  readonly serial: string;
  readonly skuId: string;
  readonly name: string;
  readonly orderId: string;
  /** The sale's code, SI-… */
  readonly code: string;
  /** When it was sold, ISO. */
  readonly at: string;
  /** What it was charged on the sale. */
  readonly price: number;
  /** Its share of the sale's discount code. */
  readonly codeShare: number;
  /** `price − codeShare`. */
  readonly revenue: number;
  /** What it cost at the sale — the Statement's figure. */
  readonly cost: number;
  readonly profit: number;
}

/** A unit of the invoice the shop still owns. */
export interface InboundHeldUnit {
  readonly serial: string;
  readonly skuId: string;
  readonly name: string;
  /** `Unit.status` — TERSEDIA, QC, SERVIS, KOREKSI_KELUAR… */
  readonly status: string;
  /** What it costs now (after write-downs). */
  readonly cost: number;
  /**
   * What the shop asks for it now (`priceOf`: its own price, else its
   * variant's); undefined when neither is set — then it is not projected.
   */
  readonly asking?: number;
}

/** A unit of the invoice that went back to the supplier. */
export interface InboundReturnedUnit {
  readonly serial: string;
  readonly skuId: string;
  readonly name: string;
  /** The return document, SP-…, or "" when none is on file. */
  readonly code: string;
  readonly date: string;
  readonly cost: number;
  /** What the return credits back (`ReturnRec.expectedCredit`). */
  readonly credit: number;
}

/** A unit of the invoice lost, as a counted loss. */
export interface InboundLostUnit {
  readonly serial: string;
  readonly skuId: string;
  readonly name: string;
  readonly at: string;
  /** Net of any find since: what the loss still costs. */
  readonly amount: number;
}

/** A counted line of the invoice — bought, never attributed. */
export interface InboundCountedLine {
  readonly poItemId: string;
  readonly skuId: string;
  readonly name: string;
  /** Pieces that arrived, net of take-backs. */
  readonly qty: number;
  /** One piece at arrival: the line's price plus its expense share. */
  readonly costEach: number;
  /** `qty × costEach`. */
  readonly cost: number;
  /** Pieces sent back to the supplier off this invoice. */
  readonly returnedQty: number;
  /** On hand now, across every purchase of the variant. */
  readonly onHand: number;
  /** The variant's moving average cost now. */
  readonly averageCost: number;
}

export interface InboundProfitLoss {
  readonly poId: string;
  /** PI-… */
  readonly code: string;
  /** The supplier's own invoice number. */
  readonly invoice: string;
  /** YYYY-MM-DD, the invoice's date. */
  readonly date: string;
  readonly supplier: string;
  readonly unitsBought: number;
  /** Counted pieces bought. */
  readonly piecesBought: number;
  /** Units bought, shipping & tax, repairs, counted products. */
  readonly purchase: readonly PnlLine[];
  readonly totalCost: number;
  /** Revenue of the units sold, and their cost. */
  readonly sales: readonly PnlLine[];
  readonly soldRevenue: number;
  readonly soldCost: number;
  /** `soldRevenue − soldCost` — their gross profit on the Statement. */
  readonly soldProfit: number;
  /** Write-downs, and units lost. */
  readonly losses: readonly PnlLine[];
  readonly totalLosses: number;
  /** `soldProfit − totalLosses`. */
  readonly netProfit: number;
  /** `netProfit / soldRevenue`; 0 when nothing has sold. */
  readonly margin: number;
  /**
   * Capital recovered: `soldRevenue / totalCost`; 0 when nothing cost
   * anything.
   */
  readonly earnedBack: number;
  /** `soldRevenue` + the asking price of every priced unit in stock. */
  readonly projectedRevenue: number;
  /** `netProfit` + Σ (asking − cost) over the priced units in stock. */
  readonly projectedProfit: number;
  /** `projectedProfit / projectedRevenue`; 0 when there is no revenue. */
  readonly projectedMargin: number;
  /** Serials in stock with no asking price — outside the projection. */
  readonly unpriced: readonly string[];
  readonly sold: readonly InboundSoldUnit[];
  readonly inStock: readonly InboundHeldUnit[];
  readonly inStockCost: number;
  readonly returned: readonly InboundReturnedUnit[];
  readonly lost: readonly InboundLostUnit[];
  readonly counted: readonly InboundCountedLine[];
  /** Serials with no cost: their profit is overstated by it. */
  readonly missingCost: readonly string[];
  /** Serials marked sold with no sale on record — in no figure. */
  readonly soldUnrecorded: readonly string[];
}

/** Everything the invoices are read through, built once for many. */
interface InboundContext {
  readonly db: MockDb;
  readonly sale: SaleContext;
  readonly cost: (u: Unit) => UnitCost;
  /** Each serial's last buy-back, ISO. */
  readonly buyBack: ReadonlyMap<string, string>;
  readonly ordersOf: ReadonlyMap<string, readonly Order[]>;
  readonly lossesOf: ReadonlyMap<string, readonly UnitLoss[]>;
  readonly unitsOf: ReadonlyMap<string, readonly Unit[]>;
  /** Each sale's pieces with the code shared out, built on first ask. */
  readonly netPieces: Map<string, readonly NetPiece[]>;
  /** A variant's asking price (`Sku.price`), 0 when unknown. */
  readonly skuPrice: (skuId: string) => number;
}

function push<T>(m: Map<string, T[]>, key: string, x: T): void {
  const list = m.get(key);
  if (list === undefined) m.set(key, [x]);
  else list.push(x);
}

function inboundContext(db: MockDb): InboundContext {
  const sale = saleContext(db);
  const buyBack = new Map<string, string>();
  for (const e of db.events)
    if (isBuyBack(e)) {
      const was = buyBack.get(e.serial);
      if (was === undefined || e.at > was) buyBack.set(e.serial, e.at);
    }
  const ordersOf = new Map<string, Order[]>();
  for (const o of db.orders) for (const s of o.serials) push(ordersOf, s, o);
  const lossesOf = new Map<string, UnitLoss[]>();
  for (const l of unitLosses(db, sale.costAt)) push(lossesOf, l.serial, l);
  const unitsOf = new Map<string, Unit[]>();
  for (const u of [...db.units].sort((a, b) =>
    a.serial.localeCompare(b.serial),
  ))
    if (u.poId) push(unitsOf, u.poId, u);
  return {
    db,
    sale,
    cost: costIndex(db),
    buyBack,
    ordersOf,
    lossesOf,
    unitsOf,
    netPieces: new Map(),
    skuPrice: (() => {
      const prices = new Map(db.skus.map((k) => [k.id, k.price]));
      return (skuId: string) => prices.get(skuId) ?? 0;
    })(),
  };
}

/** The sale a unit is sold on now, if it is: its last, not since returned. */
function currentSale(ix: InboundContext, serial: string): Order | undefined {
  const since = ix.buyBack.get(serial);
  let last: Order | undefined;
  for (const o of ix.ordersOf.get(serial) ?? []) {
    if (since !== undefined && Date.parse(o.ts) < Date.parse(since)) continue;
    if (last === undefined || Date.parse(o.ts) > Date.parse(last.ts)) last = o;
  }
  if (last === undefined) return undefined;
  const soldAt = Date.parse(last.ts);
  const back = (ix.sale.backEvents.get(serial) ?? []).some(
    (e) =>
      Date.parse(e.at) >= soldAt &&
      !(e.refCode !== undefined && ix.sale.withdrawn.has(e.refCode)),
  );
  return back ? undefined : last;
}

function soldUnit(ix: InboundContext, u: Unit, o: Order): InboundSoldUnit {
  let pieces = ix.netPieces.get(o.id);
  if (pieces === undefined) {
    pieces = netOfCode(piecesOf(ix.sale, o));
    ix.netPieces.set(o.id, pieces);
  }
  const p = pieces.find((x) => x.piece.serial === u.serial)!;
  return {
    serial: u.serial,
    skuId: u.skuId,
    name: ix.sale.skuName(u.skuId),
    orderId: o.id,
    code: o.code,
    at: o.ts,
    price: p.piece.price,
    codeShare: p.codeShare,
    revenue: p.revenue,
    cost: p.piece.cost,
    profit: p.revenue - p.piece.cost,
  };
}

const GONE = new Set(["HILANG", "KOREKSI_KELUAR"]);

/** Sums a line's items — the line and its total cannot drift. */
function line(key: string, items: readonly PnlItem[]): PnlLine {
  const kept = items.filter((i) => i.amount !== 0);
  const amount = kept.reduce((n, i) => n + i.amount, 0);
  return { key, amount: amount === 0 ? 0 : amount, items: kept };
}

const sumLines = (ls: readonly PnlLine[]): number =>
  ls.reduce((n, l) => n + l.amount, 0);

function counted(ix: InboundContext, po: Po): InboundCountedLine[] {
  const { db } = ix;
  const moves = db.stockMoves.filter((m) => m.poId === po.id);
  const out: InboundCountedLine[] = [];
  for (const item of po.items) {
    const mine = moves.filter((m) => m.poItemId === item.id);
    const qty = mine
      .filter((m) => m.type === "MASUK" || m.type === "MASUK_BATAL")
      .reduce((n, m) => n + m.qty, 0);
    if (qty <= 0) continue;
    const arrival = mine.find((m) => m.type === "MASUK");
    const costEach = arrival === undefined ? 0 : pieceCostIn(db, arrival);
    // A return names the invoice; the line when it can, else the product.
    const returnedQty = -moves
      .filter(
        (m) =>
          m.type === "RETUR_SUPPLIER" &&
          (m.poItemId === item.id ||
            (m.poItemId === undefined && m.skuId === item.skuId)),
      )
      .reduce((n, m) => n + m.qty, 0);
    out.push({
      poItemId: item.id,
      skuId: item.skuId,
      name: ix.sale.skuName(item.skuId),
      qty,
      costEach,
      cost: qty * costEach,
      returnedQty,
      onHand: onHand(db.stockMoves, item.skuId),
      averageCost: averageCost(db, item.skuId),
    });
  }
  return out;
}

function statementOf(ix: InboundContext, po: Po): InboundProfitLoss {
  const { db } = ix;
  const units = ix.unitsOf.get(po.id) ?? [];
  const nameOf = (u: Unit) => `${ix.sale.skuName(u.skuId)} · ${u.serial}`;

  const buy: PnlItem[] = [];
  const shipping: PnlItem[] = [];
  const repairs: PnlItem[] = [];
  const revenue: PnlItem[] = [];
  const cogs: PnlItem[] = [];
  const writeDowns: PnlItem[] = [];
  const lostItems: PnlItem[] = [];
  const sold: InboundSoldUnit[] = [];
  const inStock: InboundHeldUnit[] = [];
  const returned: InboundReturnedUnit[] = [];
  const lost: InboundLostUnit[] = [];
  const missingCost: string[] = [];
  const soldUnrecorded: string[] = [];

  for (const u of units) {
    const c = ix.cost(u);
    const name = nameOf(u);
    const item = (amount: number): PnlItem => ({
      date: po.date,
      ref: u.serial,
      description: name,
      amount,
    });
    buy.push(item(c.buy));
    shipping.push(item(c.shippingTax));
    repairs.push(item(c.repair));
    if (c.buy + c.shippingTax <= 0) missingCost.push(u.serial);

    const since = ix.buyBack.get(u.serial);
    for (const w of db.writeDowns ?? [])
      if (
        w.serial === u.serial &&
        (since === undefined || w.createdAt >= since)
      )
        writeDowns.push({
          date: w.date,
          ref: u.serial,
          description: `${name} · ${w.reason}`,
          amount: w.amount,
        });
    const losses = (ix.lossesOf.get(u.serial) ?? []).filter(
      (l) => since === undefined || l.at >= since,
    );
    for (const l of losses)
      lostItems.push({
        date: l.at,
        ref: l.ref,
        description: name,
        amount: l.amount,
      });
    const lossNet = losses.reduce((n, l) => n + l.amount, 0);

    const o = currentSale(ix, u.serial);
    if (o !== undefined) {
      const s = soldUnit(ix, u, o);
      sold.push(s);
      revenue.push({
        date: o.ts,
        ref: o.code,
        description: name,
        amount: s.revenue,
      });
      cogs.push({ date: o.ts, ref: o.code, description: name, amount: s.cost });
      continue;
    }
    if (u.status === "RETUR_SUPPLIER") {
      const r = db.returns
        .filter(
          (x) =>
            x.kind === "SUPPLIER" &&
            x.serial === u.serial &&
            x.status !== "CANCELLED",
        )
        .sort((a, b) => b.date.localeCompare(a.date))[0];
      returned.push({
        serial: u.serial,
        skuId: u.skuId,
        name: ix.sale.skuName(u.skuId),
        code: r?.code ?? "",
        date: r?.date ?? "",
        cost: c.total,
        credit: r?.expectedCredit ?? 0,
      });
      continue;
    }
    if (GONE.has(u.status) && lossNet > 0) {
      lost.push({
        serial: u.serial,
        skuId: u.skuId,
        name: ix.sale.skuName(u.skuId),
        at: losses[losses.length - 1]!.at,
        amount: lossNet,
      });
      continue;
    }
    if (u.status === "TERJUAL") {
      soldUnrecorded.push(u.serial);
      continue;
    }
    const asking = priceOf(u, ix.skuPrice(u.skuId));
    inStock.push({
      serial: u.serial,
      skuId: u.skuId,
      name: ix.sale.skuName(u.skuId),
      status: u.status,
      cost: c.total,
      ...(asking > 0 ? { asking } : {}),
    });
  }
  sold.sort(
    (a, b) => a.at.localeCompare(b.at) || a.serial.localeCompare(b.serial),
  );

  const countedLines = counted(ix, po);
  const purchase = [
    line("inboundBuy", buy),
    line("inboundShipping", shipping),
    line("inboundRepairs", repairs),
    line(
      "inboundCounted",
      countedLines.map((c) => ({
        date: po.date,
        ref: po.code,
        description: `${c.name} ×${c.qty}`,
        amount: c.cost,
      })),
    ),
  ];
  const sales = [line("inboundRevenue", revenue), line("cogsSold", cogs)];
  const losses = [
    line("writeDown", writeDowns),
    line("inboundLost", lostItems),
  ];
  const totalCost = sumLines(purchase);
  const soldRevenue = sales[0]!.amount;
  const soldCost = sales[1]!.amount;
  const soldProfit = soldRevenue - soldCost;
  const totalLosses = sumLines(losses);
  const netProfit = soldProfit - totalLosses;
  let projectedRevenue = soldRevenue;
  let projectedProfit = netProfit;
  for (const u of inStock)
    if (u.asking !== undefined) {
      projectedRevenue += u.asking;
      projectedProfit += u.asking - u.cost;
    }

  return {
    poId: po.id,
    code: po.code,
    invoice: po.invoice,
    date: po.date,
    supplier: db.suppliers.find((s) => s.id === po.supplierId)?.name ?? "",
    unitsBought: units.length,
    piecesBought: countedLines.reduce((n, c) => n + c.qty, 0),
    purchase,
    totalCost,
    sales,
    soldRevenue,
    soldCost,
    soldProfit,
    losses,
    totalLosses,
    netProfit,
    margin: soldRevenue === 0 ? 0 : netProfit / soldRevenue,
    earnedBack: totalCost === 0 ? 0 : soldRevenue / totalCost,
    projectedRevenue,
    projectedProfit,
    projectedMargin:
      projectedRevenue === 0 ? 0 : projectedProfit / projectedRevenue,
    unpriced: inStock
      .filter((u) => u.asking === undefined)
      .map((u) => u.serial),
    sold,
    inStock,
    inStockCost: inStock.reduce((n, u) => n + u.cost, 0),
    returned,
    lost,
    counted: countedLines,
    missingCost,
    soldUnrecorded,
  };
}

/** One purchase invoice's P&L (see the module), or undefined. */
export function inboundProfitLoss(
  db: MockDb,
  poId: string,
): InboundProfitLoss | undefined {
  const po = db.pos.find((p) => p.id === poId);
  return po === undefined ? undefined : statementOf(inboundContext(db), po);
}

/** One row of the P&L page's Per inbound tab. */
export interface InboundProfitRow {
  readonly poId: string;
  readonly code: string;
  readonly invoice: string;
  readonly supplier: string;
  /** YYYY-MM-DD. */
  readonly date: string;
  readonly unitsBought: number;
  readonly piecesBought: number;
  readonly totalCost: number;
  readonly unitsSold: number;
  readonly soldRevenue: number;
  readonly soldCost: number;
  readonly soldProfit: number;
  /** Write-downs and losses. */
  readonly losses: number;
  readonly netProfit: number;
  readonly margin: number;
  readonly unitsInStock: number;
  readonly inStockCost: number;
  readonly earnedBack: number;
  /** Realised + the priced units in stock at asking (2026-12-09). */
  readonly projectedProfit: number;
  readonly projectedMargin: number;
  /**
   * The units still in stock at their asking price less what they cost —
   * `projectedProfit − netProfit`: the Sales tab's *Potential profit* (owner
   * ask 2026-12-09: *"the potential profit if not sold yet"*, for the
   * inbound). Priced units only, as the projection.
   */
  readonly potentialProfit: number;
  /** Units in stock with no asking price — outside the projection. */
  readonly unpriced: number;
  /** The invoice has counted lines, whose sales are in no figure. */
  readonly hasCounted: boolean;
  /** Units with no cost recorded. */
  readonly missingCost: number;
}

/**
 * Profit per inbound (owner ask 2026-12-08): a row per purchase invoice
 * RECEIVED and dated in the period, each with every sale of its units to
 * date — the period picks the purchases, not the sales (see the module).
 */
export function inboundProfits(db: MockDb, p: Period): InboundProfitRow[] {
  const ix = inboundContext(db);
  return db.pos
    .filter((po) => po.status === "RECEIVED" && within(po.date, p))
    .map((po) => {
      const r = statementOf(ix, po);
      return {
        poId: r.poId,
        code: r.code,
        invoice: r.invoice,
        supplier: r.supplier,
        date: r.date,
        unitsBought: r.unitsBought,
        piecesBought: r.piecesBought,
        totalCost: r.totalCost,
        unitsSold: r.sold.length,
        soldRevenue: r.soldRevenue,
        soldCost: r.soldCost,
        soldProfit: r.soldProfit,
        losses: r.totalLosses,
        netProfit: r.netProfit,
        margin: r.margin,
        unitsInStock: r.inStock.length,
        inStockCost: r.inStockCost,
        earnedBack: r.earnedBack,
        projectedProfit: r.projectedProfit,
        projectedMargin: r.projectedMargin,
        potentialProfit: r.projectedProfit - r.netProfit,
        unpriced: r.unpriced.length,
        hasCounted: r.counted.length > 0,
        missingCost: r.missingCost.length,
      };
    })
    .sort(
      (a, b) => b.date.localeCompare(a.date) || b.code.localeCompare(a.code),
    );
}
