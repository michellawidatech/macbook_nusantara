/**
 * `CHATBOT=off` (2026-12-04): the second shop on the Mac mini runs the same
 * release without a chatbot, and the web app learns that from the staff answer.
 * A unit test of the config — no database — so it runs everywhere.
 */
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

describe("the chatbot switch", () => {
  it("is on unless an install says off", () => {
    expect(loadConfig({}).chatbot).toBe(true);
    expect(loadConfig({ CHATBOT: "" }).chatbot).toBe(true);
    expect(loadConfig({ CHATBOT: "on" }).chatbot).toBe(true);
  });

  it("is off for `off`, whatever the case or spacing", () => {
    expect(loadConfig({ CHATBOT: "off" }).chatbot).toBe(false);
    expect(loadConfig({ CHATBOT: " OFF " }).chatbot).toBe(false);
  });
});
