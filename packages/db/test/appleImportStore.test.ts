/**
 * The AppleDB import (v2026.12.05, `apps/web/src/lib/appleImport.ts`) on one
 * database: the catalogue is per store (spec 2026-12-04, "Catalogue … per
 * store"), so an import made in Pagedangan lands in Pagedangan's catalogue,
 * and its "already in the catalogue / link" matching sees only the store's
 * own models — never Gading Serpong's.
 *
 * The browser's path is replayed: the store's snapshot, `applyAppleImport` on
 * a copy, the diff as `mutate` sends it, and the commit in the session's store.
 *
 *   TEST_DATABASE_URL=postgresql://nusantara@localhost:5432/nus_od_test \
 *     pnpm --filter @nusantara/db exec vitest run test/appleImportStore.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  decodeStore,
  diffStore,
  encodeChangeset,
  type StoreShape,
} from "@nusantara/store";
import {
  PrismaClient,
  commitStore,
  snapshotStore,
  truncateAll,
  type StoreKey,
} from "../src/index.js";

const URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_store_test";

const ACTOR = "staff_apple_import";
const NOW = new Date("2026-12-07T03:00:00.000Z");

let db: PrismaClient;

interface Model {
  id: string;
  name: string;
  identifier?: string;
  identifiers?: string[];
  axes: { name: string; values: string[] }[];
}
interface Shop {
  models: Model[];
  skus: { id: string; modelId: string; code: string }[];
}
interface Counts {
  added: number;
  linked: number;
  skus: number;
  skipped: number;
  missing: number;
}
type ApplyImport = (
  d: Shop,
  picked: readonly Record<string, unknown>[],
  nextId: (prefix: string) => string,
) => Counts;

/** The web app's import, loaded without teaching tsc to follow it. */
async function importer(): Promise<ApplyImport> {
  const path = new globalThis.URL(
    "../../../apps/web/src/lib/appleImport.ts",
    import.meta.url,
  ).href;
  const mod = (await import(/* @vite-ignore */ path)) as {
    applyAppleImport: ApplyImport;
  };
  return mod.applyAppleImport;
}

/** An AppleDB row for the iPad mini 6, as `fetchAppleModels` lists it. */
const IPAD_MINI_6 = {
  key: "iPad14,1",
  name: "iPad mini (6th generation)",
  category: "iPad",
  kind: "ipad",
  releaseYear: 2021,
  sizeInch: 8.3,
  identifier: "iPad14,1",
  identifiers: ["iPad14,1", "iPad14,2"],
  axes: [
    { name: "Storage", values: ["64GB", "256GB"] },
    { name: "Connectivity", values: ["Wi-Fi", "Wi-Fi + Cellular"] },
  ],
  specSource: "apple",
  importable: true,
  checkChip: false,
};

/** A superadmin: a role in both stores. */
async function actor(): Promise<void> {
  await db.staff.create({
    data: {
      id: ACTOR,
      username: "appleimport",
      name: "Apple Import Test",
      role: "OWNER",
      canApprove: true,
      active: true,
      passwordHash: "x",
      createdAt: NOW,
    },
  });
  for (const store of ["main", "store2"] as const) {
    await db.staffStore.create({
      data: {
        staffId: ACTOR,
        store,
        role: "SUPERADMIN",
        canApprove: true,
        canViewFinance: true,
      },
    });
  }
}

/** The store's snapshot in the browser's terms. */
async function shopOf(store: StoreKey): Promise<Record<string, unknown>> {
  return decodeStore(
    (await snapshotStore(db, { staffId: ACTOR, store })).db,
  ) as unknown as Record<string, unknown>;
}

let seq = 0;
const nextId = (prefix: string) => `${prefix}_ai${(seq += 1)}`;

/** What ProductsPage's runImport does, in `store`'s session. */
async function runImport(
  store: StoreKey,
  picked: readonly Record<string, unknown>[],
): Promise<Counts> {
  const apply = await importer();
  const before = await shopOf(store);
  const after = structuredClone(before);
  const counts = apply(after as unknown as Shop, picked, nextId);
  await commitStore(db, {
    staffId: ACTOR,
    store,
    changes: encodeChangeset(
      diffStore(before as StoreShape, after as StoreShape),
    ),
    now: NOW,
  });
  return counts;
}

