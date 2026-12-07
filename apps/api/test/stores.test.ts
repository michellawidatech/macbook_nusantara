/**
 * Two stores in one database (2026-12-04,
 * docs/superpowers/specs/2026-12-04-one-database-stores-design.md): sign-in
 * lands an account in its home store with that store's role, the switch is
 * for the stores an account has a row in, the session's store picks the
 * rows, and superadmin-only doors stay shut to admins.
 *
 * One database (TEST_DATABASE_URL). The accounts as the owner mapped them:
 * Ersen and Widatech superadmins of both stores with finance and approve,
 * Dina a Gading Serpong admin with finance, Hardi a Gading Serpong admin,
 * Yopi a Pagedangan admin with finance (owner, 2026-12-05) — and Tanpa, an account with no store at all.
 */
import { Writable } from "node:stream";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient, truncateAll } from "@nusantara/db";
import { createLogger } from "@nusantara/logging";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { hashPassword } from "../src/auth/credentials.js";
import { createLoginLimiter } from "../src/auth/rateLimit.js";
import { backfillAccess, grantAccess } from "./access.js";

const URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";
const PASSWORD = "rahasia-sekali";
const NOW = new Date("2026-12-04T03:00:00.000Z");
const GS_SERIAL = "SGSONLY00001";

const sink = new Writable({
  write(_c, _e, cb) {
    cb();
  },
});

let db: PrismaClient;
let app: Express;
let passwordHash: string;

beforeAll(async () => {
  db = new PrismaClient({ datasourceUrl: URL });
  await db.$connect();
  passwordHash = await hashPassword(PASSWORD);
  const config = loadConfig({ NODE_ENV: "test", SESSION_COOKIE_INSECURE: "1" });
  app = createApp({
    db,
    config,
    logger: createLogger({ app: "api", env: "test", destination: sink }),
    limiter: createLoginLimiter(config.login),
  });
}, 60_000);

afterAll(async () => {
  await db.$disconnect();
});

beforeEach(async () => {
  await truncateAll(db);
  const person = (
    id: string,
    username: string,
    extra: {
      homeStore?: string;
      stores?: string[];
      canManageStores?: boolean;
      canApprove?: boolean;
      canViewFinance?: boolean;
    } = {},
  ) => ({
    id,
    username,
    name: username,
    role: extra.canManageStores ? ("OWNER" as const) : ("STAFF" as const),
    canApprove: extra.canApprove ?? false,
    canViewFinance: extra.canViewFinance ?? false,
    homeStore: extra.homeStore ?? "main",
    stores: extra.stores ?? [extra.homeStore ?? "main"],
    canManageStores: extra.canManageStores ?? false,
    active: true,
    passwordHash,
    createdAt: NOW,
  });
  const boss = {
    canManageStores: true,
    canApprove: true,
    canViewFinance: true,
    stores: ["main", "store2"],
  };
  await db.staff.createMany({
    data: [
      person("s_ersen", "ersen", boss),
      person("s_widatech", "widatech", boss),
      person("s_dina", "dina", { canViewFinance: true }),
      person("s_hardi", "hardi"),
      // Live (owner, 2026-12-05): Pagedangan's admins see its finance.
      person("s_yopi", "yopi", { homeStore: "store2", canViewFinance: true }),
    ],
  });
  await backfillAccess(db);
  // Created after the backfill: a person with no store anywhere.
  await db.staff.create({ data: person("s_tanpa", "tanpa") });

  await db.location.createMany({
    data: [
      {
        id: "loc_gs",
        storeId: "main",
        code: "GS1",
        name: "Toko Gading Serpong",
        kind: "TOKO",
        active: true,
        sortOrder: 1,
      },
      {
        id: "loc_pgd",
        storeId: "store2",
        code: "PGD1",
        name: "Toko Pagedangan",
        kind: "TOKO",
        active: true,
        sortOrder: 1,
      },
    ],
  });
  await db.category.create({
    data: {
      id: "cat_mac",
      name: "MacBook",
      sortOrder: 1,
      marginMode: "PCT",
      marginMin: 5n,
      marginMax: 30n,
      createdAt: NOW,
    },
  });
  await db.catalogModel.create({
    data: {
      id: "mdl_gs",
      storeId: "main",
      categoryId: "cat_mac",
      name: "MacBook Air M2",
      archived: false,
      createdAt: NOW,
    },
  });
  await db.sku.create({
    data: {
      id: "sku_gs",
      storeId: "main",
      modelId: "mdl_gs",
      code: "AIR-M2-8-256",
      name: "MacBook Air M2 256GB",
      variantLabel: "8/256",
      grade: "A",
      price: 15_500_000n,
      landed: 12_000_000n,
      archived: false,
      createdAt: NOW,
    },
  });
  await db.unit.create({
    data: {
      id: "u_gs",
      storeId: "main",
      serial: GS_SERIAL,
      skuId: "sku_gs",
      status: "TERSEDIA",
      locationId: "loc_gs",
      buy: 12_000_000n,
      landed: 12_400_000n,
      grade: "A",
      intakeAt: NOW,
      version: 1,
    },
  });
  await db.reason.create({
    data: {
      id: "rsn_rusak",
      activity: "ADJUSTMENT",
      label: "Rusak",
      active: true,
      sortOrder: 1,
      createdAt: NOW,
    },
  });
  await db.paymentMethod.create({
    data: {
      id: "pm_cash",
      code: "CASH",
      label: "Tunai",
      builtIn: true,
      forPo: true,
      forSale: true,
      active: true,
      sortOrder: 1,
      createdAt: NOW,
    },
  });
});

