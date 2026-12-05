/**
 * Salespeople become accounts (2026-12-04,
 * docs/superpowers/specs/2026-12-04-one-database-stores-design.md): the
 * salesperson picker lists the store's accounts; a historic sale keeps its
 * old `Salesperson` row, which stays, inactive.
 *
 *   TEST_DATABASE_URL=postgresql://nusantara@localhost:5432/nus_od_test \
 *     pnpm --filter @nusantara/db exec vitest run test/salesAccounts.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  decodeStore,
  diffStore,
  encodeChangeset,
  type Row,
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
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";

const NOW = new Date("2026-09-13T03:00:00.000Z");
let db: PrismaClient;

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

/** username -> the stores it has a row in. */
const ACCOUNTS: Record<string, StoreKey[]> = {
  dina: ["main"],
  ersen: ["main", "store2"],
  hardi: ["main"],
  ririn: ["main"],
  widatech: ["main", "store2"],
  alex: ["store2"],
  yopi: ["store2"],
};
const sid = (u: string) => `sa8_${u}`;
const ACTOR = sid("ersen");

async function accounts(): Promise<void> {
  for (const [u, stores] of Object.entries(ACCOUNTS)) {
    await db.staff.create({
      data: {
        id: sid(u),
        username: u,
        name: u[0]!.toUpperCase() + u.slice(1),
        role: "STAFF",
        canApprove: false,
        active: true,
        passwordHash: "x",
        createdAt: NOW,
      },
    });
    for (const store of stores) {
      await db.staffStore.create({
        data: {
          staffId: sid(u),
          store,
          role: u === "ersen" || u === "widatech" ? "SUPERADMIN" : "ADMIN",
        },
      });
    }
  }
  // A principal, not a person: never a salesperson, even switched on and
  // given a store. And a switched-off account of the store: not listed either.
  await db.staff.create({
    data: {
      id: sid("agent"),
      username: "agent",
      name: "Agent",
      role: "STAFF",
      canApprove: false,
      active: true,
      passwordHash: "x",
      createdAt: NOW,
    },
  });
  await db.staffStore.create({
    data: { staffId: sid("agent"), store: "main", role: "ADMIN" },
  });
  await db.staff.create({
    data: {
      id: sid("lama"),
      username: "lama",
      name: "Aaa Lama",
      role: "STAFF",
      canApprove: false,
      active: false,
      passwordHash: "x",
      createdAt: NOW,
    },
  });
  await db.staffStore.create({
    data: { staffId: sid("lama"), store: "main", role: "ADMIN" },
  });
}

async function loadDemo(store: StoreKey): Promise<void> {
  const demo = await demoShop();
  const shop = store === "main" ? demo : asPagedangan(demo);
  if (store !== "main") shop["knowledge"] = [];
  await commitStore(db, {
    staffId: ACTOR,
    store,
    changes: encodeChangeset(
      diffStore(empty(shop) as StoreShape, shop as StoreShape),
    ),
    mode: "import",
    now: NOW,
  });
}

const rowsOf = async (store: StoreKey, name: string): Promise<Row[]> =>
  (await snapshotStore(db, { staffId: ACTOR, store })).db[name] as Row[];

const editOrder = (store: StoreKey, base: Row, next: Row) =>
  commitStore(db, {
    staffId: ACTOR,
    store,
    changes: {
      collections: {
        orders: { rows: [{ key: base["id"] as string, base, next }] },
      },
    },
    now: NOW,
  });

beforeAll(async () => {
  db = new PrismaClient({ datasourceUrl: URL });
  await db.$connect();
}, 60_000);

/** The demo shop's ids are the same in both stores, so one store at a time. */
async function fresh(store: StoreKey): Promise<void> {
  await truncateAll(db);
  await accounts();
  await loadDemo(store);
}

afterAll(async () => {
  await db.$disconnect();
});

