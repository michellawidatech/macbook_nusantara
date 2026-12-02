/**
 * The owner's bad replies of 2026-12-01, each pinned where the code decides
 * it: a tool call's parameters leaked into the message, a promise to notify
 * read as a stock claim, a goodbye handed to a colleague, Meta's pre-filled ad
 * line read as English, three cheap Airs for "Intel apa aja", and "link
 * shopee" with no shop link to give.
 */
import { describe, expect, it } from "vitest";
import {
  checkReply,
  isClosingAck,
  withoutConditional,
  type StockFact,
} from "../src/policy.js";
import {
  detectLanguage,
  isAdPrefill,
  sanitiseReply,
  unleakToolInput,
} from "../src/sanitise.js";
import { acrossTheRange, fitsSpec, unitSpecOf } from "../src/tools.js";
import { renderStoreFacts, SHOP_SHOPEE_URL } from "../src/systemFacts.js";
import { calculate } from "../src/calc.js";
import { finishReply, isHoursLine } from "../src/voice.js";
import { buildAgentPrompt } from "../src/prompt.js";
import { closingLine } from "../src/converse.js";
import { CONDUCT } from "../src/conduct.js";

describe("tool markup written into a reply", () => {
  const LEAKED =
    'Cocok kak, ada beberapa pilihan bagus dengan spek itu\n\nRencananya buat apa kak?\n<parameter name="sources">stock, chat</parameter>\n<parameter name="units">FVFD32M6MNHX,FVFZ51SFL413';

  it("takes the leaked parameters back out of the message", () => {
    expect(unleakToolInput({ message: LEAKED })).toEqual({
      message:
        "Cocok kak, ada beberapa pilihan bagus dengan spek itu\n\nRencananya buat apa kak?",
      sources: "stock, chat",
      units: "FVFD32M6MNHX,FVFZ51SFL413",
    });
  });

  it("never overwrites a parameter the call already filled", () => {
    expect(
      unleakToolInput({
        message: 'Halo kak <parameter name="sources">stock</parameter>',
        sources: "greeting",
      }),
    ).toEqual({ message: "Halo kak", sources: "greeting" });
  });

  it("leaves a clean call untouched", () => {
    const input = { message: "Halo kak", sources: "greeting" };
    expect(unleakToolInput(input)).toBe(input);
  });

  it("never lets markup reach the customer, whatever else happens", () => {
    expect(sanitiseReply(LEAKED)).toBe(
      "Cocok kak, ada beberapa pilihan bagus dengan spek itu\n\nRencananya buat apa kak?",
    );
    expect(sanitiseReply("Siap kak</invoke>")).toBe("Siap kak");
  });
});

describe("a promise to tell them when it is in", () => {
  const facts: StockFact[] = [
    {
      label: "MacBook Air 13 M3 8/256",
      available: true,
      prices: ["15000000"],
      count: 5,
    },
  ];
  const check = (message: string) =>
    checkReply({
      message,
      sourceCount: 1,
      unknownSources: 0,
      sourceTexts: [],
      stockFacts: facts,
    });

  it("is not a claim that the unit is on the shelf", () => {
    expect(
      withoutConditional(
        "Siap kak, nanti kami kabarin kalau Air M3 segel sudah ready ya",
      ),
    ).toBe("Siap kak, nanti kami kabarin ");
    expect(
      check(
        "Siap kak, nanti kami kabarin kalau Air M3 segel sudah ready ya\nKakak bisa datang langsung ke toko juga",
      ),
    ).toBeNull();
  });

  it("still checks the claim in front of it", () => {
    expect(
      withoutConditional("Air M2 ready kak, nanti aku kabarin kalau ada lagi"),
    ).toBe("Air M2 ready kak, nanti aku kabarin ");
    expect(
      check("Air M2 ready kak, nanti aku kabarin kalau ada yang lain"),
    ).toBe("AVAILABILITY_NOT_IN_SOURCE");
  });

  it("leaves a plain conditional offer alone", () => {
    expect(withoutConditional("Kalau mau yang lebih lega, ada juga 16GB")).toBe(
      "Kalau mau yang lebih lega, ada juga 16GB",
    );
  });
});

