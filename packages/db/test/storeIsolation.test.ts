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
  decodeStore,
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
  countRowsInStore,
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

/** The snapshot in the browser's terms: money as numbers, as a till writes it. */
async function shopOf(store: StoreKey): Promise<Record<string, Row[]>> {
  return decodeStore(
    (await snapshotStore(db, { staffId: ACTOR, store })).db,
  ) as unknown as Record<string, Row[]>;
}

/**
 * One row for every collection the demo shop has none of, committed in
 * `store` — never a skip. A collection missing with no fixture here throws.
 */
async function ensureRows(
  store: StoreKey,
  names: readonly CollectionName[],
): Promise<void> {
  if (names.length === 0) return;
  const shop = await shopOf(store);
  const at = NOW.toISOString();
  const unit = shop["units"]!.find((u) => u["status"] === "TERSEDIA")!;
  const order = shop["orders"]!.find((o) =>
    ((o["payments"] as Row[] | undefined) ?? []).some(
      (p) => !String(p["id"]).endsWith("-legacy"),
    ),
  )!;
  const pay = (order["payments"] as Row[])[0]!;
  const fixtures: Partial<Record<CollectionName, Row>> = {
    unitNotes: {
      id: "note_iso_1",
      serial: unit["serial"],
      body: "Goresan tipis",
      staff: "Isolation Test",
      at,
      photos: [],
    },
    writeDowns: {
      id: "wd_iso_1",
      serial: unit["serial"],
      amount: 100_000,
      reason: "Lecet",
      date: "2026-09-13",
      staff: "Isolation Test",
      createdAt: at,
      updatedAt: at,
    },
    services: {
      id: "svc_iso_1",
      serial: unit["serial"],
      fromLocationId: unit["locationId"],
      openedAt: at,
      fees: [],
      raisedBy: "ADJUSTMENT",
      staff: "Isolation Test",
    },
    customerPurchases: {
      id: "bp_iso_1",
      code: "BP-2026/09-000901",
      at,
      customerId: shop["customers"]![0]!["id"],
      items: [
        {
          id: "bpi_iso_1",
          skuId: unit["skuId"],
          label: "Dibeli dari pelanggan",
          value: 100_000,
          qty: 1,
        },
      ],
      createdAt: at,
    },
    paymentLog: {
      id: "plog_iso_1",
      paymentId: pay["id"],
      at,
      staff: "Isolation Test",
      action: "AMENDED",
      before: { amount: pay["amount"], state: pay["state"] },
      after: { amount: pay["amount"], state: pay["state"] },
    },
    settlements: {
      id: "stl_iso_1",
      paymentId: pay["id"],
      orderId: order["id"],
      channel: order["source"],
      gross: pay["amount"],
      fees: [],
      received: pay["amount"],
      at,
      staff: "Isolation Test",
    },
    settlementLog: {
      id: "slog_iso_1",
      settlementId: "stl_iso_1",
      at,
      staff: "Isolation Test",
      action: "RECORDED",
      after: { received: pay["amount"], deducted: 0 },
    },
    reconciliations: {
      id: "rc_iso_1",
      kind: "MONTHLY",
      pot: "BANK",
      periodStart: "2026-09-01",
      periodEnd: "2026-09-30",
      posBalance: 1_000_000,
      actualBalance: 1_000_000,
      statementOpening: 0,
      statementClosing: 1_000,
      status: "OPEN",
      staff: "Isolation Test",
      createdAt: at,
      updatedAt: at,
      edits: [],
      asides: [],
    },
    statementLines: {
      id: "bl_iso_1",
      reconciliationId: "rc_iso_1",
      lineNo: 1,
      date: "2026-09-01",
      description: "ZZ SETORAN",
      amount: 1_000,
      status: "UNMATCHED",
      matches: [],
    },
  };
  const before: Record<string, Row[]> = {};
  const after: Record<string, Row[]> = {};
  const wanted = new Set<CollectionName>(names);
  // A log line needs the row it logs.
  if (wanted.has("settlementLog")) wanted.add("settlements");
  if (wanted.has("statementLines")) wanted.add("reconciliations");
  for (const name of wanted) {
    const row = fixtures[name];
    if (row === undefined) {
      throw new Error(
        `storeIsolation: the demo shop has no ${name} rows in ${store} and ensureRows has no fixture for it`,
      );
    }
    before[name] = shop[name] ?? [];
    after[name] = [
      ...(shop[name] ?? []),
      store === "main" ? row : asPagedangan(row),
    ];
  }
  await commitStore(db, {
    staffId: ACTOR,
    store,
    changes: encodeChangeset(
      diffStore(
        before as unknown as StoreShape,
        after as unknown as StoreShape,
      ),
    ),
    mode: "import",
    now: NOW,
  });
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

const T4 = [
  "deposits",
  "pos",
  "units",
  "reservations",
  "orders",
  "customerPurchases",
  "returns",
  "opnames",
  "services",
  "settlements",
  "events",
  "stockMoves",
  "unitNotes",
  "writeDowns",
  "stockIns",
  "adjustments",
  "paymentLog",
  "settlementLog",
  "reconciliations",
  "statementLines",
] as const;

const STORE_OWNED = [...T3, ...T4] as const;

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
    await ensureRows(
      source,
      STORE_OWNED.filter((name) => (shown[name] as Row[]).length === 0),
    );
  }, 180_000);

  it.each(STORE_OWNED)(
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
        ).rejects.toThrow(
          // Salespeople are accounts now: read-only from any store.
          name === "salesmen" ? /tidak bisa diubah/ : /tidak ditemukan/,
        );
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

