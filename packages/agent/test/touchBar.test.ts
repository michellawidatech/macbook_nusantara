/** "ada yang touchbar 2020?" (2026-12-28 check, #96) searches the Touch Bar models. */
import { expect, it } from "vitest";
import { skuTermOr, TOUCH_BAR_MODELS } from "../src/tools.js";

it("turns 'touchbar' into the Touch Bar models and nothing else", () => {
  const or = skuTermOr("touchbar");
  expect(or).toHaveLength(TOUCH_BAR_MODELS.length);
  expect(JSON.stringify(or)).toContain('Pro 13\\" M1');
  expect(JSON.stringify(or)).not.toMatch(/Air|Pro 14/);
});
