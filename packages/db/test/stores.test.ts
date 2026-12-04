/**
 * Two stores in one POS (2026-12-04, docs/superpowers/specs/2026-12-04-store-switcher-design.md):
 * Gading Serpong on DATABASE_URL, Pagedangan on STORE2_DATABASE_URL.
 */
import { describe, expect, it } from "vitest";
import {
  CHATBOT_STORE,
  DatabaseEnvironmentError,
  STORES,
  configuredStores,
  isStoreKey,
  resolveStoreDatabaseUrl,
  storeOf,
} from "../src/index.js";

const dsn = (database: string) =>
  `postgresql://nusantara_app:pw@127.0.0.1:5432/${database}`;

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
    expect(["main", "store2", "store3", ""].map(isStoreKey)).toEqual([true, true, false, false]);
  });

  it("is one store unless STORE2_DATABASE_URL is set", () => {
    expect(configuredStores({})).toEqual(["main"]);
    expect(configuredStores({ STORE2_DATABASE_URL: " " })).toEqual(["main"]);
    expect(
      configuredStores({ STORE2_DATABASE_URL: dsn("nusantara_pos_store2") }),
    ).toEqual(["main", "store2"]);
  });
});

describe("resolveStoreDatabaseUrl", () => {
  it("reads Pagedangan's database from STORE2_DATABASE_URL", () => {
    const r = resolveStoreDatabaseUrl(
      {
        APP_ENV: "prod",
        DATABASE_URL: dsn("nusantara_pos_prod"),
        STORE2_DATABASE_URL: dsn("nusantara_pos_store2"),
      },
      "store2",
    );
    expect(r.database).toBe("nusantara_pos_store2");
  });

  it("refuses Pagedangan pointed at Gading Serpong's database", () => {
    expect(() =>
      resolveStoreDatabaseUrl(
        { APP_ENV: "prod", STORE2_DATABASE_URL: dsn("nusantara_pos_prod") },
        "store2",
      ),
    ).toThrow(DatabaseEnvironmentError);
  });

  it("refuses the retired database for Pagedangan too", () => {
    expect(() =>
      resolveStoreDatabaseUrl(
        { APP_ENV: "prod", STORE2_DATABASE_URL: dsn("nusantara_pos_app") },
        "store2",
      ),
    ).toThrow(/previous build/);
  });

  it("refuses Pagedangan when it is not configured", () => {
    expect(() =>
      resolveStoreDatabaseUrl({ APP_ENV: "prod" }, "store2"),
    ).toThrow(DatabaseEnvironmentError);
  });

  it("resolves Gading Serpong exactly as DATABASE_URL always has", () => {
    expect(
      resolveStoreDatabaseUrl(
        { APP_ENV: "prod", DATABASE_URL: dsn("nusantara_pos_prod") },
        "main",
      ).database,
    ).toBe("nusantara_pos_prod");
  });
});
