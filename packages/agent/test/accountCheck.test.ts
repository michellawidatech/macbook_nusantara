import { describe, expect, it } from "vitest";
import { checkReply, looksEnglish } from "../src/policy.js";

// The 100-account check of 2026-12-28, round 2: what the second fix round
// still let through.
const check = (
  message: string,
  customerTexts: string[],
  sourceTexts: string[] = [],
) =>
  checkReply({
    message,
    sourceCount: 1,
    unknownSources: 0,
    sourceTexts,
    customerTexts,
  });

describe("looksEnglish", () => {
  it.each([
    'The cheapest MacBook we have is Air 13" 2013 at 2,5jt, then Air 2015 starting from 2,8jt',
    "Hello! Can I get more info on this?",
  ])("reads %s as English", (t) => expect(looksEnglish(t)).toBe(true));
  it.each([
    "1jt an",
    "Ooh, okok 👍🙏",
    'Ada kak, Air 13" M1 8/256 battery health 90% mulai 8,8jt. Rencananya buat apa kak?',
    "Untuk yang M1 Pro is the best ya kak, mau aku cariin yang mana?",
  ])("leaves %s as Indonesian", (t) => expect(looksEnglish(t)).toBe(false));
});

describe("checkReply — account check round 2 (2026-12-28)", () => {
  it("refuses an English reply to a customer writing Indonesian (#19)", () => {
    expect(
      check(
        "The cheapest MacBook we have is Air 13\" 2013 at 2,5jt\n\nWhat's the MacBook for? Maybe we can find something that fits better",
        ["1jt an", "Ooh, okok 👍🙏"],
      ),
    ).toBe("WRONG_LANGUAGE");
  });

  it("lets English through once the customer wrote English", () => {
    expect(
      check("Hi! What is the MacBook for? We can help you find one", [
        "Hello! Can I get more info on this?",
      ]),
    ).toBeNull();
  });

  it("passes staff's instalment answer (#2, #47, #58)", () => {
    expect(
      check(
        "Bisa kak, pakai kartu kredit, Spaylater atau Kredivo via Shopee ya 😊",
        ["permisi, kaka mau liat pricelist cicilan nya bolee?"],
        [
          "Cukup bawa KTP dan datang langsung ke toko ya kak 😊 Nanti tim kami bantu cekkan opsi dan estimasi cicilan",
        ],
      ),
    ).toBeNull();
  });

  it("refuses an instalment provider or tenor staff do not offer", () => {
    expect(
      check(
        "Bisa kak, pakai Akulaku tenor 12 bulan ya 😊",
        ["permisi, kaka mau liat pricelist cicilan nya bolee?"],
        [
          "Cukup bawa KTP dan datang langsung ke toko ya kak 😊 Nanti tim kami bantu cekkan opsi dan estimasi cicilan",
        ],
      ),
    ).toBe("FACT_NOT_IN_SOURCE");
  });

  it("passes the approved instalment answer", () => {
    expect(
      check(
        "Cukup bawa KTP dan datang langsung ke toko ya kak 😊 Nanti tim kami bantu cekkan opsi cicilannya",
        ["cicilan bisa?"],
        [
          "Cukup bawa KTP dan datang langsung ke toko ya kak 😊 Nanti tim kami bantu cekkan opsi dan estimasi cicilan",
        ],
      ),
    ).toBeNull();
  });
});
