/**
 * Reconciled days are frozen (owner ask 2026-12-17). `lib/bookClose.ts` has
 * why; the rule itself is packages/domain `frozenThrough`.
 */
import { describe, expect, it } from "vitest";
import { frozenDay, isBookClosed, isSaleLocked } from "../src/lib/bookClose.js";

const reconciled = (day: string, status = "MATCHED") =>
  (["BANK", "CASH"] as const).map((pot) => ({
    kind: "DAILY",
    pot,
    periodStart: day,
    status,
  }));

/** 15 and 16 December reconciled. */
const SHOP = {
  reconciliations: [...reconciled("2026-12-15"), ...reconciled("2026-12-16")],
};

const sale = (ts: string, settled: boolean) =>
  ({
    ts,
    total: 5_000_000,
    settled,
    payments: settled
      ? [
          {
            id: "p1",
            method: "TUNAI",
            amount: 5_000_000,
            state: "SETTLED" as const,
            at: ts,
          },
        ]
      : [],
  }) as unknown as Parameters<typeof isSaleLocked>[0];

describe("the frozen days", () => {
  it("freeze nothing until a day is reconciled", () => {
    expect(frozenDay(undefined)).toBeUndefined();
    expect(frozenDay({})).toBeUndefined();
    expect(isBookClosed("2026-12-16T03:00:00.000Z", {})).toBe(false);
  });

  it("run through the last reconciled day, read as the shop's day", () => {
    expect(frozenDay(SHOP)).toBe("2026-12-16");
    expect(isBookClosed("2026-12-01", SHOP)).toBe(true);
    // 23:30 in Jakarta on the 16th is still the 16th.
    expect(isBookClosed("2026-12-16T16:30:00.000Z", SHOP)).toBe(true);
    // 00:30 on the 17th is not.
    expect(isBookClosed("2026-12-16T17:30:00.000Z", SHOP)).toBe(false);
    expect(isBookClosed(undefined, SHOP)).toBe(false);
  });

  it("open again from a reopened day on", () => {
    const reopened = {
      reconciliations: [
        ...reconciled("2026-12-15", "OPEN"),
        ...reconciled("2026-12-16"),
      ],
    };
    expect(frozenDay(reopened)).toBeUndefined();
    expect(isBookClosed("2026-12-16", reopened)).toBe(false);
  });

  it("lock a finished sale on a frozen day, and not one still owed", () => {
    expect(isSaleLocked(sale("2026-12-16T03:00:00.000Z", true), SHOP)).toBe(
      true,
    );
    expect(isSaleLocked(sale("2026-12-16T03:00:00.000Z", false), SHOP)).toBe(
      false,
    );
    expect(isSaleLocked(sale("2026-12-17T03:00:00.000Z", true), SHOP)).toBe(
      false,
    );
    expect(isSaleLocked(undefined, SHOP)).toBe(false);
  });
});
