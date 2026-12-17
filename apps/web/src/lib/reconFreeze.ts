/**
 * The store's own check that a frozen day's money does not move (owner ask
 * 2026-12-17: *"the reconciliation should be like freeze so the day before
 * that cannot change anymore"*).
 *
 * The doors that already asked the book close (`lib/bookClose.ts`) refuse
 * before anybody types. This is the net under all of them: `mock/store.ts`
 * runs every mutation through `frozenViolation`, which compares the settled
 * BANK and CASH movements dated on frozen days — the rows the daily
 * reconciliation adds up (`cashflowRows`, `potOfRow`) — before and after. Any difference
 * refuses the whole mutation, whichever screen made it: a payment edited, a
 * sale deleted, an expense re-dated into a frozen day, a marketplace deduction
 * typed on a payout that landed then. The server checks the same rows by
 * collection (packages/db store/freeze.ts).
 *
 * What it does NOT freeze: money still pending or owed (a promise is not a
 * movement), and anything that is not money — a sale's customer, a note, a
 * unit's grade.
 */
import { isFrozenDay } from "@nusantara/domain";
import type { MockDb } from "../mock/seed.js";
import type { TFunction } from "../i18n/translate.js";
import { frozenDay } from "./bookClose.js";
import { cashflowRows, isVoided, potOfRow } from "./cashflowRows.js";

/** What `cashflowRows` reads — a mutation touching none of it moves no money. */
const MONEY_COLLECTIONS = [
  "orders",
  "events",
  "stockMoves",
  "incomes",
  "expenses",
  "returns",
  "pos",
  "deposits",
  "settlements",
  "customers",
  "paymentMethods",
  "customerPurchases",
  "reservations",
] as const satisfies readonly (keyof MockDb)[];

/** Descriptions are not compared, so the words need not be real. */
const plainT: TFunction = (key, def) => (typeof def === "string" ? def : key);

const prints = new WeakMap<MockDb, Map<string, string>>();

/** One line per settled movement dated on or before `through`. */
function frozenPrint(db: MockDb, through: string): string {
  let byDay = prints.get(db);
  const kept = byDay?.get(through);
  if (kept !== undefined) return kept;
  const lines: string[] = [];
  for (const r of cashflowRows(db, plainT)) {
    if (r.status !== "SETTLED" || isVoided(r)) continue;
    // What the daily count adds up: the drawer and the bank. A marketplace's
    // seller balance, money from another bank and a trade-in are in neither,
    // and a Shopee payout recorded today for last week stays possible.
    if (!r.inBalance || potOfRow(r) === undefined) continue;
    if (!isFrozenDay(r.at, through)) continue;
    lines.push(
      [
        r.key,
        r.direction,
        r.amount,
        r.methodCode,
        r.inBalance ? "in" : "out",
        r.at,
      ].join("|"),
    );
  }
  const out = lines.sort().join("\n");
  if (byDay === undefined) {
    byDay = new Map();
    prints.set(db, byDay);
  }
  byDay.set(through, out);
  return out;
}

/**
 * The frozen day a mutation would change, or undefined when it changes none.
 * Judged by the days frozen BEFORE it: reconciling a day may still correct
 * that day's money in the same save, and an owner's reopen frees it.
 */
export function frozenViolation(
  before: MockDb,
  after: MockDb,
): string | undefined {
  const through = frozenDay(before);
  if (through === undefined) return undefined;
  if (MONEY_COLLECTIONS.every((c) => before[c] === after[c])) return undefined;
  return frozenPrint(before, through) === frozenPrint(after, through)
    ? undefined
    : through;
}

/** The store's refusal, read by `StoreGate`, which words it. */
export const FROZEN_PREFIX = "FROZEN:";
