/**
 * Reconciled days are frozen (owner ask 2026-12-17).
 *
 * > *"I think the reconciliation should be like freeze so the day before that
 * > cannot change anymore."*
 *
 * Once a day's BANK and CASH are both reconciled, that day — and every day
 * before it — is frozen FROM THE NEXT DAY ON: no money movement dated on it
 * may be added, changed or removed. Today never freezes: the count is taken
 * at closing, and a sale rung up after it must still go in (the Daily log
 * then shows the day ✗, which is the truth). This REVERSES 2026-10-27's "a reconciled period that is later
 * edited is FLAGGED, not refused".
 *
 * What un-freezes is a reconciliation in `OPEN`: a day saved with a difference
 * left, or a day an owner reopened. Such a day stays open, and so does every
 * day after it, until it is reconciled again — staff can then correct it, and
 * saving its count freezes it once more. A day nobody reconciled at all (a
 * gap) is frozen with the days around it: it is behind a reconciled day.
 *
 * Only DAILY rows decide it. A month's statement matching is a separate check
 * and freezes nothing by itself.
 *
 * Pure: the browser (`apps/web/src/lib/bookClose.ts`) and the server
 * (`packages/db` store context) read the same rule.
 */

/** The slice of a reconciliation this rule reads. */
export interface FreezeRecLike {
  readonly kind: string;
  readonly pot: string;
  /** YYYY-MM-DD, the shop's (Asia/Jakarta) calendar day. */
  readonly periodStart: string;
  readonly status: string;
}

/** The day before a YYYY-MM-DD day. */
export function previousDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * The last frozen day (YYYY-MM-DD, inclusive), or null when nothing is.
 * `today` is the shop's day now — never frozen itself.
 */
export function frozenThrough(
  recs: readonly FreezeRecLike[],
  today: string,
): string | null {
  const done = new Map<string, Set<string>>();
  let earliestOpen: string | null = null;
  for (const r of recs) {
    if (r.kind !== "DAILY") continue;
    if (r.status === "OPEN") {
      if (earliestOpen === null || r.periodStart < earliestOpen)
        earliestOpen = r.periodStart;
      continue;
    }
    const pots = done.get(r.periodStart) ?? new Set<string>();
    pots.add(r.pot);
    done.set(r.periodStart, pots);
  }
  // The last day with both pots reconciled, and before any day left open.
  let latest: string | null = null;
  for (const [day, pots] of done) {
    if (!pots.has("BANK") || !pots.has("CASH")) continue;
    if (earliestOpen !== null && day >= earliestOpen) continue;
    if (day >= today) continue;
    if (latest === null || day > latest) latest = day;
  }
  return latest;
}

/** The shop's calendar day (Asia/Jakarta, UTC+7, no DST) of an instant. */
export function jakartaDateOf(at: string | Date): string {
  const ms = typeof at === "string" ? Date.parse(at) : at.getTime();
  return new Date(ms + 7 * 3_600_000).toISOString().slice(0, 10);
}

/**
 * Is a movement on this day frozen? `day` is YYYY-MM-DD, or an ISO instant,
 * which is read as the shop's day.
 */
export function isFrozenDay(
  day: string | undefined,
  through: string | null,
): boolean {
  if (through === null || day === undefined || day === "") return false;
  const d = day.length > 10 ? jakartaDateOf(day) : day;
  return d <= through;
}
