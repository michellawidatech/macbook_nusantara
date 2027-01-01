/**
 * Two stores in one POS and ONE database (docs/stores.md,
 * docs/superpowers/specs/2026-12-04-one-database-stores-design.md): every
 * store-owned row says whose it is, and nothing names a second database.
 */
import { describe, expect, it } from "vitest";
import { CHATBOT_STORE, STORES, isStoreKey, storeOf } from "../src/index.js";
import * as db from "../src/index.js";

describe("the stores", () => {
  it("are Gading Serpong and Pagedangan, and only the first has a chatbot", () => {
    expect(STORES.map((s) => [s.key, s.name, s.chatbot])).toEqual([
      ["main", "Gading Serpong", true],
      ["store2", "Pagedangan", false],
    ]);
    expect(storeOf("store2")?.name).toBe("Pagedangan");
    expect(storeOf("nope")).toBeUndefined();
    // Only Pagedangan's document numbers carry a mark (one database, 2026-12-04).
    expect(STORES.map((s) => [s.key, s.short, s.docMark])).toEqual([
      ["main", "GS", null],
      ["store2", "PGD", "PGD"],
    ]);
    expect(CHATBOT_STORE).toBe("main");
    expect(["main", "store2", "store3", ""].map(isStoreKey)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it("names no database of its own — both stores are rows of the one", () => {
    for (const s of STORES) expect(s).not.toHaveProperty("urlEnv");
    expect(db).not.toHaveProperty("configuredStores");
    expect(db).not.toHaveProperty("resolveStoreDatabaseUrl");
    expect(db).not.toHaveProperty("STORE2_DATABASE");
  });
});