describe("documents and the ledger across the two stores", () => {
  const PROVISIONAL = "SI-2026/12-Tabc1234";

  /**
   * A till's sale of one of the store's machines on the shelf, under a
   * provisional number — as store.test.ts's numbering test writes one.
   */
  function saleOf(
    shop: Record<string, Row[]>,
    id: string,
    unit: Row = shop["units"]!.find((u) => u["status"] === "TERSEDIA")!,
    customerId: string | null = null,
  ) {
    const serial = unit["serial"] as string;
    const history = shop["events"]!.filter((e) => e["serial"] === serial);
    const sale = {
      id,
      code: PROVISIONAL,
      ts: NOW.toISOString(),
      customerId,
      serials: [serial],
      prices: { [serial]: 5_000_000 },
      discount: 0,
      source: "OFFLINE",
      payMethod: "TUNAI",
      settled: true,
      payments: [
        {
          id: `${id}_p`,
          method: "TUNAI",
          amount: 5_000_000,
          state: "SETTLED",
          at: NOW.toISOString(),
        },
      ],
      total: 5_000_000,
    };
    const event = {
      id: `${id}_ev`,
      serial,
      seq: history.length + 1,
      type: "TERJUAL",
      at: NOW.toISOString(),
      fromStatus: "TERSEDIA",
      toStatus: "TERJUAL",
      locationId: unit["locationId"],
      note: `Sold on ${PROVISIONAL}`,
      refCode: PROVISIONAL,
      staff: "Isolation Test",
    };
    return {
      serial,
      changes: encodeChangeset(
        diffStore(
          { orders: [], units: [unit], events: [] } as unknown as StoreShape,
          {
            orders: [sale],
            units: [{ ...unit, status: "TERJUAL" }],
            events: [event],
          } as unknown as StoreShape,
        ),
      ),
    };
  }

  /** Pagedangan's SI sequence this month starts again, so its first sale is 000001. */
  async function restartPagedanganSales(): Promise<void> {
    const [row] = await db.$queryRaw<{ seq: string }[]>`
      SELECT format('doccode_pgd_si_%s', to_char(now() AT TIME ZONE 'Asia/Jakarta', 'YYYY_MM')) AS seq`;
    await db.$executeRawUnsafe(`DROP SEQUENCE IF EXISTS "${row!.seq}"`);
  }

  /**
   * Pagedangan's own shop, catalogue and one machine on its shelf, committed
   * in store2 beside whatever Gading Serpong holds. Returns the unit.
   */
  async function pagedanganMachine(serial = "PGDSERIAL0001") {
    const warehouse = {
      id: "wh_pgd_1",
      code: "PGD-01",
      name: "Toko Pagedangan",
      active: true,
      kind: "TOKO",
    };
    const model = {
      id: "m_pgd_air",
      name: "MacBook Air PGD",
      category: "MacBook Air",
      releaseYear: 2020,
      line: "AIR",
      sizeInch: 13.3,
      source: "MANUAL",
      axes: [{ name: "Chip", values: ["M1"] }],
    };
    const sku = {
      id: "m_pgd_air_v1",
      modelId: model.id,
      code: "PGD AIR M1",
      name: model.name,
      variantLabel: "M1",
      axisValues: { Chip: "M1" },
      price: 8_000_000,
    };
    const unit = {
      serial,
      skuId: sku.id,
      status: "TERSEDIA",
      locationId: warehouse.id,
      buy: 7_000_000,
      description: "",
      poId: null,
    };
    const intake = {
      id: "ev_pgd_intake",
      serial: unit.serial,
      seq: 1,
      type: "DITERIMA",
      at: NOW.toISOString(),
      fromStatus: "-",
      toStatus: "TERSEDIA",
      locationId: warehouse.id,
      staff: "Isolation Test",
    };
    await commit(
      "store2",
      encodeChangeset(
        diffStore(
          {
            warehouses: [],
            models: [],
            skus: [],
            units: [],
            events: [],
          } as unknown as StoreShape,
          {
            warehouses: [warehouse],
            models: [model],
            skus: [sku],
            units: [unit],
            events: [intake],
          } as unknown as StoreShape,
        ),
      ),
    );
    return unit;
  }

  it("covers every store-owned collection", () => {
    expect([...STORE_OWNED].sort()).toEqual(
      COLLECTION_NAMES.filter(
        (n) => COLLECTION_SCOPE[n].kind === "store",
      ).sort(),
    );
  });

  it("leaves nothing in Gading Serpong when the demo shop is loaded into Pagedangan", async () => {
    await truncateAll(db);
    await actor();
    await loadDemo("store2");
    const shown = await snap("store2");
    await ensureRows(
      "store2",
      STORE_OWNED.filter((name) => (shown[name] as Row[]).length === 0),
    );
    const main = await countRowsInStore(db, "main");
    const pgd = await countRowsInStore(db, "store2");
    expect(pgd["Unit"]).toBeGreaterThan(0);
    expect(pgd["Order"]).toBeGreaterThan(0);
    // Master changes are announced to both stores' tabs by design.
    const { StoreChange: _feed, ...owned } = main;
    expect(Object.entries(owned).filter(([, n]) => n !== 0)).toEqual([]);
  }, 180_000);

  it("numbers a Pagedangan sale SI-PGD-… and a Gading Serpong sale as before", async () => {
    await truncateAll(db);
    await actor();
    await loadDemo("main");
    const gs = await commitStore(db, {
      staffId: ACTOR,
      store: "main",
      changes: saleOf(await shopOf("main"), "o_gs_sale").changes,
    });
    expect(gs.codes[PROVISIONAL]).toMatch(/^SI-\d{4}\/\d{2}-\d{6}$/);
    expect(
      (await db.order.findUniqueOrThrow({ where: { id: "o_gs_sale" } })).code,
    ).toBe(gs.codes[PROVISIONAL]);

    await truncateAll(db);
    await actor();
    await loadDemo("store2");
    await restartPagedanganSales();
    const pgd = await commitStore(db, {
      staffId: ACTOR,
      store: "store2",
      changes: saleOf(await shopOf("store2"), "o_pgd_sale").changes,
    });
    expect(pgd.codes[PROVISIONAL]).toMatch(/^SI-PGD-\d{4}\/\d{2}-000001$/);
    const written = await db.order.findUniqueOrThrow({
      where: { id: "o_pgd_sale" },
    });
    expect(written).toMatchObject({
      storeId: "store2",
      code: pgd.codes[PROVISIONAL],
    });
    const event = (pgd.rows.events as Row[]).find(
      (e) => e["id"] === "o_pgd_sale_ev",
    )!;
    expect(event["refCode"]).toBe(pgd.codes[PROVISIONAL]);
  }, 180_000);

  it("refuses a Pagedangan sale that names a Gading Serpong customer", async () => {
    await truncateAll(db);
    await actor();
    await loadDemo("store2");
    const customer = {
      id: "c_gs_1",
      name: "Pelanggan Gading Serpong",
      phone: "+6281299990002",
      createdAt: NOW.toISOString(),
    };
    await commit("main", {
      collections: {
        customers: { rows: [{ key: customer.id, next: customer }] },
      },
    });
    const shop = await shopOf("store2");
    const unit = shop["units"]!.find((u) => u["status"] === "TERSEDIA")!;
    await expect(
      commit(
        "store2",
        saleOf(shop, "o_pgd_foreign", unit, customer.id).changes,
      ),
    ).rejects.toThrow(/tidak ditemukan/);
    expect(
      await db.order.findUnique({ where: { id: "o_pgd_foreign" } }),
    ).toBeNull();
    expect(
      await db.unit.findFirst({
        where: { serial: unit["serial"] as string },
        select: { status: true, storeId: true },
      }),
    ).toEqual({ status: "TERSEDIA", storeId: "store2" });
  }, 180_000);

  it("sells a Pagedangan unit and only Pagedangan's ledger moves", async () => {
    await truncateAll(db);
    await actor();
    await loadDemo("main");
    const unit = await pagedanganMachine();
    const mainBefore = await snap("main");
    const pgdShop = await shopOf("store2");
    expect(pgdShop["units"]!.map((u) => u["serial"])).toEqual([unit.serial]);

    const result = await commit(
      "store2",
      saleOf(pgdShop, "o_pgd_sold", pgdShop["units"]![0]!).changes,
    );
    expect(result.codes[PROVISIONAL]).toMatch(/^SI-PGD-/);

    const mainAfter = await snap("main");
    for (const name of ["units", "events", "orders"] as const) {
      expect(comparable(mainAfter[name]), name).toBe(
        comparable(mainBefore[name]),
      );
    }
    const pgdAfter = await shopOf("store2");
    expect(pgdAfter["units"]!.map((u) => [u["serial"], u["status"]])).toEqual([
      [unit.serial, "TERJUAL"],
    ]);
    expect(pgdAfter["events"]!.map((e) => e["id"])).toEqual([
      "ev_pgd_intake",
      "o_pgd_sold_ev",
    ]);
    expect(
      await db.unitEvent.count({ where: { unit: { storeId: "main" } } }),
    ).toBe((mainBefore["events"] as Row[]).length);
  }, 180_000);

  /** A sale of Gading Serpong's that a payment id can name as `<order>-legacy`. */
  async function gadingSerpongSale(): Promise<Row> {
    const order = (await shopOf("main"))["orders"]![0]!;
    expect(
      await db.order.findUnique({
        where: { id: order["id"] as string },
        select: { storeId: true },
      }),
    ).toEqual({ storeId: "main" });
    return order;
  }

  it("refuses a Pagedangan payment log line naming a Gading Serpong sale's implied payment", async () => {
    // `<order>-legacy` is the id of a payment no row holds — no id the gate
    // can see — so the sale behind it is looked for in the commit's store.
    await truncateAll(db);
    await actor();
    await loadDemo("main");
    const order = await gadingSerpongSale();
    const paymentId = `${String(order["id"])}-legacy`;
    const line = {
      id: "plog_pgd_foreign",
      paymentId,
      at: NOW.toISOString(),
      staff: "Isolation Test",
      action: "REMOVED",
      before: { amount: 1_000_000, state: "SETTLED" },
    };
    const payments = await db.payment.count();
    await expect(
      commit(
        "store2",
        encodeChangeset(
          diffStore(
            { paymentLog: [] } as unknown as StoreShape,
            { paymentLog: [line] } as unknown as StoreShape,
          ),
        ),
      ),
    ).rejects.toThrow(`Pembayaran ${paymentId} tidak ditemukan.`);
    expect(
      await db.payment.findUnique({ where: { id: paymentId } }),
    ).toBeNull();
    expect(await db.payment.count()).toBe(payments);
    expect(await db.paymentLog.count()).toBe(0);
  }, 180_000);

  it("refuses a Pagedangan reconciliation naming a Gading Serpong sale's implied payment", async () => {
    await truncateAll(db);
    await actor();
    await loadDemo("main");
    const order = await gadingSerpongSale();
    const paymentId = `${String(order["id"])}-legacy`;
    const day = {
      id: "rc_pgd_foreign",
      kind: "DAILY",
      pot: "BANK",
      periodStart: "2026-09-13",
      periodEnd: "2026-09-13",
      posBalance: 1_000_000,
      actualBalance: 1_000_000,
      status: "ADJUSTED",
      staff: "Isolation Test",
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
      asides: [],
      edits: [
        {
          id: "re_pgd_foreign",
          paymentId,
          action: "EDITED",
          before: 1_000_000,
          after: 999_999,
          staff: "Isolation Test",
          at: NOW.toISOString(),
        },
      ],
    };
    const payments = await db.payment.count();
    await expect(
      commit(
        "store2",
        encodeChangeset(
          diffStore(
            { reconciliations: [] } as unknown as StoreShape,
            { reconciliations: [day] } as unknown as StoreShape,
          ),
        ),
      ),
    ).rejects.toThrow(/tidak ditemukan/);
    expect(
      await db.payment.findUnique({ where: { id: paymentId } }),
    ).toBeNull();
    expect(await db.payment.count()).toBe(payments);
    expect(await db.reconciliation.count()).toBe(0);
    expect(await db.reconciliationEdit.count()).toBe(0);
  }, 180_000);

  it("refuses a Pagedangan history row naming a Gading Serpong document by its number", async () => {
    // A document number holds a `/`: no id the gate can see.
    await truncateAll(db);
    await actor();
    await loadDemo("main");
    const order = await gadingSerpongSale();
    const code = order["code"] as string;
    expect(code).toMatch(/^SI-\d{4}\/\d{2}-\d{6}$/);
    const unit = await pagedanganMachine();
    const note = {
      id: "ev_pgd_foreign",
      serial: unit.serial,
      seq: 2,
      type: "DICATAT",
      at: NOW.toISOString(),
      fromStatus: "TERSEDIA",
      toStatus: "TERSEDIA",
      locationId: unit.locationId,
      note: `Lihat ${code}`,
      refCode: code,
      staff: "Isolation Test",
    };
    const events = await db.unitEvent.count();
    await expect(
      commit(
        "store2",
        encodeChangeset(
          diffStore(
            { events: [] } as unknown as StoreShape,
            { events: [note] } as unknown as StoreShape,
          ),
        ),
      ),
    ).rejects.toThrow(
      `Dokumen ${code} yang disebut riwayat unit tidak ditemukan.`,
    );
    expect(
      await db.unitEvent.findUnique({ where: { id: note.id } }),
    ).toBeNull();
    expect(await db.unitEvent.count()).toBe(events);
    expect(
      await db.unitEvent.count({
        where: { orderId: order["id"] as string, unit: { storeId: "store2" } },
      }),
    ).toBe(0);
  }, 180_000);

  /**
   * The same serial in both stores (spec: a record per store, each with its
   * own history): Gading Serpong's demo machine on the shelf, and Pagedangan's
   * own machine under the same serial. Returns the serial and both units' ids.
   */
  async function twinMachines() {
    await truncateAll(db);
    await actor();
    await loadDemo("main");
    const gsShop = await shopOf("main");
    const gsUnit = gsShop["units"]!.find(
      (u) =>
        u["status"] === "TERSEDIA" &&
        gsShop["events"]!.filter((e) => e["serial"] === u["serial"]).length > 1,
    )!;
    const serial = gsUnit["serial"] as string;
    await pagedanganMachine(serial);
    const ids = await db.unit.findMany({
      where: { serial },
      orderBy: { storeId: "asc" },
      select: { id: true, storeId: true },
    });
    expect(ids.map((u) => u.storeId)).toEqual(["main", "store2"]);
    return { serial, gsShop, gsId: ids[0]!.id, pgdId: ids[1]!.id };
  }

  /** A unit's row and its whole ledger, as the database holds them. */
  async function unitState(id: string) {
    return JSON.stringify(
      {
        unit: await db.unit.findUniqueOrThrow({ where: { id } }),
        events: await db.unitEvent.findMany({
          where: { unitId: id },
          orderBy: { seq: "asc" },
        }),
      },
      (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v),
    );
  }

  it("sells Pagedangan's machine of a serial Gading Serpong also holds, and only Pagedangan's unit and ledger move", async () => {
    // The commit's pre-write unit lookup, the ledger check and lastEvents
    // each read the serial: each must read the commit's store's unit only.
    // Gading Serpong's unit has a longer history, so a lookup that strayed
    // to it would number Pagedangan's sale against the wrong chain.
    const { serial, gsShop, gsId, pgdId } = await twinMachines();
    const gsBefore = await unitState(gsId);

    const pgdShop = await shopOf("store2");
    expect(pgdShop["units"]!.map((u) => u["serial"])).toEqual([serial]);
    const pgdSale = saleOf(pgdShop, "o_pgd_twin", pgdShop["units"]![0]!);
    await commit("store2", pgdSale.changes);

    expect(await unitState(gsId)).toBe(gsBefore);
    const pgd = await db.unit.findUniqueOrThrow({
      where: { id: pgdId },
      select: { status: true },
    });
    expect(pgd.status).toBe("TERJUAL");
    expect(
      (
        await db.unitEvent.findMany({
          where: { unitId: pgdId },
          orderBy: { seq: "asc" },
          select: { id: true, seq: true },
        })
      ).map((e) => [e.id, e.seq]),
    ).toEqual([
      ["ev_pgd_intake", 1],
      ["o_pgd_twin_ev", 2],
    ]);

    // And Gading Serpong sells its own machine of that serial afterwards,
    // its sale numbered against its own history.
    const pgdAfter = await unitState(pgdId);
    const gsUnit = gsShop["units"]!.find((u) => u["serial"] === serial)!;
    await commit("main", saleOf(gsShop, "o_gs_twin", gsUnit).changes);
    expect(await unitState(pgdId)).toBe(pgdAfter);
    const gsEvents = await db.unitEvent.findMany({
      where: { unitId: gsId },
      orderBy: { seq: "asc" },
      select: { id: true, seq: true },
    });
    expect(gsEvents.at(-1)).toEqual({
      id: "o_gs_twin_ev",
      seq: gsShop["events"]!.filter((e) => e["serial"] === serial).length + 1,
    });
    expect(
      (await db.unit.findUniqueOrThrow({ where: { id: gsId } })).status,
    ).toBe("TERJUAL");
    // Each store's tracker shows its own machine.
    expect(
      (await shopOf("store2"))
        ["events"]!.filter((e) => e["serial"] === serial)
        .map((e) => e["id"]),
    ).toEqual(["ev_pgd_intake", "o_pgd_twin_ev"]);
  }, 180_000);

  it("corrects a Pagedangan serial onto one only Gading Serpong holds, and refuses one Pagedangan holds", async () => {
    const { serial, gsShop, gsId, pgdId } = await twinMachines();
    // Another of Gading Serpong's serials, which Pagedangan has never had.
    const other = gsShop["units"]!.find((u) => u["serial"] !== serial)!;
    const to = other["serial"] as string;
    const otherId = (
      await db.unit.findFirstOrThrow({
        where: { serial: to, storeId: "main" },
        select: { id: true },
      })
    ).id;
    const gsBefore = await unitState(gsId);
    const otherBefore = await unitState(otherId);

    // What the browser sends for a correction: the old key removed, the new
    // one inserted, the ledger renamed.
    const rename = async (from: string, into: string) => {
      const shop = await shopOf("store2");
      const unit = shop["units"]!.find((u) => u["serial"] === from)!;
      const mine = shop["events"]!.filter((e) => e["serial"] === from);
      return commit(
        "store2",
        encodeChangeset(
          diffStore(
            { units: [unit], events: mine } as unknown as StoreShape,
            {
              units: [{ ...unit, serial: into }],
              events: mine.map((e) => ({ ...e, serial: into })),
            } as unknown as StoreShape,
          ),
        ),
      );
    };
    await rename(serial, to);

    const renamed = await db.unit.findUniqueOrThrow({
      where: { id: pgdId },
      select: { serial: true, storeId: true, archivedAt: true },
    });
    expect(renamed).toEqual({
      serial: to,
      storeId: "store2",
      archivedAt: null,
    });
    expect(
      (
        await db.unitEvent.findMany({
          where: { unitId: pgdId },
          select: { serial: true },
        })
      ).map((e) => e.serial),
    ).toEqual([to]);
    // Gading Serpong's two machines — the old serial's and the new one's —
    // are untouched, history and all.
    expect(await unitState(gsId)).toBe(gsBefore);
    expect(await unitState(otherId)).toBe(otherBefore);

    // A serial Pagedangan already holds is refused by name before the
    // database's unique index is reached: the till did not know that unit,
    // so its insert is a stale write of a key the store already has.
    await pagedanganUnit("PGDSERIAL0002");
    const pgdBefore = await unitState(pgdId);
    await expect(rename(to, "PGDSERIAL0002")).rejects.toThrow(
      'Data units "PGDSERIAL0002" sudah diubah di perangkat lain. Muat ulang lalu ulangi.',
    );
    expect(await unitState(pgdId)).toBe(pgdBefore);
  }, 180_000);

  /** One more machine on Pagedangan's shelf, beside `pagedanganMachine`'s. */
  async function pagedanganUnit(serial: string) {
    const unit = {
      serial,
      skuId: "m_pgd_air_v1",
      status: "TERSEDIA",
      locationId: "wh_pgd_1",
      buy: 7_000_000,
      description: "",
      poId: null,
    };
    const intake = {
      id: `ev_${serial}`,
      serial,
      seq: 1,
      type: "DITERIMA",
      at: NOW.toISOString(),
      fromStatus: "-",
      toStatus: "TERSEDIA",
      locationId: "wh_pgd_1",
      staff: "Isolation Test",
    };
    await commit(
      "store2",
      encodeChangeset(
        diffStore(
          { units: [], events: [] } as unknown as StoreShape,
          { units: [unit], events: [intake] } as unknown as StoreShape,
        ),
      ),
    );
  }

  it("reconciles the same day in each store, and refuses it twice in one", async () => {
    await truncateAll(db);
    await actor();
    const day = (id: string) => ({
      id,
      kind: "DAILY",
      pot: "BANK",
      periodStart: "2026-09-13",
      periodEnd: "2026-09-13",
      posBalance: 1_000_000,
      actualBalance: 1_000_000,
      status: "OPEN",
      staff: "Isolation Test",
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
      asides: [],
      edits: [],
    });
    const reconcile = (store: StoreKey, id: string) =>
      commit(
        store,
        encodeChangeset(
          diffStore(
            { reconciliations: [] } as unknown as StoreShape,
            { reconciliations: [day(id)] } as unknown as StoreShape,
          ),
        ),
      );
    await reconcile("main", "rc_gs_day");
    await reconcile("store2", "rc_pgd_day");
    expect(
      (
        await db.reconciliation.findMany({
          orderBy: { storeId: "asc" },
          select: { id: true, storeId: true },
        })
      ).map((r) => [r.id, r.storeId]),
    ).toEqual([
      ["rc_gs_day", "main"],
      ["rc_pgd_day", "store2"],
    ]);
    await expect(reconcile("store2", "rc_pgd_again")).rejects.toThrow(
      "Bank 2026-09-13 sudah direkonsiliasi di perangkat lain — muat ulang halaman ini.",
    );
    expect(await db.reconciliation.count()).toBe(2);
  }, 180_000);
});
