/**
 * Reconciled days are frozen (owner ask 2026-12-17) — the book close, back.
 *
 * > *"I think the reconciliation should be like freeze so the day before that
 * > cannot change anymore."*
 *
 * Once a day's bank and cash are both reconciled, that day and every day
 * before it are frozen (`frozenThrough`, packages/domain reconFreeze.ts): no
 * money movement dated on them is added, changed or removed. Only an owner
 * reopens a frozen day (Reconciliation → Daily log), which un-freezes it and
 * every day after it until it is reconciled again.
 *
 * Every door that asked the retired book close (2026-10-27) asks this again:
 * the payment editors, the debt dialog, a return's undo, an adjustment's or a
 * service charge's delete, sale deletion. `mock/store.ts` refuses any other
 * write that would move a frozen day's money (`frozenViolation`), and the
 * server refuses the same (packages/db store/freeze.ts).
 *
 * `AppSettings.booksClosedAt` (`finance.booksClosedAt`) is still read and
 * written by the store and still ignored: the lock is the reconciliation now.
 *
 * Pure: no React, no store. `test/bookClose.test.ts` is the spec.
 */
import {
  frozenThrough,
  isFrozenDay,
  jakartaDateOf,
  type FreezeRecLike,
} from "@nusantara/domain";
import { orderBalance } from "./salePayments.js";

/**
 * What this file reads: the store's reconciliations. Pass the whole `db` —
 * the name is kept from the book close, whose callers passed `db.settings`.
 */
export interface BookCloseSettings {
  readonly reconciliations?: readonly FreezeRecLike[];
}

/**
 * The last frozen day (YYYY-MM-DD), or undefined when nothing is frozen.
 * Today is never frozen — a reconciled day freezes from the next day on.
 */
export function frozenDay(
  source: BookCloseSettings | undefined,
  now: Date = new Date(),
): string | undefined {
  return (
    frozenThrough(source?.reconciliations ?? [], jakartaDateOf(now)) ??
    undefined
  );
}

/**
 * Is a transaction dated `at` — an ISO instant or a YYYY-MM-DD day — on a
 * frozen day? Read as the shop's (Asia/Jakarta) day.
 */
export function isBookClosed(
  at: string | undefined,
  source: BookCloseSettings | undefined,
): boolean {
  return isFrozenDay(at, frozenDay(source) ?? null);
}

/**
 * Is this SALE locked by the closed book? (owner ask 2026-10-22: *"by default
 * should close book to all the payment that already settled (need to get X,
 * received X, no pending), and we can still add received amount even if it is
 * closed"*.)
 *
 * A closed month locks only what is finished: a sale dated inside it whose
 * bill is wholly in the shop's hands — nothing pending with a marketplace,
 * nothing owed. A sale still waiting on money stays open after the close, so
 * the payout or the customer's payment can still be recorded, and corrected.
 * Frozen since 2026-12-17 when its day is reconciled.
 */
export function isSaleLocked(
  order: Parameters<typeof orderBalance>[0] | undefined,
  settings: BookCloseSettings | undefined,
): boolean {
  if (order === undefined || !isBookClosed(order.ts, settings)) return false;
  const b = orderBalance(order);
  return b.fullySettled && b.pending === 0 && b.customerOwes === 0;
}
