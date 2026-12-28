/**
 * "MacBook Intel series yang ready apa aja ya?" and a bare "harga?" are
 * answered by code from the shelf (2026-12-28 check of 100 real chats).
 */
import { describe, expect, it } from "vitest";
import {
  asksBarePrice,
  asksIntelRange,
  chatPrice,
  intelOverview,
  isAppleSilicon,
  priceOverview,
  type OverviewLine,
} from "../src/shelfOverview.js";

const L = (
  product: string,
  variant: string,
  min: number,
  max = min,
): OverviewLine => ({
  product,
  variant,
  min: BigInt(min),
  max: BigInt(max),
});

const SHELF: OverviewLine[] = [
  L('MacBook Air 13" 2013', "i5 · 4GB · 128GB", 2_500_000),
  L('MacBook Air 13" 2015', "i5 · 8GB · 128GB", 2_800_000, 3_500_000),
  L('MacBook Air 13" 2020', "i5 · 8GB · 256GB", 5_500_000, 8_800_000),
  L('MacBook Pro 13" 2016', "i5 · 8GB · 256GB", 3_300_000, 5_800_000),
  L('MacBook Pro 13" 2020', "i5 · 8GB · 256GB", 7_800_000),
  L('MacBook Pro 15" 2015', "i7 · 16GB · 256GB", 4_000_000),
  L('MacBook Pro 16" 2019', "i7 · 16GB · 512GB", 8_800_000, 9_300_000),
  L('MacBook Air 13" M1', "8GB · 256GB", 8_300_000, 9_300_000),
  L('MacBook Pro 13" M1', "8GB · 256GB", 10_500_000),
  L('MacBook Pro 16" M5 Pro', "24GB · 1TB", 45_000_000),
  L('iMac 24" 2021', "M1 · 8GB · 256GB", 6_000_000),
];

describe("which messages are answered this way", () => {
  it("takes the ad button and the same asked by hand", () => {
    expect(asksIntelRange("MacBook Intel series yang ready apa aja ya?")).toBe(
      true,
    );
    expect(asksIntelRange("intel ada apa aja kak")).toBe(true);
    expect(asksIntelRange("stok intel yg ready")).toBe(true);
  });
  it("leaves one Intel unit to the ordinary turn", () => {
    expect(asksIntelRange("intel 2019 i7 ada?")).toBe(false);
    expect(asksIntelRange("pro intel 15 inch ready?")).toBe(false);
    expect(asksIntelRange("prosesornya intel?")).toBe(false);
    expect(asksIntelRange("harga air m1")).toBe(false);
  });
  it("takes a price question that names nothing", () => {
    for (const t of [
      "Harga",
      "Bro hargax",
      "Selamat malam ade cantik laptop harga brp kah",
      "Brp. Harga nya.\nDimn tempat nya",
      "Halo! Bisakah saya mendapatkan info selengkapnya tentang ini?\nCek hrg kk",
      "macbook berapaan ya",
    ])
      expect(asksBarePrice(t, { unitInFocus: false }), t).toBe(true);
  });
  it("leaves a named unit, other money and a unit just shown alone", () => {
    for (const t of [
      "Harga MacBook Air M1 berapa?",
      "harga yang ini kak",
      "ongkir ke bekasi berapa",
      "harga tukar tambah berapa",
      "jam berapa buka",
      "berapa lama garansinya",
      "Halo! Bisakah saya mendapatkan info selengkapnya tentang ini?",
      "",
    ])
      expect(asksBarePrice(t, { unitInFocus: false }), t).toBe(false);
    expect(asksBarePrice("harganya?", { unitInFocus: true })).toBe(false);
    expect(
      asksBarePrice(
        "harga " + Array.from({ length: 20 }, () => "kata").join(" "),
        { unitInFocus: false },
      ),
    ).toBe(false);
  });
});

describe("what is said", () => {
  it("lists the Intel families cheapest first, with their years and floor", () => {
    const t = intelOverview(SHELF, "id")!;
    expect(t).toContain('• Air 13" 2013–2020 mulai 2,5jt');
    expect(t).toContain('• Pro 13" 2016–2020 mulai 3,3jt');
    expect(t).toContain('• Pro 15" 2015 mulai 4jt');
    expect(t).toContain('• Pro 16" 2019 mulai 8,8jt');
    expect(t).not.toMatch(/M1|iMac/);
    expect(t.indexOf("Air 13")).toBeLessThan(t.indexOf("Pro 13"));
    expect(t).toMatch(/Rencananya buat apa kak\?/);
    expect(intelOverview(SHELF, "en")).toContain("The Intel MacBooks we have");
  });
  it("says there is more past five families, and nothing without Intel", () => {
    const many = [11, 12, 13, 14, 15, 16].map((s, i) =>
      L(`MacBook Pro ${s}" 2017`, "i5", 3_000_000 + i * 100_000),
    );
    expect(intelOverview(many, "id")).toContain("dan masih ada lagi");
    expect(intelOverview(many, "en")).toContain("and more");
    expect(intelOverview(SHELF.filter(isAppleSilicon), "id")).toBeNull();
    expect(
      intelOverview([L('MacBook Air 13"', "i5", 2_000_000)], "id"),
    ).toContain('• Air 13" mulai 2jt');
  });
  it("gives the real floor per line, Intel and M1 apart, and the top", () => {
    const t = priceOverview(SHELF, "id")!;
    expect(t).toContain(
      "• MacBook Air: Intel mulai 2,5jt, M1 ke atas mulai 8,3jt",
    );
    expect(t).toContain(
      "• MacBook Pro: Intel mulai 3,3jt, M1 ke atas mulai 10,5jt",
    );
    expect(t).toContain("sampai 45jt untuk yang terbaru");
    expect(priceOverview(SHELF, "en")).toContain("Apple M from 8,3jt");
  });
  it("says only what the shelf has", () => {
    expect(
      priceOverview([L('MacBook Air 13" M1', "8/256", 8_300_000)], "id"),
    ).toContain("• MacBook Air: M1 ke atas mulai 8,3jt");
    expect(
      priceOverview([L('iMac 24" 2021', "M1", 6_000_000)], "id"),
    ).toBeNull();
    expect(
      priceOverview([L('MacBook 12" 2017', "m3", 3_000_000)], "id"),
    ).toBeNull();
    expect(
      priceOverview([L('MacBook Air 13" M1', "8/256", 0)], "id"),
    ).toBeNull();
  });
  it("writes a price the way people text it, and only when exact", () => {
    expect(chatPrice(2_500_000n)).toBe("2,5jt");
    expect(chatPrice(850_000n)).toBe("850rb");
    expect(chatPrice(2_925_500n)).toBe("Rp2.925.500");
    expect(
      isAppleSilicon({ product: 'iMac 24" 2021', variant: "M1 · 8GB" }),
    ).toBe(true);
  });
});
