/** "Dimn tempat nya" (2026-12-28 check, #17) asks where the shop is. */
import { expect, it } from "vitest";
import { asksShopLocation } from "../src/shopLocation.js";

it("reads 'dimn' as 'di mana'", () => {
  expect(asksShopLocation("Brp. Harga nya.\nDimn tempat nya")).toBe(true);
  expect(asksShopLocation("tokonya dimn kak")).toBe(true);
});