/** A product typed in by hand in `store`: the iPad mini 6, no identifier. */
async function handTyped(store: StoreKey, id: string): Promise<void> {
  const before = await shopOf(store);
  const after = structuredClone(before);
  (after["models"] as unknown[]).push({
    id,
    name: "iPad mini 6",
    category: "iPad",
    releaseYear: 2021,
    axes: [
      { name: "Storage", values: ["64GB"] },
      { name: "Connectivity", values: ["Wi-Fi"] },
    ],
  });
  (after["skus"] as unknown[]).push({
    id: `${id}_sku`,
    modelId: id,
    code: `${id.toUpperCase()}-64-WIFI`,
    name: "iPad mini 6",
    variantLabel: "64GB / Wi-Fi",
    price: 5_000_000,
  });
  await commitStore(db, {
    staffId: ACTOR,
    store,
    changes: encodeChangeset(
      diffStore(before as StoreShape, after as StoreShape),
    ),
    now: NOW,
  });
}

beforeAll(async () => {
  db = new PrismaClient({ datasourceUrl: URL });
  await db.$connect();
}, 60_000);

afterAll(async () => {
  await db.$disconnect();
});

describe("the AppleDB import, per store", () => {
  beforeEach(async () => {
    await truncateAll(db);
    await actor();
  }, 60_000);

  it("an import made in Pagedangan lands in Pagedangan's catalogue, not Gading Serpong's", async () => {
    const counts = await runImport("store2", [IPAD_MINI_6]);
    expect(counts).toMatchObject({ added: 1, linked: 0, skus: 4 });

    const models = await db.catalogModel.findMany({
      select: { storeId: true, name: true },
    });
    expect(models).toEqual([
      { storeId: "store2", name: "iPad mini (6th generation)" },
    ]);
    const skus = await db.sku.findMany({ select: { storeId: true } });
    expect(skus).toHaveLength(4);
    expect(new Set(skus.map((s) => s.storeId))).toEqual(new Set(["store2"]));
    const ids = await db.modelIdentifier.findMany({
      select: { storeId: true, identifier: true },
      orderBy: { identifier: "asc" },
    });
    expect(ids).toEqual([
      { storeId: "store2", identifier: "iPad14,1" },
      { storeId: "store2", identifier: "iPad14,2" },
    ]);

    expect((await shopOf("main"))["models"]).toEqual([]);
    expect((await shopOf("store2"))["models"]).toHaveLength(1);
  });

  it("Gading Serpong's copy of the model is not 'already in the catalogue' for Pagedangan", async () => {
    expect(await runImport("main", [IPAD_MINI_6])).toMatchObject({
      added: 1,
    });
    // The same import again in Gading Serpong: already there.
    expect(await runImport("main", [IPAD_MINI_6])).toMatchObject({
      added: 0,
      skipped: 1,
    });

    // In Pagedangan it is new: GS's model is neither skipped nor linked.
    const pgd = await runImport("store2", [IPAD_MINI_6]);
    expect(pgd).toMatchObject({ added: 1, linked: 0, skipped: 0, skus: 4 });

    const rows = await db.catalogModel.findMany({
      select: { storeId: true },
    });
    expect(rows.map((r) => r.storeId).sort()).toEqual(["main", "store2"]);
    // GS's product is untouched: four variants, its identifiers as imported.
    const gs = (await shopOf("main")) as unknown as Shop;
    expect(gs.models).toHaveLength(1);
    expect(gs.skus).toHaveLength(4);
  });

  it("links onto Pagedangan's own hand-typed product only, never onto Gading Serpong's", async () => {
    await handTyped("main", "m_gs_mini");
    await handTyped("store2", "m_pgd_mini");

    const counts = await runImport("store2", [IPAD_MINI_6]);
    expect(counts).toMatchObject({ added: 0, linked: 1, skus: 3 });

    const pgd = (await shopOf("store2")) as unknown as Shop;
    expect(pgd.models.map((m) => m.id)).toEqual(["m_pgd_mini"]);
    expect(pgd.models[0]!.identifiers).toEqual(["iPad14,1", "iPad14,2"]);
    expect(pgd.skus.filter((s) => s.modelId === "m_pgd_mini")).toHaveLength(4);

    // Gading Serpong's hand-typed product gained nothing.
    const gs = (await shopOf("main")) as unknown as Shop;
    expect(gs.models.map((m) => m.id)).toEqual(["m_gs_mini"]);
    expect(gs.models[0]!.identifiers ?? []).toEqual([]);
    expect(gs.skus).toHaveLength(1);
    expect(await db.modelIdentifier.count({ where: { storeId: "main" } })).toBe(
      0,
    );
  });
});
