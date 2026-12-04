/**
 * One database, two stores — is one store's row ever shown in, or written
 * from, the other? (docs/superpowers/specs/2026-12-04-one-database-stores-design.md,
 * "Anti-goals": a store's rows visible or writable from the other.)
 *
 * The demo shop (`apps/web/src/mock/seed.ts`, as store.test.ts loads it) is
 * committed into ONE store — Pagedangan's copy with every document number
 * marked `-PGD-` — and every store-owned collection is then read and written
 * from the OTHER store: nothing of it may come back, and every write naming
 * one of its rows is refused "tidak ditemukan".
 *
 *   TEST_DATABASE_URL=postgresql://nusantara@localhost:5432/nusantara_store_test \
 *     pnpm --filter @nusantara/db exec vitest run test/storeIsolation.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  COLLECTION_NAMES,
  comparable,
  diffStore,
  encodeChangeset,
  keyOf,
  type CollectionName,
  type Row,
  type StoreShape,
} from "@nusantara/store";
import {
  COLLECTION_SCOPE,
  PrismaClient,
  commitStore,
  snapshotStore,
  storeChangesSince,
  truncateAll,
  type StoreKey,
} from "../src/index.js";

const URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_store_test";

const ACTOR = "staff_isolation";
const NOW = new Date("2026-09-13T03:00:00.000Z");

let db: PrismaClient;

/** The demo shop, loaded from the web app without teaching tsc to follow it. */
async function demoShop(): Promise<Record<string, unknown>> {
  const path = new globalThis.URL(
    "../../../apps/web/src/mock/seed.ts",
    import.meta.url,
  ).href;
  const mod = (await import(/* @vite-ignore */ path)) as {
    buildSeed: () => Record<string, unknown>;
  };
  return mod.buildSeed();
}

/** Every document number `XX-YYYY/MM-…` as Pagedangan writes it: `XX-PGD-YYYY/MM-…`. */
function asPagedangan<T>(value: T): T {
  const mark = (v: unknown): unknown =>
    typeof v === "string"
      ? v.replace(/\b([A-Z]{2,4})-(\d{4}\/\d{2}-)/g, "$1-PGD-$2")
      : Array.isArray(v)
        ? v.map(mark)
        : v !== null && typeof v === "object"
          ? Object.fromEntries(
              Object.entries(v as Record<string, unknown>).map(([k, x]) => [
                k,
                mark(x),
              ]),
            )
          : v;
  return mark(value) as T;
}

/** What an empty database projects — the base the demo shop is diffed from. */
function empty(shop: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(shop)) {
    out[k] = Array.isArray(v) ? [] : v;
  }
  out["chats"] = shop["chats"];
  out["corrections"] = shop["corrections"];
  out["personas"] = shop["personas"];
  out["settings"] = { batteryGoodMin: 80, batteryFairMin: 76 };
  out["appleDbHidden"] = [];
  out["myWarehouseId"] = "";
  return out;
}

