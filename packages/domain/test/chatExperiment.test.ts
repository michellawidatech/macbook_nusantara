import { describe, expect, it } from "vitest";
import {
  AB_KEYS,
  abBucket,
  abRunning,
  assignArms,
  botGroupActive,
  botSwitchedOff,
  inAbWindow,
  abDay,
  parseAbConfig,
  type AbConfig,
} from "../src/chatExperiment.js";

const START = "2026-12-29T00:00:00.000+07:00";
const cfg = (over: Partial<AbConfig> = {}): AbConfig => ({
  start: new Date(START),
  end: null,
  pct: 25,
  cap: 10,
  ...over,
});

describe("parseAbConfig", () => {
  it("is null when no test has started", () => {
    expect(parseAbConfig({})).toBeNull();
    expect(parseAbConfig({ [AB_KEYS.start]: "not a date" })).toBeNull();
  });

  it("falls back to the owner's 25% / 10 a day", () => {
    const c = parseAbConfig({ [AB_KEYS.start]: START })!;
    expect(c.pct).toBe(25);
    expect(c.cap).toBe(10);
    expect(c.end).toBeNull();
  });

  it("reads share, cap and end, and clamps nonsense", () => {
    const c = parseAbConfig({
      [AB_KEYS.start]: START,
      [AB_KEYS.end]: "2027-01-12T00:00:00+07:00",
      [AB_KEYS.pct]: "140",
      [AB_KEYS.cap]: "-3",
    })!;
    expect(c.pct).toBe(100);
    expect(c.cap).toBe(0);
    expect(c.end?.toISOString()).toBe("2027-01-11T17:00:00.000Z");
    expect(
      parseAbConfig({ [AB_KEYS.start]: START, [AB_KEYS.pct]: " " })!.pct,
    ).toBe(25);
    expect(
      parseAbConfig({ [AB_KEYS.start]: START, [AB_KEYS.pct]: "abc" })!.pct,
    ).toBe(25);
  });

  it("ignores an end that is not after the start", () => {
    const c = parseAbConfig({
      [AB_KEYS.start]: START,
      [AB_KEYS.end]: "2026-12-01T00:00:00Z",
    })!;
    expect(c.end).toBeNull();
  });
});

describe("window and running", () => {
  it("runs from start until end", () => {
    expect(abRunning(null, new Date())).toBe(false);
    expect(abRunning(cfg(), new Date("2026-12-28T12:00:00Z"))).toBe(false);
    expect(abRunning(cfg(), new Date("2026-12-30T00:00:00Z"))).toBe(true);
    const stopped = cfg({ end: new Date("2027-01-05T00:00:00Z") });
    expect(abRunning(stopped, new Date("2027-01-06T00:00:00Z"))).toBe(false);
    expect(inAbWindow(stopped, new Date("2027-01-04T00:00:00Z"))).toBe(true);
    expect(inAbWindow(stopped, new Date("2027-01-05T00:00:00Z"))).toBe(false);
  });

  it("days are Jakarta days", () => {
    expect(abDay(new Date("2026-12-29T16:59:00Z"))).toBe("2026-12-29");
    expect(abDay(new Date("2026-12-29T17:00:00Z"))).toBe("2026-12-30");
  });
});

describe("abBucket", () => {
  it("is stable for a number and reshuffles with the salt", () => {
    expect(abBucket("6281234", "a")).toBe(abBucket("6281234", "a"));
    const a = Array.from({ length: 200 }, (_, i) => abBucket(`62${i}`, "a"));
    const b = Array.from({ length: 200 }, (_, i) => abBucket(`62${i}`, "b"));
    expect(a).not.toEqual(b);
    expect(a.every((x) => x >= 0 && x < 100)).toBe(true);
  });

  it("puts about a quarter of numbers under 25", () => {
    const n = 4000;
    let under = 0;
    for (let i = 0; i < n; i++)
      if (abBucket(`628${1e8 + i}`, START) < 25) under++;
    expect(under / n).toBeGreaterThan(0.22);
    expect(under / n).toBeLessThan(0.28);
  });
});

