import { describe, expect, it } from "vitest";
import { WHATSAPP_TEXT_LIMIT, splitForWhatsApp } from "../src/index.js";

describe("splitForWhatsApp", () => {
  it("leaves a short reply whole", () => {
    expect(splitForWhatsApp("Halo kak 😊")).toEqual(["Halo kak 😊"]);
  });

  it("splits the 4,251-character price list at paragraph breaks, every part under the limit", () => {
    const block = (i: number) =>
      `MacBook Air 13" M${i}\n• 8GB · 256GB mulus: Rp 12.000.000 (tinggal 1 unit)\n• 16GB · 512GB lecet tipis: Rp 15.500.000 (tinggal 1 unit)`;
    const body = Array.from({ length: 40 }, (_, i) => block(i)).join("\n\n");
    expect(body.length).toBeGreaterThan(4096);
    const parts = splitForWhatsApp(body);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) {
      expect([...p].length).toBeLessThanOrEqual(WHATSAPP_TEXT_LIMIT);
      // Never cuts a unit's block in half.
      expect(p.startsWith("MacBook Air")).toBe(true);
    }
    expect(parts.join("\n\n")).toBe(body);
  });

  it("cuts a single giant line at a space, and a spaceless one anywhere", () => {
    const words = Array.from({ length: 1500 }, () => "kakak").join(" ");
    for (const p of splitForWhatsApp(words)) {
      expect(p.length).toBeLessThanOrEqual(WHATSAPP_TEXT_LIMIT);
      expect(p.endsWith("kakak")).toBe(true);
    }
    const blob = "x".repeat(9000);
    const parts = splitForWhatsApp(blob);
    expect(parts.join("")).toBe(blob);
    expect(parts.every((p) => p.length <= WHATSAPP_TEXT_LIMIT)).toBe(true);
  });
});