async function signIn(username: string) {
  const res = await request(app)
    .post("/api/auth/login")
    .send({ username, password: PASSWORD });
  return {
    res,
    cookie:
      (res.headers["set-cookie"] as unknown as string[] | undefined)?.[0] ?? "",
  };
}

/** Ersen (or Widatech), signed in and moved to Pagedangan. */
async function superadminInPagedangan(username = "ersen"): Promise<string> {
  const { cookie } = await signIn(username);
  const sw = await request(app)
    .post("/api/auth/store")
    .set("Cookie", cookie)
    .send({ store: "store2" });
  expect(sw.status).toBe(200);
  return cookie;
}

async function snapshot(cookie: string) {
  const res = await request(app).get("/api/store").set("Cookie", cookie);
  expect(res.status).toBe(200);
  return res.body.db as Record<string, unknown>;
}

const commit = (cookie: string, store: string, changes: object) =>
  request(app)
    .post("/api/store/commit")
    .set("Cookie", cookie)
    .set("X-Store", store)
    .send({ collections: {}, singletons: {}, ...changes });

describe("signing in", () => {
  it("lands Yopi in Pagedangan as an admin, without the chatbot", async () => {
    const yopi = await signIn("yopi");
    expect(yopi.res.status).toBe(200);
    expect(yopi.res.body.staff).toMatchObject({
      username: "yopi",
      role: "ADMIN",
      canApprove: false,
      canViewFinance: true,
      store: { key: "store2", name: "Pagedangan" },
      stores: [{ key: "store2", name: "Pagedangan" }],
      chatbot: false,
    });
    const me = await request(app)
      .get("/api/auth/me")
      .set("Cookie", yopi.cookie);
    expect(me.body.staff).toMatchObject({
      role: "ADMIN",
      store: { key: "store2" },
      chatbot: false,
    });
  });

  it("lands Ersen in Gading Serpong with both stores", async () => {
    const ersen = await signIn("ersen");
    expect(ersen.res.status).toBe(200);
    expect(ersen.res.body.staff).toMatchObject({
      role: "SUPERADMIN",
      store: { key: "main", name: "Gading Serpong" },
      chatbot: true,
    });
    expect(ersen.res.body.staff.stores).toEqual([
      { key: "main", name: "Gading Serpong" },
      { key: "store2", name: "Pagedangan" },
    ]);
  });

  it("refuses Hardi a switch to Pagedangan", async () => {
    const hardi = await signIn("hardi");
    const sw = await request(app)
      .post("/api/auth/store")
      .set("Cookie", hardi.cookie)
      .send({ store: "store2" });
    expect(sw.status).toBe(403);
    expect(sw.body.error.code).toBe("TOKO_DITOLAK");
    const me = await request(app)
      .get("/api/auth/me")
      .set("Cookie", hardi.cookie);
    expect(me.body.staff.store.key).toBe("main");
  });

  it("refuses an account with no store a session", async () => {
    const tanpa = await signIn("tanpa");
    expect(tanpa.res.status).toBe(403);
    expect(tanpa.res.body.error.code).toBe("TOKO_TIDAK_ADA");
    expect(tanpa.res.body.error.message).toBe("Akun ini belum punya toko.");
    expect(tanpa.cookie).toBe("");
    expect(await db.staffSession.count({ where: { staffId: "s_tanpa" } })).toBe(
      0,
    );
  });

  it("moves a session whose store was taken away, and serves nothing from it", async () => {
    const hardi = await signIn("hardi");
    const session = await db.staffSession.findFirstOrThrow({
      where: { staffId: "s_hardi" },
    });
    expect(session.store).toBe("main");

    // A superadmin moves Hardi to Pagedangan while he is signed in to GS.
    await db.staffStore.delete({
      where: { staffId_store: { staffId: "s_hardi", store: "main" } },
    });
    await grantAccess(db, "s_hardi", "store2", "ADMIN");

    const moved = await request(app)
      .get("/api/store")
      .set("Cookie", hardi.cookie);
    expect(moved.status).toBe(409);
    expect(moved.body.error.code).toBe("TOKO_BERUBAH");
    expect(moved.body.db).toBeUndefined();
    expect(
      (await db.staffSession.findUniqueOrThrow({ where: { id: session.id } }))
        .store,
    ).toBe("store2");

    // The same session now answers from Pagedangan.
    const me = await request(app)
      .get("/api/auth/me")
      .set("Cookie", hardi.cookie);
    expect(me.status).toBe(200);
    expect(me.body.staff).toMatchObject({
      store: { key: "store2" },
      stores: [{ key: "store2", name: "Pagedangan" }],
    });
    const there = await snapshot(hardi.cookie);
    expect((there["warehouses"] as { id: string }[]).map((w) => w.id)).toEqual([
      "loc_pgd",
    ]);

    // Every store taken away: the session is over.
    await db.staffStore.deleteMany({ where: { staffId: "s_hardi" } });
    const gone = await request(app)
      .get("/api/store")
      .set("Cookie", hardi.cookie);
    expect(gone.status).toBe(401);
    expect(
      (await db.staffSession.findUniqueOrThrow({ where: { id: session.id } }))
        .revokedAt,
    ).not.toBeNull();
  });
});