describe("assignArms", () => {
  const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 29, h - 7, m)); // h is Jakarta wall clock

  it("leaves chats from before the start out of the test", () => {
    const arms = assignArms(
      [{ from: "62old", firstAt: new Date("2026-12-28T10:00:00Z") }],
      cfg(),
    );
    expect(arms.size).toBe(0);
  });

  it("100% with no cap is all BOT, 0% is all STAFF", () => {
    const threads = Array.from({ length: 30 }, (_, i) => ({
      from: `62${i}`,
      firstAt: at(9, i),
    }));
    expect([
      ...assignArms(threads, cfg({ pct: 100, cap: 0 })).values(),
    ]).toEqual(Array(30).fill("BOT"));
    expect([...assignArms(threads, cfg({ pct: 0 })).values()]).toEqual(
      Array(30).fill("STAFF"),
    );
  });

  it("caps BOT per Jakarta day in order of first message, the rest OVERFLOW", () => {
    const day1 = Array.from({ length: 5 }, (_, i) => ({
      from: `62d1-${i}`,
      firstAt: at(23, 50 - i), // later rows earlier in the list
    }));
    const day2 = Array.from({ length: 3 }, (_, i) => ({
      from: `62d2-${i}`,
      firstAt: new Date(Date.UTC(2026, 11, 29, 17, i)), // 00:0i on the 30th
    }));
    const arms = assignArms([...day1, ...day2], cfg({ pct: 100, cap: 2 }));
    // Day 1's two EARLIEST chats get the bot: d1-4 (23:46) and d1-3 (23:47).
    expect(arms.get("62d1-4")).toBe("BOT");
    expect(arms.get("62d1-3")).toBe("BOT");
    expect(arms.get("62d1-0")).toBe("OVERFLOW");
    // A new day, a new cap.
    expect(arms.get("62d2-0")).toBe("BOT");
    expect(arms.get("62d2-1")).toBe("BOT");
    expect(arms.get("62d2-2")).toBe("OVERFLOW");
  });

  it("orders ties by number so the answer never depends on row order", () => {
    const t = at(10);
    const a = assignArms(
      [
        { from: "62b", firstAt: t },
        { from: "62a", firstAt: t },
      ],
      cfg({ pct: 100, cap: 1 }),
    );
    const b = assignArms(
      [
        { from: "62a", firstAt: t },
        { from: "62b", firstAt: t },
        { from: "62a", firstAt: t },
      ],
      cfg({ pct: 100, cap: 1 }),
    );
    expect(a.get("62a")).toBe("BOT");
    expect(a.get("62b")).toBe("OVERFLOW");
    expect(b.get("62a")).toBe("BOT");
  });
});

describe("the bot group (2027-01-01)", () => {
  const first = new Date("2027-01-02T03:00:00Z");

  it("is active while the test runs, and 14 days after its first message once stopped", () => {
    expect(
      botGroupActive("BOT", first, true, new Date("2027-02-20T00:00:00Z")),
    ).toBe(true);
    expect(
      botGroupActive("BOT", first, false, new Date("2027-01-15T00:00:00Z")),
    ).toBe(true);
    expect(
      botGroupActive("BOT", first, false, new Date("2027-01-16T03:00:01Z")),
    ).toBe(false);
    expect(botGroupActive("STAFF", first, true, first)).toBe(false);
    expect(botGroupActive("OVERFLOW", first, true, first)).toBe(false);
    expect(botGroupActive(undefined, undefined, true, first)).toBe(false);
    expect(botGroupActive("BOT", undefined, false, first)).toBe(false);
  });

  it("only a person's switch-off silences a bot-group chat", () => {
    const byNobody = { autoReply: false, autoReplyById: null };
    const byStaff = { autoReply: false, autoReplyById: "s1" };
    expect(botSwitchedOff(byNobody, true)).toBe(false);
    expect(botSwitchedOff(byStaff, true)).toBe(true);
    expect(botSwitchedOff({ autoReply: true, autoReplyById: "s1" }, true)).toBe(
      false,
    );
    expect(botSwitchedOff(byNobody, false)).toBe(true);
    expect(
      botSwitchedOff({ autoReply: true, autoReplyById: null }, false),
    ).toBe(false);
    expect(botSwitchedOff(null, false)).toBe(false);
    expect(botSwitchedOff(null, true)).toBe(false);
  });
});