describe("a customer wrapping up", () => {
  it("is recognised, and never a question", () => {
    for (const t of [
      "Okeh kak di pertimbangkan dulu ya🙏🏻",
      "oke kak makasih",
      "aku pikir-pikir dulu ya kak",
      "nanti aku kabarin lagi",
    ])
      expect(isClosingAck(t), t).toBe(true);
    for (const t of [
      "dipertimbangkan dulu, tapi bisa kurang?",
      "ok kak, ada yang 16GB?",
      "makasih, berapa ongkirnya",
      "Air M1 ready?",
    ])
      expect(isClosingAck(t), t).toBe(false);
  });

  it("is answered with a plain close, in their language", () => {
    expect(closingLine("id")).toContain("Siap kak");
    expect(closingLine("en")).toContain("take your time");
    expect(closingLine("id")).not.toMatch(/tim kami|konfirmasi/);
  });
});

describe("Meta's pre-filled ad line", () => {
  it("is not read as English", () => {
    expect(isAdPrefill("Hello! Can I get more info on this?")).toBe(true);
    expect(detectLanguage("Hello! Can I get more info on this?")).toBe("id");
    expect(isAdPrefill("Hello! Can I get more info on this? ada air m1?")).toBe(
      false,
    );
    expect(detectLanguage("Hi, what is the price of this laptop")).toBe("en");
  });
});

describe("what is ready across a whole line", () => {
  const unit = (model: string, price: number) => ({
    price: BigInt(price),
    sku: { model: { name: model } },
  });

  it("is one unit per model, cheapest to dearest", () => {
    const got = acrossTheRange(
      [
        unit("Air 2017", 3_800_000),
        unit("Air 2013", 2_500_000),
        unit("Air 2015", 3_500_000),
        unit("Air 2015", 3_400_000),
        unit("Pro 2020", 9_500_000),
      ],
      12,
    );
    expect(got.map((u) => [u.sku.model.name, Number(u.price)])).toEqual([
      ["Air 2013", 2_500_000],
      ["Air 2015", 3_400_000],
      ["Air 2017", 3_800_000],
      ["Pro 2020", 9_500_000],
    ]);
  });

  it("spans the whole range when there are more models than fit", () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      unit(`Model ${i}`, 1_000_000 + i * 100_000),
    );
    const got = acrossTheRange(many, 5);
    expect(got).toHaveLength(5);
    expect(got[0]!.sku.model.name).toBe("Model 0");
    expect(got[4]!.sku.model.name).toBe("Model 29");
  });

  it("is a sort the model is told about", () => {
    expect(CONDUCT.find((r) => r.id === "range_list")?.text).toContain(
      'sort "range"',
    );
  });
});

describe("the shop's own Shopee store", () => {
  it("is the owner's link, word for word, and the bot may send it", () => {
    expect(SHOP_SHOPEE_URL).toBe(
      "https://shopee.co.id/macbooknusantara?categoryId=100644&entryPoint=ShopByPDP&itemId=22636164158",
    );
    const text = renderStoreFacts({
      name: "Macbook Nusantara",
      contact: null,
      stores: [],
      paymentMethods: [],
      dp: { amount: 500_000, days: 7 },
      shopLinks: { shopee: SHOP_SHOPEE_URL },
    });
    expect(text).toContain(SHOP_SHOPEE_URL);
    expect(
      checkReply({
        message: `Bisa kak, ini link Shopee toko kami\n${SHOP_SHOPEE_URL}`,
        sourceCount: 1,
        unknownSources: 0,
        sourceTexts: [text],
      }),
    ).toBeNull();
    expect(
      checkReply({
        message: "Ini link Shopee kami kak https://shopee.co.id/shop/123",
        sourceCount: 1,
        unknownSources: 0,
        sourceTexts: [text],
      }),
    ).toBe("LINK_INVENTED");
  });
});

describe("arithmetic is code", () => {
  it("reads the shop's way of writing money", () => {
    expect(calculate("12jt - 9,5jt")).toMatchObject({
      result: "2500000",
      rupiah: "Rp 2.500.000",
      short: "2,5jt",
    });
    expect(calculate("Rp 15.000.000 - 500rb")).toMatchObject({
      result: "14500000",
    });
    expect(calculate("(15000000 - 500000) / 12")).toMatchObject({
      result: "1208333",
    });
    expect(calculate("10% x 12jt")).toMatchObject({ result: "1200000" });
    expect(calculate("9,3jt - 12jt")).toMatchObject({ result: "-2700000" });
  });

  it("refuses what it cannot read, and never evaluates code", () => {
    expect(calculate("process.exit(1)")).toHaveProperty("error");
    expect(calculate("12 / 0")).toHaveProperty("error");
    expect(calculate("(1 + 2")).toHaveProperty("error");
    expect(calculate("")).toHaveProperty("error");
  });

  it("vouches for the figure it worked out", () => {
    const calc = JSON.stringify(calculate("12jt - 9,5jt"));
    const check = (sourceTexts: string[]) =>
      checkReply({
        message: "Masih sisa 2,5jt dari budget kakak",
        sourceCount: 1,
        unknownSources: 0,
        sourceTexts,
      });
    expect(check([])).toBe("AMOUNT_NOT_IN_SOURCE");
    expect(check([calc])).toBeNull();
    // ...and a figure of money is never read as a count of units.
    expect(
      checkReply({
        message: "Cuma 9,3jt kak",
        sourceCount: 1,
        unknownSources: 0,
        sourceTexts: ["Rp 9.300.000"],
      }),
    ).toBeNull();
  });

  it("is a rule the model reads", () => {
    expect(CONDUCT.find((r) => r.id === "math")?.text).toContain("calculate");
  });
});