describe("a request reads the session's store", () => {
  it("does not show Yopi a Gading Serpong unit", async () => {
    const ersen = await signIn("ersen");
    const there = await request(app)
      .get(`/api/katalog/unit/${GS_SERIAL}`)
      .set("Cookie", ersen.cookie);
    expect(there.status).toBe(200);

    const yopi = await signIn("yopi");
    const res = await request(app)
      .get(`/api/katalog/unit/${GS_SERIAL}`)
      .set("Cookie", yopi.cookie);
    expect(res.status).toBe(404);
    const list = await request(app)
      .get("/api/katalog/inventori")
      .set("Cookie", yopi.cookie);
    expect(list.status).toBe(200);
    expect(list.body.rows).toEqual([]);
    expect(list.body.totalUnfiltered).toBe(0);
  });

  it("has no chatbot routes in Pagedangan", async () => {
    const ersen = await signIn("ersen");
    const gs = await request(app)
      .get("/api/chat/capabilities")
      .set("Cookie", ersen.cookie);
    expect(gs.status).toBe(200);

    const yopi = await signIn("yopi");
    const ersenThere = await superadminInPagedangan("widatech");
    for (const cookie of [yopi.cookie, ersenThere]) {
      for (const path of [
        "/api/chat/capabilities",
        "/api/inbox",
        "/api/reservations/requests",
        "/api/whatsapp/connection",
        "/api/instagram/settings",
        "/api/audit/runs",
      ]) {
        const res = await request(app).get(path).set("Cookie", cookie);
        expect([path, res.status]).toEqual([path, 404]);
      }
    }
  });

  it("refuses a tab loaded for the other store, and writes nothing", async () => {
    const cookie = await superadminInPagedangan();
    const res = await commit(cookie, "main", {
      collections: {
        reasons: {
          rows: [
            {
              key: "rsn_new",
              next: {
                id: "rsn_new",
                activity: "ADJUSTMENT",
                label: "Hilang",
                active: true,
              },
            },
          ],
        },
      },
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("TOKO_BERUBAH");
    expect(await db.reason.count({ where: { id: "rsn_new" } })).toBe(0);
  });
});

describe("who may change what", () => {
  it("lets an admin edit its store's warehouses but not the master lists", async () => {
    const yopi = await signIn("yopi");
    const shop = await snapshot(yopi.cookie);
    const warehouse = (shop["warehouses"] as { id: string }[]).find(
      (w) => w.id === "loc_pgd",
    )!;
    const editWarehouse = await commit(yopi.cookie, "store2", {
      collections: {
        warehouses: {
          rows: [
            {
              key: "loc_pgd",
              base: warehouse,
              next: { ...warehouse, name: "Toko PGD" },
            },
          ],
        },
      },
    });
    expect(editWarehouse.status).toBe(200);
    expect(
      (await db.location.findUniqueOrThrow({ where: { id: "loc_pgd" } })).name,
    ).toBe("Toko PGD");

    const reason = (shop["reasons"] as { id: string }[]).find(
      (r) => r.id === "rsn_rusak",
    )!;
    const editReason = await commit(yopi.cookie, "store2", {
      collections: {
        reasons: {
          rows: [
            {
              key: "rsn_rusak",
              base: reason,
              next: { ...reason, label: "Rusak berat" },
            },
          ],
        },
      },
    });
    expect(editReason.status).toBe(403);
    expect(editReason.body.error.code).toBe("AKSES_DITOLAK");
    const removeReason = await commit(yopi.cookie, "store2", {
      collections: {
        reasons: { rows: [{ key: "rsn_rusak", base: reason }] },
      },
    });
    expect(removeReason.status).toBe(403);
    expect(
      (await db.reason.findUniqueOrThrow({ where: { id: "rsn_rusak" } })).label,
    ).toBe("Rusak");

    const addReason = await commit(yopi.cookie, "store2", {
      collections: {
        reasons: {
          rows: [
            {
              key: "rsn_hilang",
              next: {
                id: "rsn_hilang",
                activity: "ADJUSTMENT",
                label: "Hilang",
                active: true,
              },
            },
          ],
        },
      },
    });
    expect(addReason.status).toBe(200);

    const settings = shop["settings"] as Record<string, unknown> & {
      batteryGoodMin: number;
    };
    const battery = await commit(yopi.cookie, "store2", {
      singletons: {
        settings: {
          base: settings,
          next: { ...settings, batteryGoodMin: settings.batteryGoodMin - 1 },
        },
      },
    });
    expect(battery.status).toBe(403);
    expect(battery.body.error.code).toBe("AKSES_DITOLAK");

    // A Store setting is the admin's to change.
    const shopName = await commit(yopi.cookie, "store2", {
      singletons: {
        settings: {
          base: settings,
          next: { ...settings, shopName: "Macbook Nusantara Pagedangan" },
        },
      },
    });
    expect(shopName.status).toBe(200);

    // And the master list is a superadmin's.
    const ersen = await superadminInPagedangan();
    const byErsen = await commit(ersen, "store2", {
      collections: {
        reasons: {
          rows: [
            {
              key: "rsn_rusak",
              base: reason,
              next: { ...reason, label: "Rusak berat" },
            },
          ],
        },
      },
    });
    expect(byErsen.status).toBe(200);
  });

  it("gives Yopi Pagedangan's finance only, and approvals to superadmins only (owner, 2026-12-05)", async () => {
    for (const [id, storeId] of [
      ["exp_pgd", "store2"],
      ["exp_gs", "main"],
    ] as const) {
      await db.expense.create({
        data: {
          id,
          storeId,
          kind: "OPERATIONAL",
          amount: 50_000n,
          date: "2026-12-04",
          methodId: "pm_cash",
          staffId: "s_ersen",
          createdAt: NOW,
        },
      });
    }
    const yopi = await signIn("yopi");
    expect(yopi.res.body.staff).toMatchObject({
      canViewFinance: true,
      canApprove: false,
    });
    expect(
      ((await snapshot(yopi.cookie))["expenses"] as { id: string }[]).map(
        (e) => e.id,
      ),
    ).toEqual(["exp_pgd"]);
    const decide = await request(app)
      .post("/api/change-requests/cr_none/approve")
      .set("Cookie", yopi.cookie)
      .set("X-Store", "store2");
    expect(decide.status).toBe(403);

    const ersen = await superadminInPagedangan();
    const me = await request(app).get("/api/auth/me").set("Cookie", ersen);
    expect(me.body.staff).toMatchObject({
      role: "SUPERADMIN",
      canViewFinance: true,
      canApprove: true,
      store: { key: "store2" },
    });
    expect(
      ((await snapshot(ersen))["expenses"] as { id: string }[]).map(
        (e) => e.id,
      ),
    ).toEqual(["exp_pgd"]);
  });

  it("shows Activity per store, and lets only a superadmin clear it", async () => {
    await db.auditLog.createMany({
      data: [
        {
          storeId: "main",
          at: NOW,
          entity: "Probe",
          entityId: "probe-gs",
          action: "UPDATE",
        },
        {
          storeId: "store2",
          at: NOW,
          entity: "Probe",
          entityId: "probe-pgd",
          action: "UPDATE",
        },
      ],
    });
    const dina = await signIn("dina");
    const read = await request(app)
      .get("/api/kontrol/audit?entity=Probe")
      .set("Cookie", dina.cookie);
    expect(read.status).toBe(200);
    expect(
      (read.body.entries as { entityId: string }[]).map((e) => e.entityId),
    ).toEqual(["probe-gs"]);
    const hardi = await signIn("hardi");
    expect(
      (await request(app).get("/api/kontrol/audit").set("Cookie", hardi.cookie))
        .status,
    ).toBe(200);

    const refused = await request(app)
      .delete("/api/kontrol/audit")
      .set("Cookie", dina.cookie);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe("AKSES_DITOLAK");

    const ersen = await superadminInPagedangan();
    const cleared = await request(app)
      .delete("/api/kontrol/audit")
      .set("Cookie", ersen);
    expect(cleared.status).toBe(200);
    expect(
      await db.auditLog.count({
        where: { entity: "Probe", storeId: "store2" },
      }),
    ).toBe(0);
    expect(
      await db.auditLog.count({ where: { entity: "Probe", storeId: "main" } }),
    ).toBe(1);
    // The clear is itself recorded — in Pagedangan's Activity.
    expect(
      await db.auditLog.count({
        where: { entity: "AuditLog", action: "DELETE", storeId: "store2" },
      }),
    ).toBe(1);
  });

  it("keeps chatbot, WhatsApp and Instagram settings to superadmins", async () => {
    const dina = await signIn("dina");
    const refused = await request(app)
      .put("/api/chat/model")
      .set("Cookie", dina.cookie)
      .send({ model: null });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe("AKSES_DITOLAK");
    const instagram = await request(app)
      .put("/api/instagram/settings")
      .set("Cookie", dina.cookie)
      .send({});
    expect(instagram.status).toBe(403);
    const whatsapp = await request(app)
      .get("/api/whatsapp/connection")
      .set("Cookie", dina.cookie);
    expect(whatsapp.status).toBe(403);

    const ersen = await signIn("ersen");
    const ok = await request(app)
      .put("/api/chat/model")
      .set("Cookie", ersen.cookie)
      .send({ model: null });
    expect(ok.status).toBe(200);
  });
});
