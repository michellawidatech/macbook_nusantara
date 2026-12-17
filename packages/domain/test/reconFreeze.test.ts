import { describe, expect, it } from "vitest";
import {
  frozenThrough,
  isFrozenDay,
  jakartaDateOf,
  previousDay,
  type FreezeRecLike,
} from "../src/reconFreeze.js";

const day = (
  periodStart: string,
  status = "MATCHED",
  pots: string[] = ["BANK", "CASH"],
): FreezeRecLike[] =>
  pots.map((pot) => ({ kind: "DAILY", pot, periodStart, status }));

const TODAY = "2026-12-17";

describe("frozenThrough", () => {
  it("is nothing when no day is reconciled", () => {
    expect(frozenThrough([], TODAY)).toBeNull();
  });

  it("is the latest day with both pots reconciled — gaps before it included", () => {
    expect(
      frozenThrough(
        [...day("2026-12-14"), ...day("2026-12-16", "ADJUSTED")],
        TODAY,
      ),
    ).toBe("2026-12-16");
  });

  it("needs both pots", () => {
    expect(
      frozenThrough(
        [...day("2026-12-14"), ...day("2026-12-16", "MATCHED", ["BANK"])],
        TODAY,
      ),
    ).toBe("2026-12-14");
  });

  it("never freezes today: a sale after the count still goes in", () => {
    expect(frozenThrough([...day("2026-12-16"), ...day(TODAY)], TODAY)).toBe(
      "2026-12-16",
    );
  });

  it("stops before a day left open, and keeps everything after it open", () => {
    expect(
      frozenThrough(
        [
          ...day("2026-12-13"),
          ...day("2026-12-14"),
          ...day("2026-12-15", "OPEN", ["BANK"]),
          ...day("2026-12-15", "MATCHED", ["CASH"]),
          ...day("2026-12-16"),
        ],
        TODAY,
      ),
    ).toBe("2026-12-14");
  });

  it("freezes nothing when the only reconciled days come after an open one", () => {
    expect(
      frozenThrough(
        [...day("2026-12-10", "OPEN"), ...day("2026-12-16")],
        TODAY,
      ),
    ).toBeNull();
  });

  it("ignores months", () => {
    expect(
      frozenThrough(
        [
          {
            kind: "MONTHLY",
            pot: "BANK",
            periodStart: "2026-11-01",
            status: "RECONCILED",
          },
          {
            kind: "MONTHLY",
            pot: "BANK",
            periodStart: "2026-10-01",
            status: "OPEN",
          },
        ],
        TODAY,
      ),
    ).toBeNull();
  });
});

describe("days", () => {
  it("reads an instant as the shop's day", () => {
    expect(jakartaDateOf("2026-12-16T16:59:59.000Z")).toBe("2026-12-16");
    expect(jakartaDateOf("2026-12-16T17:00:00.000Z")).toBe("2026-12-17");
    expect(jakartaDateOf(new Date("2026-12-16T17:00:00.000Z"))).toBe(
      "2026-12-17",
    );
  });

  it("goes back a day across a month", () => {
    expect(previousDay("2026-12-01")).toBe("2026-11-30");
  });

  it("says whether a day or an instant is frozen", () => {
    expect(isFrozenDay("2026-12-16", null)).toBe(false);
    expect(isFrozenDay(undefined, "2026-12-16")).toBe(false);
    expect(isFrozenDay("", "2026-12-16")).toBe(false);
    expect(isFrozenDay("2026-12-16", "2026-12-16")).toBe(true);
    expect(isFrozenDay("2026-12-17", "2026-12-16")).toBe(false);
    expect(isFrozenDay("2026-12-16T16:30:00.000Z", "2026-12-16")).toBe(true);
    expect(isFrozenDay("2026-12-16T17:30:00.000Z", "2026-12-16")).toBe(false);
  });
});
