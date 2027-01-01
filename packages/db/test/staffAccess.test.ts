/**
 * Accounts with a role per store (docs/superpowers/specs/2026-12-04-one-database-stores-design.md):
 * the backfill from today's accounts, and the functions that read and write
 * `StaffStore` while keeping the legacy Staff columns honest for a rollback.
 *
 * Runs against a real, migrated database (TEST_DATABASE_URL).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "pg";
import { PrismaClient } from "../src/client.js";
import {
  StoreAccessError,
  accessOf,
  homeStoreOf,
  removeStoreAccess,
  setDefaultLocation,
  setStoreAccess,
} from "../src/staffAccess.js";

const URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";

let owner: Client;
let db: PrismaClient;

beforeAll(async () => {
  db = new PrismaClient({ datasourceUrl: URL });
  owner = new Client({ connectionString: URL });
  await owner.connect();
});

afterAll(async () => {
  await Promise.all([owner.end(), db.$disconnect()]);
});

interface Fixture {
  role: "OWNER" | "STAFF";
  approve?: boolean;
  finance?: boolean;
  manage?: boolean;
  active?: boolean;
  home?: string;
}
const ACCOUNTS: Record<string, Fixture> = {
  ersen: { role: "OWNER", approve: true, finance: true, manage: true },
  widatech: { role: "OWNER", approve: true, finance: true, manage: true },
  dina: { role: "OWNER", finance: true },
  hardi: { role: "STAFF" },
  ririn: { role: "STAFF" },
  // Live (owner, 2026-12-05): Pagedangan's admins see its finance.
  yopi: { role: "STAFF", home: "store2", finance: true },
  agent: { role: "STAFF", active: false },
};

const id = (username: string) => `sa_${username}`;
const GS_LOC = "sa_loc_gs";
const PGD_LOC = "sa_loc_pgd";

beforeEach(async () => {
  const { rows } = await owner.query<{ t: string }>(
    `SELECT quote_ident(tablename) AS t FROM pg_tables
      WHERE schemaname='public' AND tablename <> '_prisma_migrations'`,
  );
  await owner.query(
    `TRUNCATE TABLE ${rows.map((r) => r.t).join(", ")} RESTART IDENTITY CASCADE`,
  );
  await owner.query(
    `INSERT INTO "Location" (id, code, name, kind, active, "sortOrder", "storeId")
     VALUES ($1,'TOKO-1','Toko Utama','TOKO',true,1,'main'),
            ($2,'TOKO-P','Toko Pagedangan','TOKO',true,1,'store2')`,
    [GS_LOC, PGD_LOC],
  );
  for (const [username, f] of Object.entries(ACCOUNTS)) {
    const home = f.home ?? "main";
    await owner.query(
      `INSERT INTO "Staff" (id, username, name, role, "canApprove", "canViewFinance",
                            "canManageStores", active, "passwordHash", "createdAt",
                            "homeStore", stores, "defaultLocationId")
       VALUES ($1,$2,$2,$3::"Role",$4,$5,$6,$7,'x',now(),$8,$9,$10)`,
      [
        id(username),
        username,
        f.role,
        f.approve ?? false,
        f.finance ?? false,
        f.manage ?? false,
        f.active ?? true,
        home,
        f.manage ? ["main", "store2"] : [home],
        username === "hardi" ? GS_LOC : null,
      ],
    );
  }
});

async function mapping(): Promise<unknown[][]> {
  const { rows } = await owner.query(
    `SELECT s.username, x.store, x.role::text AS role, x."canApprove", x."canViewFinance"
       FROM "StaffStore" x JOIN "Staff" s ON s.id = x."staffId"
      ORDER BY s.username, x.store`,
  );
  return rows.map((r) => [
    r.username,
    r.store,
    r.role,
    r.canApprove,
    r.canViewFinance,
  ]);
}

async function backfill(): Promise<number> {
  const { rows } = await owner.query(`SELECT staff_store_backfill() AS n`);
  return rows[0].n as number;
}

describe("the backfill", () => {
  it("backfills the owner's mapping", async () => {
    await backfill();
    expect((await mapping()).filter((r) => r[0] !== "yopi")).toEqual([
      ["dina", "main", "ADMIN", false, true],
      ["ersen", "main", "SUPERADMIN", true, true],
      ["ersen", "store2", "SUPERADMIN", true, true],
      ["hardi", "main", "ADMIN", false, false],
      ["ririn", "main", "ADMIN", false, false],
      ["widatech", "main", "SUPERADMIN", true, true],
      ["widatech", "store2", "SUPERADMIN", true, true],
    ]);
    expect((await mapping()).filter((r) => r[0] === "yopi")).toEqual([
      ["yopi", "store2", "ADMIN", false, true],
    ]);
    const hardi = await db.staffStore.findUniqueOrThrow({
      where: { staffId_store: { staffId: id("hardi"), store: "main" } },
    });
    expect(hardi.defaultLocationId).toBe(GS_LOC);
  });

  it("runs again without touching an account that already has access", async () => {
    await backfill();
    const before = await mapping();
    await owner.query(
      `UPDATE "Staff" SET "canViewFinance" = true WHERE username = 'hardi'`,
    );
    expect(await backfill()).toBe(0);
    expect(await mapping()).toEqual(before);
  });
});

describe("homeStoreOf", () => {
  const row = (store: "main" | "store2", role: "SUPERADMIN" | "ADMIN") => ({
    store,
    role,
    canApprove: false,
    canViewFinance: false,
    defaultLocationId: null,
  });
  it("lands an admin in their store and a superadmin in Gading Serpong", () => {
    expect(homeStoreOf([row("store2", "ADMIN")])).toBe("store2");
    expect(
      homeStoreOf([row("main", "SUPERADMIN"), row("store2", "SUPERADMIN")]),
    ).toBe("main");
    expect(homeStoreOf([row("store2", "SUPERADMIN")])).toBe("main");
    expect(homeStoreOf([])).toBeUndefined();
  });
});

describe("writing access", () => {
  it("makes a superadmin a superadmin in every store", async () => {
    await backfill();
    await db.$transaction((tx) =>
      setStoreAccess(tx, {
        staffId: id("dina"),
        store: "store2",
        role: "SUPERADMIN",
        canApprove: false,
        canViewFinance: false,
      }),
    );
    const access = await accessOf(db, id("dina"));
    expect(access.map((a) => [a.store, a.role])).toEqual([
      ["main", "SUPERADMIN"],
      ["store2", "SUPERADMIN"],
    ]);
    // the existing row keeps its flags (Dina's finance), the new one takes the given ones
    expect(access.map((a) => a.canViewFinance)).toEqual([true, false]);
  });

  it("demotes a superadmin to an admin of one store", async () => {
    await backfill();
    await db.$transaction((tx) =>
      setStoreAccess(tx, {
        staffId: id("ersen"),
        store: "store2",
        role: "ADMIN",
        canApprove: false,
        canViewFinance: true,
      }),
    );
    const access = await accessOf(db, id("ersen"));
    expect(
      access.map((a) => [a.store, a.role, a.canApprove, a.canViewFinance]),
    ).toEqual([["store2", "ADMIN", false, true]]);
  });

  it("refuses to remove a superadmin or an account's last store", async () => {
    await backfill();
    await expect(
      db.$transaction((tx) => removeStoreAccess(tx, id("ersen"), "store2")),
    ).rejects.toBeInstanceOf(StoreAccessError);
    await expect(
      db.$transaction((tx) => removeStoreAccess(tx, id("hardi"), "main")),
    ).rejects.toBeInstanceOf(StoreAccessError);
    expect((await accessOf(db, id("ersen"))).length).toBe(2);
    expect((await accessOf(db, id("hardi"))).length).toBe(1);
  });

  it("removes one store of an admin who has two", async () => {
    await backfill();
    await db.$transaction(async (tx) => {
      await setStoreAccess(tx, {
        staffId: id("hardi"),
        store: "store2",
        role: "ADMIN",
        canApprove: false,
        canViewFinance: false,
      });
      await removeStoreAccess(tx, id("hardi"), "main");
    });
    expect((await accessOf(db, id("hardi"))).map((a) => a.store)).toEqual([
      "store2",
    ]);
  });

  it("keeps the old columns honest for a rollback", async () => {
    await backfill();
    await db.$transaction((tx) =>
      setStoreAccess(tx, {
        staffId: id("yopi"),
        store: "store2",
        role: "ADMIN",
        canApprove: false,
        canViewFinance: false,
      }),
    );
    const yopi = await db.staff.findUniqueOrThrow({
      where: { id: id("yopi") },
    });
    expect(yopi).toMatchObject({
      role: "STAFF",
      homeStore: "store2",
      stores: ["store2"],
      canManageStores: false,
      canApprove: false,
      canViewFinance: false,
    });
    const ersen = await db.staff.findUniqueOrThrow({
      where: { id: id("ersen") },
    });
    expect(ersen).toMatchObject({
      role: "OWNER",
      homeStore: "main",
      stores: ["main", "store2"],
      canManageStores: true,
      canApprove: true,
      canViewFinance: true,
    });
  });
});

describe("a default warehouse per store", () => {
  it("keeps a default warehouse per store, and refuses one of the other store", async () => {
    await backfill();
    await db.$transaction((tx) =>
      setDefaultLocation(tx, id("hardi"), "main", GS_LOC),
    );
    expect((await accessOf(db, id("hardi")))[0]?.defaultLocationId).toBe(
      GS_LOC,
    );
    await expect(
      db.$transaction((tx) =>
        setDefaultLocation(tx, id("hardi"), "main", PGD_LOC),
      ),
    ).rejects.toBeInstanceOf(StoreAccessError);
    await db.$transaction((tx) =>
      setDefaultLocation(tx, id("hardi"), "main", null),
    );
    expect((await accessOf(db, id("hardi")))[0]?.defaultLocationId).toBeNull();
  });
});
