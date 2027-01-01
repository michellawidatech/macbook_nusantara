/**
 * Statement lines that cancel each other out (owner, 2026-12-03): the
 * owner's two real cases from November 2026.
 */
import { describe, expect, it } from "vitest";
import { offsettingGroups, type BankLine } from "../src/lib/bankMatch.js";

const line = (id: string, date: string, amount: number): BankLine => ({
  id,
  date,
  amount,
  description: id,
});

describe("offsettingGroups", () => {
  it("pairs an ongkir passed straight on (+111.500 / −111.500, same day)", () => {
    expect(
      offsettingGroups([
        line("135", "2026-11-24", 111_500),
        line("136", "2026-11-24", -111_500),
        line("137", "2026-11-24", 50_000),
      ]),
    ).toEqual([["135", "136"]]);
  });

  it("groups a double transfer refunded in one (+10.000 +10.000 / −20.000)", () => {
    expect(
      offsettingGroups([
        line("111", "2026-11-21", 10_000),
        line("112", "2026-11-21", 10_000),
        line("113", "2026-11-21", -20_000),
      ]),
    ).toEqual([["113", "111", "112"]]);
  });

  it("does not reach past three days, nor pair the same sign", () => {
    expect(
      offsettingGroups([
        line("a", "2026-11-01", 100_000),
        line("b", "2026-11-05", -100_000),
        line("c", "2026-11-10", 5_000),
        line("d", "2026-11-10", 5_000),
      ]),
    ).toEqual([]);
  });

  it("uses each line once, nearest day first", () => {
    expect(
      offsettingGroups([
        line("in", "2026-11-10", 75_000),
        line("far", "2026-11-12", -75_000),
        line("near", "2026-11-10", -75_000),
      ]),
    ).toEqual([["in", "near"]]);
  });
});