/** A superadmin: a role in both stores. */
async function actor(): Promise<void> {
  await db.staff.create({
    data: {
      id: ACTOR,
      username: "isolation",
      name: "Isolation Test",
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

/** The demo shop, imported into one store. Pagedangan has no chatbot. */
async function loadDemo(store: StoreKey): Promise<void> {
  const demo = await demoShop();
  const shop = store === "main" ? demo : asPagedangan(demo);
  if (store !== "main") shop["knowledge"] = [];
  const changes = encodeChangeset(
    diffStore(empty(shop) as StoreShape, shop as StoreShape),
  );
  await commitStore(db, {
    staffId: ACTOR,
    store,
    changes,
    mode: "import",
    now: NOW,
  });
}

async function snap(store: StoreKey): Promise<Record<string, unknown>> {
  return (await snapshotStore(db, { staffId: ACTOR, store })).db;
}

async function commit(store: StoreKey, changes: unknown) {
  return commitStore(db, { staffId: ACTOR, store, changes, now: NOW });
}

/**
 * One row for a collection the demo shop has none of, committed in `store`
 * — never a skip. Every collection under test today is in the demo shop;
 * one that is not gets its fixture here.
 */
async function ensureRow(store: StoreKey, name: CollectionName): Promise<void> {
  throw new Error(
    `storeIsolation: the demo shop has no ${name} rows in ${store} and ensureRow has no fixture for it`,
  );
}

const T3 = [
  "warehouses",
  "racks",
  "salesmen",
  "models",
  "skus",
  "customers",
  "discounts",
  "expenses",
  "incomes",
] as const;

/**
 * The writes tried from the other store: an update and a removal of its row;
 * for an append-only collection (events, stockIns, paymentLog, settlementLog
 * — refused before the gate otherwise) an insert of a copy under a fresh key,
 * which still names the other store's unit / payment / settlement.
 */
const APPEND_ONLY_NAMES: readonly CollectionName[] = [
  "events",
  "stockIns",
  "paymentLog",
  "settlementLog",
]; // commit.ts's APPEND_ONLY
const attempts = (name: CollectionName, row: Row) =>
  APPEND_ONLY_NAMES.includes(name)
    ? [
        {
          key: `x_${keyOf(name, row)}`,
          next: { ...row, id: `x_${keyOf(name, row)}` },
        },
      ]
    : [
        { key: keyOf(name, row), base: row, next: row },
        { key: keyOf(name, row), base: row },
      ];

beforeAll(async () => {
  db = new PrismaClient({ datasourceUrl: URL });
  await db.$connect();
}, 60_000);

afterAll(async () => {
  await db.$disconnect();
});

describe.each([
  ["main", "store2"],
  ["store2", "main"],
] as const)("from %s to %s", (source, other) => {
  beforeAll(async () => {
    await truncateAll(db);
    await actor();
    await loadDemo(source);
    const shown = await snap(source);
    for (const name of T3) {
      if ((shown[name] as Row[]).length === 0) await ensureRow(source, name);
    }
  }, 180_000);

  it.each(T3)(
    "%s: the other store's row is neither returned nor writable",
    async (name) => {
      const own = (await snapshotStore(db, { staffId: ACTOR, store: source }))
        .db[name] as Row[];
      const seen = (await snapshotStore(db, { staffId: ACTOR, store: other }))
        .db[name] as Row[];
      expect(own.length).toBeGreaterThan(0);
      if (name === "salesmen") {
        // Pre-flight ruling C1: no Salesperson row of the other store. Once
        // salespeople are accounts (Task 8) the list leads with the store's
        // accounts — shared people, not store-owned rows — and only the old,
        // inactive Salesperson rows are a store's own.
        const theirs = await db.salesperson.findMany({
          where: { storeId: source },
          select: { id: true },
        });
        expect(theirs.length).toBeGreaterThan(0);
        const ids = new Set(theirs.map((r) => r.id));
        expect(seen.filter((r) => ids.has(keyOf(name, r)))).toEqual([]);
      } else {
        expect(seen).toEqual([]);
      }
      for (const change of attempts(name, own[0]!)) {
        await expect(
          commitStore(db, {
            staffId: ACTOR,
            store: other,
            changes: { collections: { [name]: { rows: [change] } } },
          }),
        ).rejects.toThrow(/tidak ditemukan/);
      }
      expect(
        comparable(
          (await snapshotStore(db, { staffId: ACTOR, store: source })).db[name],
        ),
      ).toBe(comparable(own));
    },
    60_000,
  );
});

describe("master data, settings and the change feed across the two stores", () => {
  beforeEach(async () => {
    await truncateAll(db);
    await actor();
    await loadDemo("main");
  }, 180_000);

  it("sends master lists to both stores", async () => {
    const main = await snap("main");
    const pgd = await snap("store2");
    const masters = COLLECTION_NAMES.filter(
      (n) => COLLECTION_SCOPE[n].kind === "master",
    );
    expect(masters.length).toBe(9);
    for (const name of masters) {
      expect((main[name] as Row[]).length, name).toBeGreaterThan(0);
      expect(comparable(pgd[name]), name).toBe(comparable(main[name]));
    }
  }, 60_000);

  it("shows a master change to the other store's open tab", async () => {
    const { cursor } = await snapshotStore(db, {
      staffId: ACTOR,
      store: "store2",
    });
    const category = ((await snap("main"))["categories"] as Row[])[0]!;
    const renamed = { ...category, name: `${String(category["name"])} Baru` };
    await commit("main", {
      collections: {
        categories: {
          rows: [{ key: category["id"], base: category, next: renamed }],
        },
      },
    });
    const delta = await storeChangesSince(
      db,
      { staffId: ACTOR, store: "store2" },
      cursor,
    );
    expect(delta).not.toBe("RESET");
    if (delta === "RESET") return;
    expect(comparable(delta.rows.categories)).toBe(comparable([renamed]));
  }, 60_000);

  it("keeps a Pagedangan change out of Gading Serpong's feed", async () => {
    const { cursor } = await snapshotStore(db, {
      staffId: ACTOR,
      store: "main",
    });
    const customer = {
      id: "c_pgd_1",
      name: "Pelanggan Pagedangan",
      phone: "+6281299990001",
      createdAt: NOW.toISOString(),
    };
    await commit("store2", {
      collections: {
        customers: { rows: [{ key: customer.id, next: customer }] },
      },
    });
    const main = await storeChangesSince(
      db,
      { staffId: ACTOR, store: "main" },
      cursor,
    );
    expect(main).not.toBe("RESET");
    if (main === "RESET") return;
    expect(main.rows.customers).toBeUndefined();
    expect(main.removed.customers).toBeUndefined();
    const pgd = await storeChangesSince(
      db,
      { staffId: ACTOR, store: "store2" },
      cursor,
    );
    if (pgd === "RESET") throw new Error("unexpected RESET");
    expect(pgd.rows.customers).toHaveLength(1);
    expect(
      ((await snap("main"))["customers"] as Row[]).map((c) => c["id"]),
    ).not.toContain(customer.id);
  }, 60_000);

  it("refuses a Pagedangan discount on a Gading Serpong product", async () => {
    const model = ((await snap("main"))["models"] as Row[]).find(
      (m) => m["name"] === "MacBook Air M1",
    )!;
    expect(model).toBeDefined();
    const discount = {
      id: "d_pgd_1",
      code: "PGDHEMAT",
      name: "Hemat Pagedangan",
      type: "NOMINAL",
      amountRp: "100000",
      used: 0,
      active: true,
      scope: model["name"],
    };
    await expect(
      commit("store2", {
        collections: {
          discounts: { rows: [{ key: discount.id, next: discount }] },
        },
      }),
    ).rejects.toThrow(/tidak ditemukan/);
    expect(await db.discount.count({ where: { storeId: "store2" } })).toBe(0);
  }, 60_000);

  it("keeps shop identity per store and battery bands shared", async () => {
    const before = await snap("main");
    const mainSettings = before["settings"] as Record<string, unknown>;
    expect(mainSettings["shopName"]).toBe("NUSANTARA");
    const base = (await snap("store2"))["settings"] as Record<string, unknown>;
    expect(base["shopName"]).toBeUndefined();
    await commit("store2", {
      singletons: {
        settings: {
          base,
          next: { ...base, shopName: "MN Pagedangan", batteryGoodMin: 85 },
        },
      },
    });
    const main = (await snap("main"))["settings"] as Record<string, unknown>;
    expect(main["shopName"]).toBe("NUSANTARA");
    expect(main["batteryGoodMin"]).toBe(85);
    const pgd = (await snap("store2"))["settings"] as Record<string, unknown>;
    expect(pgd["shopName"]).toBe("MN Pagedangan");
    expect(pgd["batteryGoodMin"]).toBe(85);
    expect(
      await db.appSetting.findUnique({ where: { key: "store2:shop.name" } }),
    ).toMatchObject({ value: "MN Pagedangan" });
    expect(
      await db.appSetting.findUnique({ where: { key: "shop.name" } }),
    ).toMatchObject({ value: "NUSANTARA" });
  }, 60_000);

  it("keeps each person's default warehouse per store", async () => {
    const mainBefore = (await snap("main"))["myWarehouseId"];
    expect(mainBefore).toBe("wh-1");
    const warehouse = {
      id: "wh_pgd_1",
      code: "PGD-01",
      name: "Toko Pagedangan",
      active: true,
      kind: "TOKO",
    };
    await commit("store2", {
      collections: {
        warehouses: { rows: [{ key: warehouse.id, next: warehouse }] },
      },
    });
    // Its first shop until a person picks one.
    expect((await snap("store2"))["myWarehouseId"]).toBe(warehouse.id);
    const second = {
      ...warehouse,
      id: "wh_pgd_2",
      code: "PGD-02",
      name: "Gudang Pagedangan",
      kind: "GUDANG",
    };
    await commit("store2", {
      collections: {
        warehouses: { rows: [{ key: second.id, next: second }] },
      },
      singletons: {
        myWarehouseId: { base: warehouse.id, next: second.id },
      },
    });
    expect((await snap("store2"))["myWarehouseId"]).toBe(second.id);
    expect((await snap("main"))["myWarehouseId"]).toBe(mainBefore);
    await expect(
      commit("store2", {
        singletons: { myWarehouseId: { base: second.id, next: "wh-1" } },
      }),
    ).rejects.toThrow(/tidak ditemukan/);
    expect((await snap("store2"))["myWarehouseId"]).toBe(second.id);
  }, 60_000);

  it("refuses a Pagedangan rack on Gading Serpong's warehouse wh-01, a five-character id", async () => {
    // Production's warehouses are wh-01..wh-04: an id inside a row is gated
    // however short it is (fix round 1, task-3-review.md).
    const warehouse = {
      id: "wh-01",
      code: "GS-01",
      name: "Toko Gading Serpong",
      active: true,
      kind: "TOKO",
    };
    await commit("main", {
      collections: {
        warehouses: { rows: [{ key: warehouse.id, next: warehouse }] },
      },
    });
    const rack = {
      id: "rack_pgd_1",
      warehouseId: warehouse.id,
      name: "Rak PGD",
      active: true,
    };
    await expect(
      commit("store2", {
        collections: { racks: { rows: [{ key: rack.id, next: rack }] } },
      }),
    ).rejects.toThrow("Location wh-01 tidak ditemukan.");
    expect(await db.rack.findUnique({ where: { id: rack.id } })).toBeNull();
  }, 60_000);

  it("sends Pagedangan no chatbot rows and refuses its knowledge writes", async () => {
    await db.persona.create({
      data: {
        id: "persona_gs",
        name: "Admin GS",
        prompt: "Halo",
        active: true,
        builtIn: true,
        createdAt: NOW,
        updatedAt: NOW,
      },
    });
    const main = await snap("main");
    expect((main["knowledge"] as Row[]).length).toBeGreaterThan(0);
    expect((main["personas"] as Row[]).length).toBeGreaterThan(0);
    expect(main["activePersonaId"]).toBe("persona_gs");

    const pgd = await snap("store2");
    for (const name of [
      "knowledge",
      "chats",
      "corrections",
      "personas",
      "reservationRequests",
    ] as const) {
      expect(COLLECTION_SCOPE[name].kind, name).toBe("chatbot");
      expect(pgd[name], name).toEqual([]);
    }
    expect(pgd["activePersonaId"]).toBe("");

    const entry = {
      id: "kn_pgd_1",
      question: "Buka jam berapa?",
      answer: "Jam 10.",
      active: true,
      updatedAt: NOW.toISOString(),
    };
    await expect(
      commit("store2", {
        collections: { knowledge: { rows: [{ key: entry.id, next: entry }] } },
      }),
    ).rejects.toThrow(/tidak ditemukan|toko ini/);
    expect(
      await db.agentKnowledge.findUnique({ where: { id: entry.id } }),
    ).toBeNull();
  }, 60_000);
});
