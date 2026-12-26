import { describe, expect, it } from "vitest";
import { SHOP_ADDRESS, SHOP_MAPS_URL } from "@nusantara/domain";
import { asksShopLocation, withMapsLink } from "../src/shopLocation.js";
import { renderStoreFacts } from "../src/systemFacts.js";

describe("asksShopLocation (owner, 2026-12-27)", () => {
  it.each([
    "Lokasi toko dimana kak?",
    "alamatnya kak?",
    "Alamat tokonya di mana ya",
    "tokonya di mana?",
    "dimana tokonya kak",
    "minta alamat toko dong",
    "boleh share loc kak?",
    "ada gmaps nya?",
    "lokasinya",
    "kalian dmn ya",
    "Where is your store?",
    "what's your address",
    "halo kak, ada air m1? sekalian lokasi tokonya dimana",
  ])("reads %j as asking where the shop is", (text) => {
    expect(asksShopLocation(text)).toBe(true);
  });

  it.each([
    "kirim ke alamat saya di Bekasi ya",
    "alamat saya Jl. Mawar 5, Bekasi",
    "alamat: Jl Melati 3 RT 02",
    "aku share loc ya kak",
    "https://maps.app.goo.gl/AbCdEf123",
    "ongkir ke surabaya brp?",
    "ada air m1 kak?",
    "",
    null,
  ])("does not read %j as asking where the shop is", (text) => {
    expect(asksShopLocation(text)).toBe(false);
  });
});

describe("withMapsLink", () => {
  it("adds the link under a reply that gives the address", () => {
    const reply = `Toko kita di ${SHOP_ADDRESS} kak`;
    expect(withMapsLink(reply, "lokasi dimana kak?")).toBe(
      `${reply}\nGoogle Maps: ${SHOP_MAPS_URL}`,
    );
  });

  it("adds the address and the link when the customer asked and the reply did not say", () => {
    expect(withMapsLink("Siap kak, aku cek dulu ya", "alamatnya kak?")).toBe(
      `Siap kak, aku cek dulu ya\n\nAlamat toko kami: ${SHOP_ADDRESS}\nGoogle Maps: ${SHOP_MAPS_URL}`,
    );
    expect(withMapsLink("Sure", "where is your store?", "en")).toBe(
      `Sure\n\nOur shop: ${SHOP_ADDRESS}\nGoogle Maps: ${SHOP_MAPS_URL}`,
    );
  });

  it("adds the link whenever the reply names the address, asked or not", () => {
    expect(withMapsLink("Kami di Ruko Sorrento Place ya kak", "ok")).toBe(
      `Kami di Ruko Sorrento Place ya kak\nGoogle Maps: ${SHOP_MAPS_URL}`,
    );
  });

  it("leaves a reply that already has the link, or has nothing to do with the address", () => {
    const has = `Di sini kak\nGoogle Maps: ${SHOP_MAPS_URL}`;
    expect(withMapsLink(has, "lokasi dimana?")).toBe(has);
    expect(withMapsLink("Ada kak", "ada air m1?")).toBe("Ada kak");
    expect(withMapsLink("", "lokasi dimana?")).toBe("");
  });
});

describe("renderStoreFacts", () => {
  const base = {
    name: "Macbook Nusantara",
    contact: null,
    paymentMethods: [],
    dp: { amount: 500000, days: 7 },
  };
  it("carries the Maps link, and the owner's address when no store has one", () => {
    const text = renderStoreFacts({ ...base, stores: [] });
    expect(text).toContain(SHOP_MAPS_URL);
    expect(text).toContain(`The shop is at ${SHOP_ADDRESS}.`);
    expect(text).not.toContain("not recorded");
  });
});
