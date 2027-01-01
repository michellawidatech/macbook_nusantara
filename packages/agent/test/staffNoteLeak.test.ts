/**
 * Go-live day, 2026-11-30 — what reached a customer and must never again:
 * hand-over lines written as notes to a colleague, and "Siap kak" as the
 * answer to "Minus apa?".
 */
import { describe, expect, it } from "vitest";
import {
  checkHoldingMessage,
  finishReply,
  readsAsStaffNote,
} from "../src/index.js";

describe("readsAsStaffNote", () => {
  it.each([
    "Maksudnya apa min? (Pelanggan bingung kenapa kami masih cek detail minus unitnya)",
    "Itu bodinya ada dekok dekok gitu ya min? (tanya detail kondisi bodi/lecet)",
    "Pelanggan tanya OS maksimal Pro 2016",
    "Kak dia tanya apakah minusnya ada di layar",
    "Customer komplain soal baterai",
    "Ini unitnya kak (customer minta info cycle count)",
  ])("blocks: %s", (t) => expect(readsAsStaffNote(t)).toBe(true));

  it.each([
    "Soal detail minus unitnya masih dicek tim kami ya kak",
    'Ada Pro 14" M1 Pro 16/1TB, Rp 16.000.000 (tinggal 1 unit)',
    "Budget min 10jt ada Air M2 kak",
    "Kondisinya mulus, belum pernah servis",
  ])("lets through: %s", (t) => expect(readsAsStaffNote(t)).toBe(false));

  it("makes a hand-over line fall back to the shop's fixed words", () => {
    expect(
      checkHoldingMessage(
        "Maksudnya apa min? (Pelanggan bingung kenapa kami masih cek detail minus unitnya)",
      ),
    ).toBe("STAFF_NOTE");
  });
});

describe("finishReply never answers a question with a bare 'Siap kak'", () => {
  it("says sorry it is still being checked, the third time they ask", () => {
    // The chat that day: the confirm line, then "masih dicek", then "Siap
    // kak" to "Minus apa?".
    const first = "Untuk detail minus unitnya nanti tim kami konfirmasi ya kak";
    const again = "Soal detail minus unitnya masih dicek tim kami ya kak";
    const out = finishReply(first, {
      first: false,
      earlier: [{ text: again }, { text: first }],
      customerText: "Minus apa?",
    });
    expect(out).not.toBe("Siap kak");
    expect(out).toMatch(/tunggu|kabari/i);
  });
});
