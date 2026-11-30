/**
 * Owner's test chat on the go-live day (2026-11-30): "boleh liat MacBook Pro
 * 16" M1 Pro?" got no photos, and "AKu mau liat khusus M" got a lead-in with
 * its list trimmed away.
 */
import { describe, expect, it } from "vitest";
import { asksForPhotos } from "../src/index.js";
import { promisesMissingList } from "../src/converse.js";

describe("asksForPhotos: seeing a named unit is asking for its photos", () => {
  it.each([
    'boleh liat MacBook Pro 16" M1 Pro?',
    "mau lihat air m2 nya dong",
    "bisa liatin yang i5 2020?",
    "minta fotonya kak",
  ])("yes: %s", (t) => expect(asksForPhotos(t)).toBe(true));

  it.each([
    "AKu mau liat khusus M",
    "mau liat langsung ke toko",
    "boleh lihat pricelist macbook pro?",
    "liat macbook yang ada apa aja",
    "lihat harga air m2",
    "liat dong",
  ])("no: %s", (t) => expect(asksForPhotos(t)).toBe(false));
});

describe("asksForPhotos with a unit just shown", () => {
  it("'liat penampakan nya' and 'liat dong' ask for the shown unit's photos", () => {
    expect(asksForPhotos("Coba om liat penampakan. Nya")).toBe(true);
    expect(asksForPhotos("liat dong kak", { unitInFocus: true })).toBe(true);
    expect(asksForPhotos("boleh liat?", { unitInFocus: true })).toBe(true);
  });
  it("but not with nothing shown, nor a visit", () => {
    expect(asksForPhotos("liat dong kak")).toBe(false);
    expect(asksForPhotos("mau liat langsung", { unitInFocus: true })).toBe(
      false,
    );
  });
});

describe("promisesMissingList", () => {
  it("catches a lead-in whose list was trimmed away", () => {
    expect(
      promisesMissingList(
        "Oke kak, untuk MacBook Pro dengan chip M yang ada di stok hari ini:\n\nKakak tertarik yang mana?",
      ),
    ).toBe(true);
  });
  it("lets a lead-in with its list through, and a reply with no lead-in", () => {
    expect(
      promisesMissingList(
        'Yang ready:\nMacBook Pro 14" M5\n• 16GB · 512GB mulus: Rp 33.000.000',
      ),
    ).toBe(false);
    expect(promisesMissingList("Air M2 ada kak, 11,9jt")).toBe(false);
  });
});
