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
    // Ersen: both stores, home Gading Serpong.
    {
      id: "s_ersen",
      username: "ersen",
      role: "OWNER" as const,
      stores: ["main", "store2"],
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