describe("a unit's spec, read by code", () => {
  const u = (model: string, label: string, name = model) => ({
    sku: { name, variantLabel: label, model: { name: model } },
  });

  it("reads RAM, storage and the chip off the label and the name", () => {
    expect(unitSpecOf(u('MacBook Air 13" M1', "8/256"))).toEqual({
      ramGb: 8,
      ssdGb: 256,
      appleSilicon: true,
    });
    expect(unitSpecOf(u('MacBook Pro 14" M1 Pro', "16/1TB"))).toEqual({
      ramGb: 16,
      ssdGb: 1024,
      appleSilicon: true,
    });
    expect(unitSpecOf(u('MacBook Pro 13" 2020', "i7 · 16GB · 512GB"))).toEqual({
      ramGb: 16,
      ssdGb: 512,
      appleSilicon: false,
    });
    // A Core m3 is Intel, whatever its name says.
    expect(
      unitSpecOf(u('MacBook 12" 2017', "m3 · 8GB · 256GB · RETINA")),
    ).toEqual({ ramGb: 8, ssdGb: 256, appleSilicon: false });
  });

  it("filters 'RAM 16, SSD 256 or more, minimal M1' — the owner's customer", () => {
    const want = { minRamGb: 16, minSsdGb: 256, appleSilicon: true };
    expect(fitsSpec(u('MacBook Air 13" M2', "16/512"), want)).toBe(true);
    expect(fitsSpec(u('MacBook Air 13" M1', "8/256"), want)).toBe(false);
    expect(fitsSpec(u('MacBook Pro 13" 2020', "i7 · 16GB · 512GB"), want)).toBe(
      false,
    );
    // What cannot be read never passes a filter.
    expect(fitsSpec(u("Magic Mouse", ""), { minRamGb: 8 })).toBe(false);
  });
});

describe("the shop's hours", () => {
  const NIGHT = new Date("2026-12-01T13:17:00Z"); // 20:17 WIB

  it("are never said in an ordinary reply", () => {
    expect(
      finishReply(
        "Halo kak, tokonya lagi tutup ya\nLagi cari MacBook apa kak?",
        { first: false, now: NIGHT, customerText: "halo" },
      ),
    ).toBe("Lagi cari MacBook apa kak?");
    expect(
      isHoursLine(
        "Hi! Just to let you know, the shop is closed right now (it's 20:17 WIB)",
      ),
    ).toBe(true);
    expect(isHoursLine("We open again at 10.00 tomorrow")).toBe(true);
    expect(isHoursLine("Air M1 ready kak")).toBe(false);
  });

  it("are said when a colleague must answer, or when they ask", () => {
    const line = "Untuk garansinya nanti tim kami konfirmasi ya kak";
    const closed =
      "Tokonya lagi tutup kak, jadi infonya dikabarin pas buka jam 10.00 ya";
    expect(
      finishReply(`${line}\n${closed}`, {
        first: false,
        now: NIGHT,
        handover: true,
      }),
    ).toContain("tutup");
    expect(
      finishReply("Kami buka jam 10.00 sampai 20.00 kak", {
        first: false,
        now: NIGHT,
        customerText: "buka jam berapa kak?",
      }),
    ).toContain("buka jam 10.00");
  });

  it("are kept from the model while the shop is closed", () => {
    const p = buildAgentPrompt({
      persona: "",
      knowledge: "",
      storeFacts: "",
      now: NIGHT,
      openNow: false,
      corrections: [],
    });
    expect(p.volatile).toContain("Do NOT tell the customer the shop is closed");
  });
});
