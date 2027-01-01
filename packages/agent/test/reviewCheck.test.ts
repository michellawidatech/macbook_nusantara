/**
 * The nightly review's second reader (2027-01-01) and the code check on a
 * flagged price — pure, no model.
 */
import { describe, expect, it } from "vitest";
import {
  CHECK_SCHEMA,
  buildCheckPrompt,
  figureBackedByLookup,
  readCheck,
} from "../src/index.js";

const at = new Date("2027-01-01T07:00:00.000Z");

describe("the checker's prompt", () => {
  const prompt = buildCheckPrompt({
    lines: [
      { messageId: "wm_a", at, who: "customer", text: "Air M1\nada?" },
      { messageId: "wm_a", at, who: "bot", text: "Ada kak, 8,3jt" },
    ],
    units: [
      {
        serial: "AIRM1X",
        label: 'MacBook Air 13" M1 8/128',
        grade: "A",
        price: "Rp 7.800.000",
        status: "TERSEDIA",
      },
    ],
    flags: [
      {
        id: "flag_cuid_1",
        category: "WRONG_FACT",
        severity: "BAD",
        quote: "8,3jt",
        suggestion: "Quote 7,8jt.",
      },
      {
        id: "flag_cuid_2",
        category: "TONE",
        severity: "IMPROVE",
        quote: "Ada kak",
        suggestion: "Warmer.",
      },
    ],
  });

  it("asks where the reviewer is wrong and names the flags f1…fn", () => {
    expect(prompt.system).toMatch(/reviewer is WRONG/);
    expect(prompt.system).toMatch(/Opening hours/);
    expect(prompt.user).toContain("f1 [WRONG_FACT, BAD]");
    expect(prompt.user).toContain("f2 [TONE, IMPROVE]");
    expect(prompt.user).not.toContain("flag_cuid");
    expect(prompt.user).toContain("bot 01 Jan, 14:00] Ada kak, 8,3jt");
    expect(prompt.user).toContain("AIRM1X");
  });

  it("asks for one verdict per flag", () => {
    expect(
      CHECK_SCHEMA.properties.verdicts.items.properties.verdict.enum,
    ).toEqual(["CONFIRMED", "REJECTED"]);
  });
});

describe("the checker's prompt and what it must not carry", () => {
  const { user } = buildCheckPrompt({
    earlier: "Mau: Air M1.\nWA 0812 - 3456 - 7890",
    lines: [
      {
        messageId: "wm_a",
        at,
        who: "customer",
        text: "wa +62 (812) 3456-7890",
      },
    ],
    units: [],
    flags: [
      {
        id: "x",
        category: "OTHER",
        severity: "BAD",
        quote: "0812/3456/7890",
        suggestion: "Call 8123456789.",
      },
    ],
  });

  it("carries the earlier summary, and no phone number of theirs", () => {
    expect(user).toContain("Earlier in this chat (summary): Mau: Air M1.");
    expect(user).toContain("[number]");
    expect(user).not.toMatch(/3456/);
  });
});

describe("reading the checker's answer", () => {
  const ids = ["a", "b", "c"];

  it("reads a fenced answer; a flag with no verdict is absent", () => {
    const read = readCheck(
      'Here:\n```json\n{"verdicts":[{"flag":"f1","verdict":"confirmed","reason":"Right."},{"flag":"F2","verdict":"REJECTED","reason":"The price was shown."}]}\n```',
      ids,
    );
    expect([...read]).toEqual([
      ["a", { verdict: "CONFIRMED", reason: "Right." }],
      ["b", { verdict: "REJECTED", reason: "The price was shown." }],
    ]);
  });

  it("drops unknown flags and verdicts, and an unreadable answer is empty", () => {
    const read = readCheck(
      JSON.stringify({
        verdicts: [
          { flag: "f9", verdict: "CONFIRMED", reason: "x" },
          { flag: "f1", verdict: "MAYBE", reason: "x" },
          null,
        ],
      }),
      ids,
    );
    expect(read.size).toBe(0);
    expect(readCheck("no json", ids).size).toBe(0);
  });
});

describe("a flagged price the lookup showed", () => {
  const shown = [{ price: "Rp 8.300.000" }, { price: null }, {}];

  it("is backed when every figure is a shown price", () => {
    expect(figureBackedByLookup("Air M1 8/128 8,3jt kak", shown)).toBe(true);
    expect(figureBackedByLookup("Rp8.300.000 ya", [{ price: "8300000" }])).toBe(
      true,
    );
  });

  it("is not when one figure differs, or there is none", () => {
    expect(figureBackedByLookup("Air M1 8/128 7,8jt kak", shown)).toBe(false);
    expect(figureBackedByLookup("8,3jt, satunya 7,8jt", shown)).toBe(false);
    expect(figureBackedByLookup("Air M1 ready kak", shown)).toBe(false);
    expect(figureBackedByLookup("8,3jt", [])).toBe(false);
  });

  it("is not when a figure is there that cannot be read", () => {
    expect(figureBackedByLookup("Air M1 7,8-8,3jt kak", shown)).toBe(false);
    expect(figureBackedByLookup("8,3jt, satunya 7,8", shown)).toBe(false);
    expect(figureBackedByLookup("8,3jt, satunya 7800 aja", shown)).toBe(false);
    expect(figureBackedByLookup("Air 7,8 atau 8,3jt", shown)).toBe(false);
  });

  it("is not put off by specs, years, sizes and terms", () => {
    expect(
      figureBackedByLookup(
        'MacBook Air 13" 2020 M1 i5 16GB 8/256, Pro 14 inch, BH 90%, CC 312, garansi 1 bulan, tinggal 1 unit, buka jam 10.00: 8,3jt',
        shown,
      ),
    ).toBe(true);
  });

  it("ignores a link's digits and a battery reading", () => {
    expect(
      figureBackedByLookup(
        "8,3jt kak https://shopee.co.id/x-i.1.976133661 FCC 4.500 mAh",
        shown,
      ),
    ).toBe(true);
  });
});