describe("salespeople are accounts, in Gading Serpong", () => {
  beforeAll(() => fresh("main"), 240_000);

  it("lists the store's accounts, then its old salespeople as inactive", async () => {
    const main = await rowsOf("main", "salesmen");
    const accountsMain = main.slice(0, 5);
    expect(accountsMain.map((r) => r["name"])).toEqual([
      "Dina",
      "Ersen",
      "Hardi",
      "Ririn",
      "Widatech",
    ]);
    expect(accountsMain.every((r) => r["active"] === true)).toBe(true);
    expect(accountsMain[2]!["id"]).toBe(sid("hardi"));
    const old = main.slice(5);
    const oldIds = (
      await db.salesperson.findMany({ where: { storeId: "main" } })
    ).map((r) => r.id);
    expect(oldIds.length).toBeGreaterThan(0);
    expect(old.map((r) => r["id"]).sort()).toEqual([...oldIds].sort());
    expect(old.every((r) => r["active"] === false)).toBe(true);
    // The import wrote them inactive too, as the migration left the shop's.
    expect(await db.salesperson.count({ where: { active: true } })).toBe(0);
  });

  it("records a new sale's salesperson as an account", async () => {
    const snap = decodeStore(
      (await snapshotStore(db, { staffId: ACTOR, store: "main" })).db,
    ) as unknown as Record<string, Row[]>;
    const unit = snap["units"]!.find((u) => u["status"] === "TERSEDIA")!;
    const serial = unit["serial"] as string;
    const seq = snap["events"]!.filter(
      (e) => e["serial"] === serial,
    ).length;
    const code = "SI-2026/09-Tsa80001";
    const sale = {
      id: "o_sa8_new",
      code,
      ts: NOW.toISOString(),
      customerId: null,
      serials: [serial],
      prices: { [serial]: 5_000_000 },
      discount: 0,
      source: "OFFLINE",
      payMethod: "TUNAI",
      settled: true,
      payments: [
        {
          id: "p_sa8_new",
          method: "TUNAI",
          amount: 5_000_000,
          state: "SETTLED",
          at: NOW.toISOString(),
        },
      ],
      total: 5_000_000,
      salesmanId: sid("hardi"),
    };
    const event = {
      id: "ev_sa8_new",
      serial,
      seq: seq + 1,
      type: "TERJUAL",
      at: NOW.toISOString(),
      fromStatus: "TERSEDIA",
      toStatus: "TERJUAL",
      locationId: unit["locationId"],
      note: `Sold on ${code}`,
      refCode: code,
      staff: "Ersen",
    };
    const result = await commitStore(db, {
      staffId: ACTOR,
      store: "main",
      changes: encodeChangeset(
        diffStore(
          { orders: [], units: [unit], events: [] },
          {
            orders: [sale],
            units: [{ ...unit, status: "TERJUAL" }],
            events: [event],
          },
        ),
      ),
    });
    const saved = await db.order.findUniqueOrThrow({
      where: { id: "o_sa8_new" },
    });
    expect(saved.salesStaffId).toBe(sid("hardi"));
    expect(saved.salespersonId).toBeNull();
    const back = (result.rows["orders"] as Row[])[0]!;
    expect(back["salesmanId"]).toBe(sid("hardi"));
  }, 60_000);

  it("credits an old sale to an account when its salesperson is changed", async () => {
    const orders = await rowsOf("main", "orders");
    const base = orders.find(
      (o) => o["salesmanId"] !== undefined && o["salesmanId"] !== sid("hardi"),
    )!;
    await editOrder("main", base, { ...base, salesmanId: sid("hardi") });
    const saved = await db.order.findUniqueOrThrow({
      where: { id: base["id"] as string },
    });
    expect(saved.salesStaffId).toBe(sid("hardi"));
    expect(saved.salespersonId).toBeNull();
    const back = (await rowsOf("main", "orders")).find(
      (o) => o["id"] === base["id"],
    )!;
    expect(back["salesmanId"]).toBe(sid("hardi"));
  });

  it("keeps a historic sale's old salesperson", async () => {
    const orders = await rowsOf("main", "orders");
    const base = orders.find(
      (o) => o["salesmanId"] !== undefined && o["salesmanId"] !== sid("hardi"),
    )!;
    const old = base["salesmanId"] as string;
    expect(
      (
        await db.order.findUniqueOrThrow({
          where: { id: base["id"] as string },
        })
      ).salespersonId,
    ).toBe(old);
    await editOrder("main", base, { ...base, extraNote: "dicatat ulang" });
    const saved = await db.order.findUniqueOrThrow({
      where: { id: base["id"] as string },
    });
    expect(saved.salespersonId).toBe(old);
    expect(saved.salesStaffId).toBeNull();
    const back = (await rowsOf("main", "orders")).find(
      (o) => o["id"] === base["id"],
    )!;
    expect(back["salesmanId"]).toBe(old);
  });

  it("refuses a switched-off account, a principal and an unknown id", async () => {
    const orders = await rowsOf("main", "orders");
    const base = orders.find((o) => o["salesmanId"] !== undefined)!;
    const before = await db.order.findUniqueOrThrow({
      where: { id: base["id"] as string },
    });
    for (const who of [sid("lama"), sid("agent"), "sp_tidak_ada"]) {
      await expect(
        editOrder("main", base, { ...base, salesmanId: who }),
      ).rejects.toThrow(/Penjual .* tidak ditemukan/);
    }
    expect(
      await db.order.findUniqueOrThrow({ where: { id: base["id"] as string } }),
    ).toEqual(before);
  });

  it("refuses a salespeople edit through the store", async () => {
    const rows = await rowsOf("main", "salesmen");
    const first = rows[0];
    const old = rows.find((r) => r["active"] === false);
    await expect(
      commitStore(db, {
        staffId: ACTOR,
        store: "main",
        changes: {
          collections: {
            salesmen: {
              rows: [
                {
                  key: first!["id"] as string,
                  base: first,
                  next: { ...first, name: "Lain" },
                },
              ],
            },
          },
        },
        now: NOW,
      }),
    ).rejects.toThrow(/tidak bisa diubah/);
    // Not even an import edits one: it may only insert.
    await expect(
      commitStore(db, {
        staffId: ACTOR,
        store: "main",
        mode: "import",
        changes: {
          collections: {
            salesmen: {
              rows: [
                {
                  key: old!["id"] as string,
                  base: old,
                  next: { ...old, name: "Lain" },
                },
              ],
            },
          },
        },
        now: NOW,
      }),
    ).rejects.toThrow(/tidak bisa diubah/);
  });
});

describe("salespeople are accounts, in Pagedangan", () => {
  beforeAll(() => fresh("store2"), 240_000);

  it("lists the store's accounts, then its old salespeople as inactive", async () => {
    const store2 = await rowsOf("store2", "salesmen");
    expect(store2.slice(0, 4).map((r) => r["name"])).toEqual([
      "Alex",
      "Ersen",
      "Widatech",
      "Yopi",
    ]);
    const old2 = (
      await db.salesperson.findMany({ where: { storeId: "store2" } })
    ).map((r) => r.id);
    expect(
      store2
        .slice(4)
        .map((r) => r["id"])
        .sort(),
    ).toEqual([...old2].sort());
  });

  it("refuses a salesperson of the other store", async () => {
    const orders = await rowsOf("store2", "orders");
    const base = orders.find((o) => o["salesmanId"] !== undefined)!;
    const before = await db.order.findUniqueOrThrow({
      where: { id: base["id"] as string },
    });
    await expect(
      editOrder("store2", base, { ...base, salesmanId: sid("hardi") }),
    ).rejects.toThrow(/Penjual .* tidak ditemukan/);
    expect(
      await db.order.findUniqueOrThrow({ where: { id: base["id"] as string } }),
    ).toEqual(before);
  });
});
