/**
 * Two stores in one POS (2026-12-04,
 * docs/superpowers/specs/2026-12-04-store-switcher-design.md): sign-in lands
 * an account in its home store, the switch is for accounts allowed into both,
 * and every business request goes to the session's store's database.
 *
 * Two real databases: TEST_DATABASE_URL (Gading Serpong) and
 * TEST_STORE2_DATABASE_URL (Pagedangan).
 */
import { Writable } from "node:stream";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@nusantara/db";
import { createLogger } from "@nusantara/logging";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { hashPassword } from "../src/auth/credentials.js";
import { setStoreAccess } from "../src/cli/storeAccess.js";
import { createLoginLimiter } from "../src/auth/rateLimit.js";

const URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";
const URL2 =
  process.env["TEST_STORE2_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test_store2";
const PASSWORD = "rahasia-sekali";

const sink = new Writable({
  write(_c, _e, cb) {
    cb();
  },
});

let main: PrismaClient;
let store2: PrismaClient;

async function empty(db: PrismaClient): Promise<void> {
  const tables = await db.$queryRaw<{ t: string }[]>`
    SELECT quote_ident(tablename) AS t FROM pg_tables
     WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await db.$executeRawUnsafe(
    `TRUNCATE TABLE ${tables.map((r) => r.t).join(", ")} RESTART IDENTITY CASCADE`,
  );
}

function appWith(env: Record<string, string>, withStore2 = true): Express {
  const config = loadConfig({
    NODE_ENV: "test",
    SESSION_COOKIE_INSECURE: "1",
    ...env,
  });
  return createApp({
    db: main,
    stores: withStore2 ? { main, store2 } : { main },
    config,
    logger: createLogger({ app: "api", env: "test", destination: sink }),
    limiter: createLoginLimiter(config.login),
  });
}

const TWO = { STORE2_DATABASE_URL: URL2 };

beforeAll(async () => {
  main = new PrismaClient({ datasourceUrl: URL });
  store2 = new PrismaClient({ datasourceUrl: URL2 });
  await Promise.all([main.$connect(), store2.$connect()]);
});

afterAll(async () => {
  await Promise.all([main.$disconnect(), store2.$disconnect()]);
});

beforeEach(async () => {
  await Promise.all([empty(main), empty(store2)]);
  const passwordHash = await hashPassword(PASSWORD);
  const people = [
    // Ersen: both stores, home Gading Serpong, may grant stores.
    {
      id: "s_ersen",
      username: "ersen",
      role: "OWNER" as const,
      stores: ["main", "store2"],
      homeStore: "main",
      canManageStores: true,
    },
    // Dina: an owner of Gading Serpong who may NOT grant stores.
    {
      id: "s_dina",
      username: "dina",
      role: "OWNER" as const,
      stores: ["main"],
      homeStore: "main",
    },
    // A Gading Serpong cashier.
    {
      id: "s_kasir",
      username: "kasir",
      role: "STAFF" as const,
      stores: ["main"],
      homeStore: "main",
    },
    // A Pagedangan cashier.
    {
      id: "s_pgd",
      username: "pgd",
      role: "STAFF" as const,
      stores: ["store2"],
      homeStore: "store2",
    },
  ];
  for (const db of [main, store2]) {
    await db.staff.createMany({
      data: people.map((p) => ({
        ...p,
        name: p.username,
        canApprove: false,
        active: true,
        passwordHash,
        createdAt: new Date(),
      })),
    });
  }
});

async function signIn(app: Express, username: string) {
  const res = await request(app)
    .post("/api/auth/login")
    .send({ username, password: PASSWORD });
  return {
    res,
    cookie:
      (res.headers["set-cookie"] as unknown as string[] | undefined)?.[0] ?? "",
  };
}

describe("signing in", () => {
  it("lands an account in its home store", async () => {
    const app = appWith(TWO);
    const kasir = await signIn(app, "kasir");
    expect(kasir.res.body.staff.store).toEqual({
      key: "main",
      name: "Gading Serpong",
    });
    expect(kasir.res.body.staff.stores).toEqual([
      { key: "main", name: "Gading Serpong" },
    ]);
    expect(kasir.res.body.staff.chatbot).toBe(true);

    const pgd = await signIn(app, "pgd");
    expect(pgd.res.status).toBe(200);
    expect(pgd.res.body.staff.store).toEqual({
      key: "store2",
      name: "Pagedangan",
    });
    expect(pgd.res.body.staff.chatbot).toBe(false);
    const me = await request(app).get("/api/auth/me").set("Cookie", pgd.cookie);
    expect(me.body.staff.store.key).toBe("store2");
  });

  it("refuses a Pagedangan account where Pagedangan is not configured, and opens no session", async () => {
    const app = appWith({}, false);
    const pgd = await signIn(app, "pgd");
    expect(pgd.res.status).toBe(403);
    expect(pgd.res.body.error.code).toBe("TOKO_TIDAK_ADA");
    expect(await main.staffSession.count({ where: { staffId: "s_pgd" } })).toBe(
      0,
    );
  });

  it("offers only the stores this server has", async () => {
    const app = appWith({}, false);
    const ersen = await signIn(app, "ersen");
    expect(ersen.res.body.staff.stores).toEqual([
      { key: "main", name: "Gading Serpong" },
    ]);
  });
});

describe("switching store", () => {
  it("moves an account allowed into both, and audits it", async () => {
    const app = appWith(TWO);
    const { cookie } = await signIn(app, "ersen");
    const sw = await request(app)
      .post("/api/auth/store")
      .set("Cookie", cookie)
      .send({ store: "store2" });
    expect(sw.status).toBe(200);
    expect(sw.body.staff.store).toEqual({ key: "store2", name: "Pagedangan" });
    const me = await request(app).get("/api/auth/me").set("Cookie", cookie);
    expect(me.body.staff.store.key).toBe("store2");
    expect(me.body.staff.chatbot).toBe(false);
    expect(
      await main.auditLog.count({
        where: { staffId: "s_ersen", entity: "StaffSession", field: "store" },
      }),
    ).toBe(1);
  });

  it("refuses an account that may open one store", async () => {
    const app = appWith(TWO);
    const { cookie } = await signIn(app, "kasir");
    const sw = await request(app)
      .post("/api/auth/store")
      .set("Cookie", cookie)
      .send({ store: "store2" });
    expect(sw.status).toBe(403);
    expect(sw.body.error.code).toBe("TOKO_DITOLAK");
    const me = await request(app).get("/api/auth/me").set("Cookie", cookie);
    expect(me.body.staff.store.key).toBe("main");
  });

  it("refuses a store this server does not have", async () => {
    const app = appWith({}, false);
    const { cookie } = await signIn(app, "ersen");
    const sw = await request(app)
      .post("/api/auth/store")
      .set("Cookie", cookie)
      .send({ store: "store2" });
    expect(sw.status).toBe(403);
  });
});

describe("a request goes to the session's store", () => {
  async function seedSuppliers() {
    await main.supplier.create({
      data: {
        id: "sup_gs",
        name: "ONLY GADING SERPONG",
        active: true,
        createdAt: new Date(),
      },
    });
    await store2.supplier.create({
      data: {
        id: "sup_pg",
        name: "ONLY PAGEDANGAN",
        active: true,
        createdAt: new Date(),
      },
    });
  }

  it("reads the main store's database for a Gading Serpong session", async () => {
    await seedSuppliers();
    const app = appWith(TWO);
    const { cookie } = await signIn(app, "kasir");
    const res = await request(app)
      .get("/api/katalog/supplier")
      .set("Cookie", cookie);
    expect(res.body.map((s: { name: string }) => s.name)).toEqual([
      "ONLY GADING SERPONG",
    ]);
  });

  it("reads Pagedangan's database once the session is there", async () => {
    await seedSuppliers();
    const app = appWith(TWO);
    const pgd = await signIn(app, "pgd");
    const res = await request(app)
      .get("/api/katalog/supplier")
      .set("Cookie", pgd.cookie);
    expect(res.body.map((s: { name: string }) => s.name)).toEqual([
      "ONLY PAGEDANGAN",
    ]);

    const ersen = await signIn(app, "ersen");
    await request(app)
      .post("/api/auth/store")
      .set("Cookie", ersen.cookie)
      .send({ store: "store2" });
    const after = await request(app)
      .get("/api/katalog/supplier")
      .set("Cookie", ersen.cookie);
    expect(after.body.map((s: { name: string }) => s.name)).toEqual([
      "ONLY PAGEDANGAN",
    ]);
  });

  it("has no chatbot routes in Pagedangan", async () => {
    const app = appWith(TWO);
    const pgd = await signIn(app, "pgd");
    for (const path of [
      "/api/chat/capabilities",
      "/api/inbox",
      "/api/reservations/requests",
      "/api/whatsapp/connection",
      "/api/instagram/settings",
      "/api/audit/runs",
    ]) {
      const res = await request(app).get(path).set("Cookie", pgd.cookie);
      expect([path, res.status]).toEqual([path, 404]);
    }
  });

  it("refuses a tab loaded for the other store, and writes nothing", async () => {
    const app = appWith(TWO);
    const ersen = await signIn(app, "ersen");
    await request(app)
      .post("/api/auth/store")
      .set("Cookie", ersen.cookie)
      .send({ store: "store2" });
    const res = await request(app)
      .get("/api/katalog/supplier")
      .set("Cookie", ersen.cookie)
      .set("X-Store", "main");
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("TOKO_BERUBAH");
    const ok = await request(app)
      .get("/api/katalog/supplier")
      .set("Cookie", ersen.cookie)
      .set("X-Store", "store2");
    expect(ok.status).toBe(200);
  });
});

describe("who may open which store", () => {
  it("is changed only by an account that may manage stores", async () => {
    const app = appWith(TWO);
    const dina = await signIn(app, "dina");
    const own = await request(app)
      .patch("/api/staff/s_dina")
      .set("Cookie", dina.cookie)
      .send({ stores: ["main", "store2"] });
    expect(own.status).toBe(403);
    expect(own.body.error.code).toBe("TOKO_DITOLAK");
    const other = await request(app)
      .patch("/api/staff/s_kasir")
      .set("Cookie", dina.cookie)
      .send({ homeStore: "store2", stores: ["store2"] });
    expect(other.status).toBe(403);
    // Dina may still rename people — only stores are fenced off.
    const rename = await request(app)
      .patch("/api/staff/s_kasir")
      .set("Cookie", dina.cookie)
      .send({ name: "Kasir Satu" });
    expect(rename.status).toBe(200);
  });

  it("lets Ersen move an account, and copies it into Pagedangan's database", async () => {
    const app = appWith(TWO);
    const ersen = await signIn(app, "ersen");
    const res = await request(app)
      .patch("/api/staff/s_kasir")
      .set("Cookie", ersen.cookie)
      .send({
        homeStore: "store2",
        stores: ["store2"],
        name: "Kasir Pagedangan",
      });
    expect(res.status).toBe(200);
    expect(res.body.account).toMatchObject({
      homeStore: "store2",
      stores: ["store2"],
    });
    const copy = await store2.staff.findUnique({ where: { id: "s_kasir" } });
    expect(copy).toMatchObject({
      name: "Kasir Pagedangan",
      homeStore: "store2",
    });
  });

  it("refuses a home store the account may not open", async () => {
    const app = appWith(TWO);
    const ersen = await signIn(app, "ersen");
    const res = await request(app)
      .patch("/api/staff/s_kasir")
      .set("Cookie", ersen.cookie)
      .send({ homeStore: "store2", stores: ["main"] });
    expect(res.status).toBe(400);
  });

  it("creates a Pagedangan account in both databases", async () => {
    const app = appWith(TWO);
    const ersen = await signIn(app, "ersen");
    const res = await request(app)
      .post("/api/staff")
      .set("Cookie", ersen.cookie)
      .send({
        username: "budi",
        name: "Budi",
        homeStore: "store2",
        stores: ["store2"],
      });
    expect(res.status).toBe(201);
    const id = res.body.account.id as string;
    expect(await store2.staff.findUnique({ where: { id } })).toMatchObject({
      username: "budi",
      homeStore: "store2",
    });
    const budi = await main.staff.findUnique({ where: { id } });
    expect(budi?.stores).toEqual(["store2"]);
  });

  it("copies a new Gading Serpong account into Pagedangan's database too", async () => {
    const app = appWith(TWO);
    const dina = await signIn(app, "dina");
    const res = await request(app)
      .post("/api/staff")
      .set("Cookie", dina.cookie)
      .send({ username: "sari", name: "Sari" });
    expect(res.status).toBe(201);
    expect(await store2.staff.count({ where: { username: "sari" } })).toBe(1);
  });
});

describe("the staff command's store switches", () => {
  it("gives an account both stores and the right to grant them, and copies it", async () => {
    const changed = await setStoreAccess({ main, store2 }, [
      "--username",
      "dina",
      "--stores",
      "main,store2",
      "--home",
      "main",
      "--manage-stores",
      "on",
    ]);
    expect(changed).toBe(true);
    const dina = await main.staff.findUnique({ where: { id: "s_dina" } });
    expect(dina).toMatchObject({
      stores: ["main", "store2"],
      homeStore: "main",
      canManageStores: true,
    });
    expect(
      await main.auditLog.count({
        where: { entityId: "s_dina", field: "stores" },
      }),
    ).toBe(1);
    expect(
      (await store2.staff.findUnique({ where: { id: "s_dina" } }))?.stores,
    ).toEqual(["main", "store2"]);
  });

  it("does nothing without a store switch, and refuses a home outside the stores", async () => {
    expect(
      await setStoreAccess({ main, store2 }, [
        "--username",
        "dina",
        "--initial",
      ]),
    ).toBe(false);
    await expect(
      setStoreAccess({ main, store2 }, [
        "--username",
        "dina",
        "--stores",
        "main",
        "--home",
        "store2",
      ]),
    ).rejects.toThrow();
  });
});

describe("a write goes to the session's store, and only there", () => {
  const NEW_SUPPLIER = {
    collections: {
      suppliers: {
        rows: [
          {
            key: "sup_new",
            next: { id: "sup_new", name: "WRITTEN IN PAGEDANGAN" },
          },
        ],
      },
    },
  };

  it("lands a Pagedangan session's commit in Pagedangan's database only", async () => {
    const app = appWith(TWO);
    const pgd = await signIn(app, "pgd");
    const res = await request(app)
      .post("/api/store/commit")
      .set("Cookie", pgd.cookie)
      .set("X-Store", "store2")
      .set("Idempotency-Key", "k-store2-1")
      .send(NEW_SUPPLIER);
    expect(res.status).toBe(200);
    expect(await store2.supplier.count({ where: { id: "sup_new" } })).toBe(1);
    expect(await main.supplier.count({ where: { id: "sup_new" } })).toBe(0);
    // Remembered in Pagedangan's database, where its staff row is the copy.
    expect(await store2.idempotencyKey.count()).toBe(1);
    expect(await main.idempotencyKey.count()).toBe(0);
  });

  it("writes nothing anywhere from a tab loaded for the other store", async () => {
    const app = appWith(TWO);
    const ersen = await signIn(app, "ersen");
    await request(app)
      .post("/api/auth/store")
      .set("Cookie", ersen.cookie)
      .send({ store: "store2" });
    const res = await request(app)
      .post("/api/store/commit")
      .set("Cookie", ersen.cookie)
      .set("X-Store", "main")
      .send(NEW_SUPPLIER);
    expect(res.status).toBe(409);
    expect(await store2.supplier.count({ where: { id: "sup_new" } })).toBe(0);
    expect(await main.supplier.count({ where: { id: "sup_new" } })).toBe(0);
  });
});
