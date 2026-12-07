/**
 * The app's own sign-in (owner ask 2026-09-18), driven with Supertest against a
 * real database: the forced first change, the account screen, and the
 * `accounts` and `staff` commands.
 *
 * "Initially all will be 'password', then in the first time login need to
 * change their password and Ersen can manage all the password account."
 *
 * Accounts per store (2026-12-04, one database, two stores): a role per store,
 * superadmins manage every account, an admin sees its store's people
 * read-only, and only widatech changes who may approve.
 */

import { Writable } from "node:stream";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  accessOf,
  PrismaClient,
  UNUSABLE_PASSWORD_HASH,
  type StoreKey,
} from "@nusantara/db";
import { INITIAL_PASSWORD } from "@nusantara/domain";
import { createLogger } from "@nusantara/logging";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { hashPassword, verifyPassword } from "../src/auth/credentials.js";
import { createLoginLimiter } from "../src/auth/rateLimit.js";
import { seedAccounts } from "../src/cli/seed-accounts.js";
import { staffCommand } from "../src/cli/upsert-staff.js";
import { grantAccess } from "./access.js";

const URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";

/** What the settled accounts chose for themselves. */
const CHOSEN = "kopi-susu-gula-aren";

let db: PrismaClient;
let app: Express;
let initialHash: string;
let chosenHash: string;

const config = loadConfig({
  NODE_ENV: "test",
  SESSION_COOKIE_INSECURE: "1",
  LOGIN_MAX_ATTEMPTS: "3",
  LOGIN_WINDOW_MS: "60000",
  LOGIN_BASE_DELAY_MS: "1000",
});

const sink = new Writable({
  write(_chunk, _enc, cb) {
    cb();
  },
});

beforeAll(async () => {
  db = new PrismaClient({ datasourceUrl: URL });
  await db.$connect();
  // Two Argon2 runs for the whole file, not two per test.
  [initialHash, chosenHash] = await Promise.all([
    hashPassword(INITIAL_PASSWORD),
    hashPassword(CHOSEN),
  ]);
});

afterAll(async () => {
  await db.$disconnect();
});

/**
 * The shop's people as the owner mapped them (2026-12-04): Ersen and
 * Widatech superadmins of both stores with finance and approvals; Dina a
 * Gading Serpong admin with finance; Hardi and Ririn Gading Serpong admins
 * with neither (Ririn still on the initial password); Alex a Pagedangan
 * admin. The chat agent is a service account with no store.
 */
beforeEach(async () => {
  const tables = await db.$queryRaw<{ t: string }[]>`
    SELECT quote_ident(tablename) AS t FROM pg_tables
     WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await db.$executeRawUnsafe(
    `TRUNCATE TABLE ${tables.map((r) => r.t).join(", ")} RESTART IDENTITY CASCADE`,
  );
  const now = new Date();
  const row = (
    id: string,
    username: string,
    name: string,
    passwordHash: string,
    mustChangePassword: boolean,
  ) => ({
    id,
    username,
    name,
    // The legacy columns, never read (StaffStore below is what counts).
    role: "STAFF" as const,
    canApprove: false,
    active: true,
    passwordHash,
    mustChangePassword,
    createdAt: now,
  });
  await db.staff.createMany({
    data: [
      row("s_ersen", "ersen", "Ersen", chosenHash, false),
      row("s_widatech", "widatech", "Widatech", chosenHash, false),
      row("s_dina", "dina", "Dina", chosenHash, false),
      row("s_hardi", "hardi", "Hardi", chosenHash, false),
      row("s_ririn", "ririn", "Ririn", initialHash, true),
      row("s_alex", "alex", "Alex", chosenHash, false),
      // A service account: listed nowhere, resettable by nobody, no store.
      {
        ...row(
          "staff_agent",
          "agent",
          "Agen WhatsApp",
          UNUSABLE_PASSWORD_HASH,
          false,
        ),
        active: false,
      },
    ],
  });
  const both = { canApprove: true, canViewFinance: true };
  for (const store of ["main", "store2"] as const) {
    await grantAccess(db, "s_ersen", store, "SUPERADMIN", both);
    await grantAccess(db, "s_widatech", store, "SUPERADMIN", both);
  }
  await grantAccess(db, "s_dina", "main", "ADMIN", { canViewFinance: true });
  await grantAccess(db, "s_hardi", "main", "ADMIN");
  await grantAccess(db, "s_ririn", "main", "ADMIN");
  await grantAccess(db, "s_alex", "store2", "ADMIN");

  app = createApp({
    db,
    config,
    logger: createLogger({ app: "api", env: "test", destination: sink }),
    limiter: createLoginLimiter(config.login, () => Date.now()),
  });
});

async function login(username: string, password = CHOSEN): Promise<string> {
  const res = await request(app)
    .post("/api/auth/login")
    .send({ username, password });
  expect(res.status).toBe(200);
  return (res.headers["set-cookie"] as unknown as string[])[0]!;
}

/** Signed in, and moved to Pagedangan. */
async function loginIn(store: StoreKey, username: string): Promise<string> {
  const cookie = await login(username);
  if (store !== "main") {
    const sw = await request(app)
      .post("/api/auth/store")
      .set("Cookie", cookie)
      .send({ store });
    expect(sw.status).toBe(200);
  }
  return cookie;
}

/** `[store, role, canApprove, canViewFinance]` per row, in store order. */
async function rowsOf(staffId: string) {
  return (await accessOf(db, staffId)).map((a) => [
    a.store,
    a.role,
    a.canApprove,
    a.canViewFinance,
  ]);
}

const usernames = (body: { accounts: Array<{ username: string }> }) =>
  body.accounts.map((a) => a.username).sort();

describe("the first sign-in", () => {
  it("lets an account on the initial password in, and says it must change", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .send({ username: "ririn", password: INITIAL_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.staff).toMatchObject({
      username: "ririn",
      mustChangePassword: true,
    });
  });

  it("answers every business route with GANTI_SANDI until it has", async () => {
    const cookie = await login("ririn", INITIAL_PASSWORD);
    for (const path of ["/api/store", "/api/inbox", "/api/staff"]) {
      const res = await request(app).get(path).set("Cookie", cookie);
      expect(res.status, path).toBe(403);
      expect(res.body.error.code, path).toBe("GANTI_SANDI");
    }
    // Who am I still works — it is how the SPA knows which screen to show.
    const me = await request(app).get("/api/auth/me").set("Cookie", cookie);
    expect(me.status).toBe(200);
    expect(me.body.staff.mustChangePassword).toBe(true);
  });

  it("refuses the wrong current password, as a validation error not a sign-out", async () => {
    const cookie = await login("ririn", INITIAL_PASSWORD);
    const res = await request(app)
      .post("/api/auth/password")
      .set("Cookie", cookie)
      .send({ currentPassword: "tebakan", newPassword: CHOSEN });
    expect(res.status).toBe(400);
    expect(res.body.error.field).toBe("currentPassword");
    const audit = await db.auditLog.findMany({
      where: { action: "LOGIN_GAGAL", field: "passwordHash" },
    });
    expect(audit).toHaveLength(1);
  });

  it.each([
    ["the initial password again", "PASSWORD"],
    ["something too short", "kopi"],
    ["the username inside it", "ririn-2026-ok"],
    ["a blocklisted favourite", "bismillah123"],
  ])("refuses %s", async (_label, newPassword) => {
    const cookie = await login("ririn", INITIAL_PASSWORD);
    const res = await request(app)
      .post("/api/auth/password")
      .set("Cookie", cookie)
      .send({ currentPassword: INITIAL_PASSWORD, newPassword });
    expect(res.status).toBe(400);
    expect(res.body.error.field).toBe("newPassword");
  });

  it("changes it, rotates the session and signs every other device out", async () => {
    const here = await login("ririn", INITIAL_PASSWORD);
    const elsewhere = await login("ririn", INITIAL_PASSWORD);

    const res = await request(app)
      .post("/api/auth/password")
      .set("Cookie", here)
      .send({ currentPassword: INITIAL_PASSWORD, newPassword: CHOSEN });
    expect(res.status).toBe(200);
    expect(res.body.staff.mustChangePassword).toBe(false);
    expect(JSON.stringify(res.body)).not.toContain("argon2");

    const rotated = (res.headers["set-cookie"] as unknown as string[])[0]!;
    expect(rotated).not.toBe(here);

    // Both old cookies are dead; the new one reaches the business routes.
    for (const old of [here, elsewhere]) {
      expect(
        (await request(app).get("/api/auth/me").set("Cookie", old)).status,
      ).toBe(401);
    }
    expect(
      (await request(app).get("/api/inbox").set("Cookie", rotated)).status,
    ).toBe(200);

    // The new password signs in; the shared one no longer does.
    await login("ririn", CHOSEN);
    const shared = await request(app)
      .post("/api/auth/login")
      .send({ username: "ririn", password: INITIAL_PASSWORD });
    expect(shared.status).toBe(401);

    const audit = await db.auditLog.findMany({
      where: { action: "UPDATE", field: "passwordHash", entityId: "s_ririn" },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.before).toBeNull();
    expect(audit[0]!.after).toBeNull();
  });

  it("never remembers a password in the idempotency table", async () => {
    const cookie = await login("ririn", INITIAL_PASSWORD);
    await request(app)
      .post("/api/auth/password")
      .set("Cookie", cookie)
      .set("Idempotency-Key", "dobel-klik")
      .send({ currentPassword: INITIAL_PASSWORD, newPassword: CHOSEN });
    expect(await db.idempotencyKey.count()).toBe(0);
  });
});

describe("signing in", () => {
  it("audits a success, not just a failure", async () => {
    await login("hardi");
    const rows = await db.auditLog.findMany({ where: { action: "LOGIN" } });
    expect(rows.map((r) => r.entityId)).toEqual(["s_hardi"]);
  });

  it("forgives the capital a phone keyboard puts on the first letter", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .send({ username: "Hardi ", password: CHOSEN });
    expect(res.status).toBe(200);
    expect(res.body.staff.username).toBe("hardi");
  });
});

describe("the account screen, per store", () => {
  it("shows an admin its store's people, read-only", async () => {
    const hardi = await login("hardi");
    const res = await request(app).get("/api/staff").set("Cookie", hardi);
    expect(res.status).toBe(200);
    expect(usernames(res.body)).toEqual([
      "dina",
      "ersen",
      "hardi",
      "ririn",
      "widatech",
    ]);
    expect(JSON.stringify(res.body)).not.toContain("argon2");
    expect(JSON.stringify(res.body)).not.toContain("canViewAudit");
    const by = new Map(
      (res.body.accounts as Array<{ username: string }>).map((a) => [
        a.username,
        a,
      ]),
    );
    expect(by.get("ersen")).toMatchObject({
      id: "s_ersen",
      name: "Ersen",
      active: true,
      hasPassword: true,
      role: "SUPERADMIN",
      canApprove: true,
      canViewFinance: true,
      stores: ["main", "store2"],
    });
    expect(by.get("dina")).toMatchObject({
      role: "ADMIN",
      canApprove: false,
      canViewFinance: true,
      stores: ["main"],
    });

    const writes = [
      request(app)
        .post("/api/staff")
        .send({ username: "baru", name: "Baru", role: "ADMIN" }),
      request(app).patch("/api/staff/s_ririn").send({ name: "Ririn Dua" }),
      request(app)
        .put("/api/staff/s_ririn/access")
        .send({ role: "ADMIN", canApprove: false, canViewFinance: true }),
      request(app).delete("/api/staff/s_ririn/access"),
      request(app).post("/api/staff/s_ririn/reset-password"),
    ];
    for (const w of writes) {
      const r = await w.set("Cookie", hardi);
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe("AKSES_DITOLAK");
    }
    expect(await db.staff.count({ where: { username: "baru" } })).toBe(0);
    expect(await rowsOf("s_ririn")).toEqual([["main", "ADMIN", false, false]]);
  });

  it("shows Pagedangan's people in Pagedangan", async () => {
    await db.staff.create({
      data: {
        id: "s_yopi",
        username: "yopi",
        name: "Yopi",
        role: "STAFF",
        canApprove: false,
        active: true,
        passwordHash: initialHash,
        mustChangePassword: true,
        createdAt: new Date(),
      },
    });
    await grantAccess(db, "s_yopi", "store2", "ADMIN");
    const ersen = await loginIn("store2", "ersen");
    const res = await request(app).get("/api/staff").set("Cookie", ersen);
    expect(res.status).toBe(200);
    expect(usernames(res.body)).toEqual(["alex", "ersen", "widatech", "yopi"]);
    const alex = (
      res.body.accounts as Array<{ username: string; stores: string[] }>
    ).find((a) => a.username === "alex");
    expect(alex).toMatchObject({ role: "ADMIN", stores: ["store2"] });

    // And Alex sees the same list in his store, and nobody from the other.
    const own = await request(app)
      .get("/api/staff")
      .set("Cookie", await login("alex"));
    expect(usernames(own.body)).toEqual(["alex", "ersen", "widatech", "yopi"]);
  });

  it("lets a superadmin add a Pagedangan admin on the initial password", async () => {
    const ersen = await loginIn("store2", "ersen");
    const res = await request(app)
      .post("/api/staff")
      .set("Cookie", ersen)
      .send({ username: "Yopi", name: "Yopi", role: "ADMIN" });
    expect(res.status).toBe(201);
    expect(res.body.account).toMatchObject({
      username: "yopi",
      name: "Yopi",
      role: "ADMIN",
      canApprove: false,
      canViewFinance: false,
      stores: ["store2"],
      mustChangePassword: true,
      hasPassword: true,
    });
    const yopi = await db.staff.findUniqueOrThrow({
      where: { username: "yopi" },
    });
    expect(yopi.mustChangePassword).toBe(true);
    expect(await verifyPassword(yopi.passwordHash, INITIAL_PASSWORD)).toBe(
      true,
    );
    expect(await rowsOf(yopi.id)).toEqual([["store2", "ADMIN", false, false]]);
    // The old columns follow, for a rollback.
    expect(yopi).toMatchObject({
      role: "STAFF",
      homeStore: "store2",
      stores: ["store2"],
      canManageStores: false,
    });
    const audit = await db.auditLog.findMany({
      where: { entity: "StaffStore", entityId: `${yopi.id}:store2` },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      storeId: "store2",
      staffId: "s_ersen",
      action: "CREATE",
    });

    // She signs in, in Pagedangan, and must choose her own password.
    const first = await request(app)
      .post("/api/auth/login")
      .send({ username: "yopi", password: INITIAL_PASSWORD });
    expect(first.status).toBe(200);
    expect(first.body.staff).toMatchObject({
      mustChangePassword: true,
      role: "ADMIN",
      store: { key: "store2" },
    });

    const again = await request(app)
      .post("/api/staff")
      .set("Cookie", ersen)
      .send({ username: "yopi", name: "Yopi Dua", role: "ADMIN" });
    expect(again.status).toBe(409);

    const service = await request(app)
      .post("/api/staff")
      .set("Cookie", ersen)
      .send({ username: "agent", name: "Bukan Agen", role: "ADMIN" });
    expect(service.status).toBe(400);

    const bad = await request(app)
      .post("/api/staff")
      .set("Cookie", ersen)
      .send({ username: "a b", name: "Spasi", role: "ADMIN" });
    expect(bad.status).toBe(400);
    expect(bad.body.error.field).toBe("username");

    const oldRole = await request(app)
      .post("/api/staff")
      .set("Cookie", ersen)
      .send({ username: "lama", name: "Lama", role: "STAFF" });
    expect(oldRole.status).toBe(400);
    expect(oldRole.body.error.field).toBe("role");
  });

  it("makes a superadmin a superadmin in every store", async () => {
    const ersen = await login("ersen");
    const res = await request(app)
      .put("/api/staff/s_dina/access")
      .set("Cookie", ersen)
      .send({ role: "SUPERADMIN", canApprove: false, canViewFinance: true });
    expect(res.status).toBe(200);
    expect(res.body.account).toMatchObject({
      role: "SUPERADMIN",
      stores: ["main", "store2"],
    });
    expect(await rowsOf("s_dina")).toEqual([
      ["main", "SUPERADMIN", false, true],
      ["store2", "SUPERADMIN", false, true],
    ]);
    const audit = await db.auditLog.findMany({
      where: { entity: "StaffStore", entityId: { startsWith: "s_dina:" } },
      orderBy: { entityId: "asc" },
    });
    expect(
      audit.map((a) => [a.storeId, a.entityId, a.action, a.field]),
    ).toEqual([
      ["main", "s_dina:main", "UPDATE", "role"],
      ["store2", "s_dina:store2", "CREATE", null],
    ]);

    // A new superadmin from the create form, too.
    const made = await request(app)
      .post("/api/staff")
      .set("Cookie", ersen)
      .send({ username: "mila", name: "Mila", role: "SUPERADMIN" });
    expect(made.status).toBe(201);
    expect(await rowsOf(made.body.account.id as string)).toEqual([
      ["main", "SUPERADMIN", false, false],
      ["store2", "SUPERADMIN", false, false],
    ]);
  });

  it("adds an existing account to this store, and switches finance per store", async () => {
    const ersen = await loginIn("store2", "ersen");
    const added = await request(app)
      .put("/api/staff/s_ririn/access")
      .set("Cookie", ersen)
      .send({ role: "ADMIN", canApprove: false, canViewFinance: false });
    expect(added.status).toBe(200);
    expect(await rowsOf("s_ririn")).toEqual([
      ["main", "ADMIN", false, false],
      ["store2", "ADMIN", false, false],
    ]);

    const finance = await request(app)
      .put("/api/staff/s_alex/access")
      .set("Cookie", ersen)
      .send({ role: "ADMIN", canApprove: false, canViewFinance: true });
    expect(finance.status).toBe(200);
    expect(finance.body.account).toMatchObject({ canViewFinance: true });
    expect(await rowsOf("s_alex")).toEqual([["store2", "ADMIN", false, true]]);
    const audit = await db.auditLog.findMany({
      where: { entity: "StaffStore", entityId: "s_alex:store2" },
    });
    expect(audit.map((a) => [a.field, a.before, a.after])).toEqual([
      ["canViewFinance", "false", "true"],
    ]);
    // Dina's Gading Serpong finance is hers alone, untouched.
    expect(await rowsOf("s_dina")).toEqual([["main", "ADMIN", false, true]]);

    const ghost = await request(app)
      .put("/api/staff/staff_agent/access")
      .set("Cookie", ersen)
      .send({ role: "ADMIN", canApprove: false, canViewFinance: false });
    expect(ghost.status).toBe(404);
  });

  it("lets only widatech change who may approve", async () => {
    const ersen = await login("ersen");
    const refused = await request(app)
      .put("/api/staff/s_dina/access")
      .set("Cookie", ersen)
      .send({ role: "ADMIN", canApprove: true, canViewFinance: true });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatchObject({
      code: "AKSES_DITOLAK",
      field: "canApprove",
    });
    const createRefused = await request(app)
      .post("/api/staff")
      .set("Cookie", ersen)
      .send({
        username: "approver",
        name: "Approver",
        role: "ADMIN",
        canApprove: true,
      });
    expect(createRefused.status).toBe(403);
    expect(await db.staff.count({ where: { username: "approver" } })).toBe(0);
    // Nor take it away.
    const revoke = await request(app)
      .put("/api/staff/s_widatech/access")
      .set("Cookie", ersen)
      .send({ role: "SUPERADMIN", canApprove: false, canViewFinance: true });
    expect(revoke.status).toBe(403);

    const widatech = await login("widatech");
    const granted = await request(app)
      .put("/api/staff/s_dina/access")
      .set("Cookie", widatech)
      .send({ role: "ADMIN", canApprove: true, canViewFinance: true });
    expect(granted.status).toBe(200);
    expect(granted.body.account.canApprove).toBe(true);
    const audit = await db.auditLog.findFirst({
      where: {
        entity: "StaffStore",
        entityId: "s_dina:main",
        field: "canApprove",
      },
    });
    expect(audit).toMatchObject({
      staffId: "s_widatech",
      before: "false",
      after: "true",
    });

    // Promoting Dina would carry her approval into Pagedangan: widatech's call.
    const promote = await request(app)
      .put("/api/staff/s_dina/access")
      .set("Cookie", ersen)
      .send({ role: "SUPERADMIN", canApprove: true, canViewFinance: true });
    expect(promote.status).toBe(403);
    expect(await rowsOf("s_dina")).toEqual([["main", "ADMIN", true, true]]);

    // Taking away a store where somebody approves is widatech's call too.
    await grantAccess(db, "s_dina", "store2", "ADMIN");
    const removal = await request(app)
      .delete("/api/staff/s_dina/access")
      .set("Cookie", ersen);
    expect(removal.status).toBe(403);
    expect(await rowsOf("s_dina")).toHaveLength(2);
    const removed = await request(app)
      .delete("/api/staff/s_dina/access")
      .set("Cookie", widatech);
    expect(removed.status).toBe(200);
    expect(await rowsOf("s_dina")).toEqual([["store2", "ADMIN", false, false]]);
  });

  it("refuses to remove a superadmin, an account's last store, or oneself", async () => {
    const ersen = await login("ersen");
    for (const id of ["s_widatech", "s_hardi", "s_ersen"]) {
      const res = await request(app)
        .delete(`/api/staff/${id}/access`)
        .set("Cookie", ersen);
      expect(res.status, id).toBe(400);
      expect(res.body.error.code, id).toBe("VALIDASI");
    }
    expect(await rowsOf("s_hardi")).toEqual([["main", "ADMIN", false, false]]);

    // An admin of two stores leaves one.
    await grantAccess(db, "s_ririn", "store2", "ADMIN");
    const res = await request(app)
      .delete("/api/staff/s_ririn/access")
      .set("Cookie", ersen);
    expect(res.status).toBe(200);
    expect(await rowsOf("s_ririn")).toEqual([
      ["store2", "ADMIN", false, false],
    ]);
    const audit = await db.auditLog.findMany({
      where: { entity: "StaffStore", entityId: "s_ririn:main" },
    });
    expect(audit.map((a) => [a.storeId, a.action])).toEqual([
      ["main", "DELETE"],
    ]);
    // No longer one of this store's people.
    const list = await request(app).get("/api/staff").set("Cookie", ersen);
    expect(usernames(list.body)).not.toContain("ririn");
    const again = await request(app)
      .delete("/api/staff/s_ririn/access")
      .set("Cookie", ersen);
    expect(again.status).toBe(404);
  });

  it("will not let a superadmin demote or deactivate themselves", async () => {
    const ersen = await login("ersen");
    const off = await request(app)
      .patch("/api/staff/s_ersen")
      .set("Cookie", ersen)
      .send({ active: false });
    expect(off.status).toBe(400);
    const demote = await request(app)
      .put("/api/staff/s_ersen/access")
      .set("Cookie", ersen)
      .send({ role: "ADMIN", canApprove: true, canViewFinance: true });
    expect(demote.status).toBe(400);
    expect(await rowsOf("s_ersen")).toEqual([
      ["main", "SUPERADMIN", true, true],
      ["store2", "SUPERADMIN", true, true],
    ]);
  });

  it("renames and deactivates, which ends the person's sessions at once", async () => {
    const owner = await login("ersen");
    const cashier = await login("hardi");

    const renamed = await request(app)
      .patch("/api/staff/s_hardi")
      .set("Cookie", owner)
      .send({ name: "Hardi S." });
    expect(renamed.status).toBe(200);
    expect(renamed.body.account).toMatchObject({
      name: "Hardi S.",
      role: "ADMIN",
    });

    const res = await request(app)
      .patch("/api/staff/s_hardi")
      .set("Cookie", owner)
      .send({ active: false });
    expect(res.status).toBe(200);
    expect(
      (await request(app).get("/api/auth/me").set("Cookie", cashier)).status,
    ).toBe(401);
    expect(
      (
        await request(app)
          .post("/api/auth/login")
          .send({ username: "hardi", password: CHOSEN })
      ).status,
    ).toBe(401);
    const audit = await db.auditLog.findMany({
      where: { action: "ARCHIVE", entityId: "s_hardi" },
    });
    expect(audit).toHaveLength(1);
    // Still one of the store's people, switched off.
    const list = await request(app).get("/api/staff").set("Cookie", owner);
    expect(
      (list.body.accounts as Array<{ username: string; active: boolean }>).find(
        (a) => a.username === "hardi",
      ),
    ).toMatchObject({ active: false });
  });

  it("resets somebody back to the initial password and signs them out", async () => {
    const owner = await login("ersen");
    const cashier = await login("hardi");

    const res = await request(app)
      .post("/api/staff/s_hardi/reset-password")
      .set("Cookie", owner);
    expect(res.status).toBe(200);
    expect(res.body.account.mustChangePassword).toBe(true);

    expect(
      (await request(app).get("/api/auth/me").set("Cookie", cashier)).status,
    ).toBe(401);
    const back = await request(app)
      .post("/api/auth/login")
      .send({ username: "hardi", password: INITIAL_PASSWORD });
    expect(back.body.staff.mustChangePassword).toBe(true);
    const old = await request(app)
      .post("/api/auth/login")
      .send({ username: "hardi", password: CHOSEN });
    expect(old.status).toBe(401);

    const row = await db.staff.findUniqueOrThrow({ where: { id: "s_hardi" } });
    expect(await verifyPassword(row.passwordHash, INITIAL_PASSWORD)).toBe(true);
  });

  it("will not reset its own account, or a service account", async () => {
    const owner = await login("ersen");
    const self = await request(app)
      .post("/api/staff/s_ersen/reset-password")
      .set("Cookie", owner);
    expect(self.status).toBe(400);
    const agent = await request(app)
      .post("/api/staff/staff_agent/reset-password")
      .set("Cookie", owner);
    expect(agent.status).toBe(404);
  });

  it("never gives Hardi finance or approvals by any route but a superadmin's switch", async () => {
    const hardi = await login("hardi");
    const dina = await login("dina");
    const ersen = await login("ersen");
    const asks = { role: "ADMIN", canApprove: true, canViewFinance: true };

    // Himself, and an admin who has finance.
    for (const cookie of [hardi, dina]) {
      const put = await request(app)
        .put("/api/staff/s_hardi/access")
        .set("Cookie", cookie)
        .send(asks);
      expect(put.status).toBe(403);
      const patch = await request(app)
        .patch("/api/staff/s_hardi")
        .set("Cookie", cookie)
        .send({ canViewFinance: true, canApprove: true });
      expect(patch.status).toBe(403);
    }
    // The old fields on the account edit are gone, even for a superadmin.
    const legacy = await request(app)
      .patch("/api/staff/s_hardi")
      .set("Cookie", ersen)
      .send({ canViewFinance: true, canApprove: true, role: "OWNER" });
    expect(legacy.status).toBe(400);
    // Approvals are widatech's, even from a superadmin.
    const approve = await request(app)
      .put("/api/staff/s_hardi/access")
      .set("Cookie", ersen)
      .send(asks);
    expect(approve.status).toBe(403);
    // Added to Pagedangan, renamed, reset: no switch moves.
    await loginIn("store2", "ersen").then((c) =>
      request(app)
        .put("/api/staff/s_hardi/access")
        .set("Cookie", c)
        .send({ role: "ADMIN", canApprove: false, canViewFinance: false })
        .expect(200),
    );
    await request(app)
      .patch("/api/staff/s_hardi")
      .set("Cookie", ersen)
      .send({ name: "Hardi" })
      .expect(200);
    await request(app)
      .post("/api/staff/s_hardi/reset-password")
      .set("Cookie", ersen)
      .expect(200);
    // The commands: the seeder, a password, his role again, approve refused.
    await seedAccounts(db, { owner: "ersen", dryRun: false }, initialHash);
    await staffCommand(db, ["--username", "hardi"], async () => CHOSEN);
    await staffCommand(
      db,
      ["--username", "hardi", "--role", "ADMIN", "--store", "main"],
      async () => CHOSEN,
    );
    await expect(
      staffCommand(
        db,
        [
          "--username",
          "hardi",
          "--role",
          "ADMIN",
          "--store",
          "main",
          "--approve",
          "on",
        ],
        async () => CHOSEN,
      ),
    ).rejects.toThrow(/widatech/);

    expect(await rowsOf("s_hardi")).toEqual([
      ["main", "ADMIN", false, false],
      ["store2", "ADMIN", false, false],
    ]);
  });
});

/**
 * The till's salesperson picker is the store's accounts (2026-12-04), so an
 * open till must hear of every account change that moves it — through the
 * change feed, the way it hears of any other row.
 */
describe("an open till's salesperson picker", () => {
  type Delta = {
    cursor: string;
    rows: { salesmen?: Array<{ id: string; name: string; active: boolean }> };
    removed: { salesmen?: string[] };
  };
  async function since(cookie: string, cursor: string): Promise<Delta> {
    const res = await request(app)
      .get(`/api/store/changes?after=${cursor}`)
      .set("Cookie", cookie);
    expect([res.status, res.body]).toEqual([200, expect.anything()]);
    return res.body as Delta;
  }
  async function cursorOf(cookie: string): Promise<string> {
    return (await since(cookie, "0")).cursor;
  }

  it("hears of a person added, renamed, switched off, or taken out of the store", async () => {
    const gs = await login("ersen");
    const pgd = await loginIn("store2", "widatech");

    // Added to Gading Serpong.
    let at = await cursorOf(gs);
    const made = await request(app)
      .post("/api/staff")
      .set("Cookie", gs)
      .send({ username: "mila", name: "Mila", role: "ADMIN" })
      .expect(201);
    const mila = made.body.account.id as string;
    let delta = await since(gs, at);
    expect(delta.rows.salesmen).toEqual([
      { id: mila, name: "Mila", active: true },
    ]);

    // Renamed.
    at = delta.cursor;
    await request(app)
      .patch("/api/staff/s_hardi")
      .set("Cookie", gs)
      .send({ name: "Hardi S." })
      .expect(200);
    delta = await since(gs, at);
    expect(delta.rows.salesmen).toEqual([
      { id: "s_hardi", name: "Hardi S.", active: true },
    ]);

    // Switched off: gone from the picker.
    at = delta.cursor;
    await request(app)
      .patch("/api/staff/s_hardi")
      .set("Cookie", gs)
      .send({ active: false })
      .expect(200);
    delta = await since(gs, at);
    expect(delta.removed.salesmen).toEqual(["s_hardi"]);

    // Added to Pagedangan, then taken out of it again.
    at = await cursorOf(pgd);
    await request(app)
      .put("/api/staff/s_ririn/access")
      .set("Cookie", pgd)
      .send({ role: "ADMIN", canApprove: false, canViewFinance: false })
      .expect(200);
    delta = await since(pgd, at);
    expect(delta.rows.salesmen).toEqual([
      { id: "s_ririn", name: "Ririn", active: true },
    ]);
    at = delta.cursor;
    await request(app)
      .delete("/api/staff/s_ririn/access")
      .set("Cookie", pgd)
      .expect(200);
    delta = await since(pgd, at);
    expect(delta.removed.salesmen).toEqual(["s_ririn"]);

    // Made a superadmin from Gading Serpong: Pagedangan's till hears too.
    at = await cursorOf(pgd);
    await request(app)
      .put(`/api/staff/${mila}/access`)
      .set("Cookie", gs)
      .send({ role: "SUPERADMIN", canApprove: false, canViewFinance: false })
      .expect(200);
    delta = await since(pgd, at);
    expect(delta.rows.salesmen).toEqual([
      { id: mila, name: "Mila", active: true },
    ]);
  });
});

describe("the staff command", () => {
  const stdin = (pw: string) => async () => pw;

  it("lists and sets access from the staff command", async () => {
    const made = await staffCommand(
      db,
      [
        "--username",
        "yopi",
        "--name",
        "Yopi",
        "--role",
        "ADMIN",
        "--store",
        "store2",
        "--initial",
      ],
      stdin("unused"),
    );
    expect(made.join("\n")).toMatch(/dibuat: yopi/);
    const yopi = await db.staff.findUniqueOrThrow({
      where: { username: "yopi" },
    });
    expect(yopi.mustChangePassword).toBe(true);
    expect(await verifyPassword(yopi.passwordHash, INITIAL_PASSWORD)).toBe(
      true,
    );
    expect(await rowsOf(yopi.id)).toEqual([["store2", "ADMIN", false, false]]);
    const audit = await db.auditLog.findMany({
      where: { entity: "StaffStore", entityId: `${yopi.id}:store2` },
    });
    expect(audit.map((a) => [a.storeId, a.staffId, a.action])).toEqual([
      ["store2", null, "CREATE"],
    ]);

    const list = (await staffCommand(db, ["--list"], stdin("x"))).join("\n");
    expect(list).toContain("yopi  store2  ADMIN  off  off");
    expect(list).toContain("ersen  main  SUPERADMIN  on  on");
    expect(list).toContain("ersen  store2  SUPERADMIN  on  on");
    expect(list).toContain("dina  main  ADMIN  on  off");
    expect(list).not.toContain("agent");

    // Promoted: a superadmin row in every store, the new one taking the
    // switches she has (finance — setStoreAccess's rule for new rows).
    await staffCommand(
      db,
      ["--username", "dina", "--role", "SUPERADMIN", "--store", "main"],
      stdin(CHOSEN),
    );
    expect(await rowsOf("s_dina")).toEqual([
      ["main", "SUPERADMIN", false, true],
      ["store2", "SUPERADMIN", false, true],
    ]);
    // Finance switched off in one store; the other keeps hers.
    await staffCommand(
      db,
      [
        "--username",
        "dina",
        "--role",
        "SUPERADMIN",
        "--store",
        "store2",
        "--finance",
        "off",
      ],
      stdin(CHOSEN),
    );
    expect(await rowsOf("s_dina")).toEqual([
      ["main", "SUPERADMIN", false, true],
      ["store2", "SUPERADMIN", false, false],
    ]);
    // A password alone leaves the access as it is.
    await staffCommand(db, ["--username", "dina"], stdin("teh-manis-hangat"));
    const dina = await db.staff.findUniqueOrThrow({ where: { id: "s_dina" } });
    expect(await verifyPassword(dina.passwordHash, "teh-manis-hangat")).toBe(
      true,
    );
    expect(await rowsOf("s_dina")).toHaveLength(2);
  });

  it("refuses what the command no longer does, or may not do", async () => {
    const refusals: Array<[string[], RegExp]> = [
      [["--username", "baru", "--role", "ADMIN", "--initial"], /--store/],
      [["--username", "baru", "--initial"], /--role/],
      [["--username", "baru", "--role", "OWNER", "--initial"], /--role/],
      [["--username", "ersen", "--stores", "main,store2"], /--stores/],
      [["--username", "ersen", "--manage-stores", "on"], /--manage-stores/],
      [["--username", "ersen", "--home", "main"], /--home/],
      [["--username", "agent", "--initial"], /akun sistem/],
      [
        [
          "--username",
          "baru",
          "--role",
          "ADMIN",
          "--store",
          "toko3",
          "--initial",
        ],
        /--store/,
      ],
      [
        [
          "--username",
          "baru",
          "--role",
          "ADMIN",
          "--store",
          "main",
          "--approve",
          "on",
          "--initial",
        ],
        /widatech/,
      ],
    ];
    for (const [argv, message] of refusals) {
      await expect(
        staffCommand(db, argv, async () => CHOSEN),
        argv.join(" "),
      ).rejects.toThrow(message);
    }
    expect(await db.staff.count({ where: { username: "baru" } })).toBe(0);

    // Promoting Dina would carry the approval widatech gave her in Gading
    // Serpong into Pagedangan: refused, nothing written.
    await grantAccess(db, "s_dina", "main", "ADMIN", {
      canApprove: true,
      canViewFinance: true,
    });
    await expect(
      staffCommand(
        db,
        ["--username", "dina", "--role", "SUPERADMIN"],
        async () => "teh-manis-hangat",
      ),
    ).rejects.toThrow(/widatech/);
    expect(await rowsOf("s_dina")).toEqual([["main", "ADMIN", true, true]]);
    const dina = await db.staff.findUniqueOrThrow({ where: { id: "s_dina" } });
    expect(await verifyPassword(dina.passwordHash, CHOSEN)).toBe(true);

    // widatech's own approval is the one the terminal may switch on.
    await db.staffStore.updateMany({
      where: { staffId: "s_widatech" },
      data: { canApprove: false },
    });
    await staffCommand(
      db,
      ["--username", "widatech", "--role", "SUPERADMIN", "--approve", "on"],
      async () => CHOSEN,
    );
    expect(await rowsOf("s_widatech")).toEqual([
      ["main", "SUPERADMIN", true, true],
      ["store2", "SUPERADMIN", false, true],
    ]);
  });

  it("creates Yopi and Alex in one command each", async () => {
    await db.staffStore.deleteMany({ where: { staffId: "s_alex" } });
    await db.staff.delete({ where: { id: "s_alex" } });
    for (const [username, name] of [
      ["yopi", "Yopi"],
      ["alex", "Alex"],
    ] as const) {
      await staffCommand(
        db,
        [
          "--username",
          username,
          "--name",
          name,
          "--role",
          "ADMIN",
          "--store",
          "store2",
          "--initial",
        ],
        async () => "unused",
      );
    }
    for (const username of ["yopi", "alex"]) {
      const res = await request(app)
        .post("/api/auth/login")
        .send({ username, password: INITIAL_PASSWORD });
      expect(res.status, username).toBe(200);
      expect(res.body.staff, username).toMatchObject({
        role: "ADMIN",
        canApprove: false,
        canViewFinance: false,
        mustChangePassword: true,
        store: { key: "store2" },
      });
    }
  });
});

describe("the accounts seeder", () => {
  beforeEach(async () => {
    const now = new Date();
    await db.salesperson.createMany({
      data: [
        {
          id: "sp-1",
          name: "Ersen",
          active: true,
          sortOrder: 1,
          createdAt: now,
        },
        {
          id: "sp-2",
          name: "Mila",
          active: true,
          sortOrder: 2,
          createdAt: now,
        },
        {
          id: "sp-3",
          name: "Rini",
          active: true,
          sortOrder: 3,
          createdAt: now,
        },
        {
          id: "sp-4",
          name: "Rizal",
          active: false,
          sortOrder: 4,
          createdAt: now,
        },
      ],
    });
    // A seeded human with the placeholder and no store, the way an old seed
    // left one.
    await db.staff.create({
      data: {
        id: "s_ayu",
        username: "ayu",
        name: "Ayu",
        role: "STAFF",
        canApprove: false,
        active: true,
        passwordHash: UNUSABLE_PASSWORD_HASH,
        createdAt: new Date(),
      },
    });
  });

  it("gives every active salesperson a Gading Serpong login, opens the locked ones, and names the owner superadmin", async () => {
    const lines = await seedAccounts(
      db,
      { owner: "rini", dryRun: false },
      initialHash,
    );
    const by = new Map(lines.map((l) => [l.username, l]));

    // Ersen already has an account of the same name; Rizal is inactive.
    expect(by.get("mila")).toMatchObject({ action: "dibuat", role: "ADMIN" });
    expect(by.get("rini")).toMatchObject({
      action: "dibuat",
      role: "SUPERADMIN",
    });
    expect(by.has("rizal")).toBe(false);
    expect(by.get("ayu")?.action).toBe("diberi kata sandi awal");
    expect(by.get("ersen")).toMatchObject({
      action: "tetap",
      role: "SUPERADMIN",
    });
    expect(by.has("agent")).toBe(false);

    const mila = await db.staff.findUniqueOrThrow({
      where: { username: "mila" },
    });
    expect(mila.mustChangePassword).toBe(true);
    expect(await rowsOf(mila.id)).toEqual([["main", "ADMIN", false, false]]);
    // The owner gets every store and the money; approvals stay widatech's
    // to give.
    const rini = await db.staff.findUniqueOrThrow({
      where: { username: "rini" },
    });
    expect(await rowsOf(rini.id)).toEqual([
      ["main", "SUPERADMIN", false, true],
      ["store2", "SUPERADMIN", false, true],
    ]);
    const ayu = await db.staff.findUniqueOrThrow({
      where: { username: "ayu" },
    });
    expect(await verifyPassword(ayu.passwordHash, INITIAL_PASSWORD)).toBe(true);
    expect(await rowsOf("s_ayu")).toEqual([["main", "ADMIN", false, false]]);

    // The service account and the chosen passwords were not touched.
    const agent = await db.staff.findUniqueOrThrow({
      where: { username: "agent" },
    });
    expect(agent.passwordHash).toBe(UNUSABLE_PASSWORD_HASH);
    expect(await rowsOf("staff_agent")).toEqual([]);
    const ersen = await db.staff.findUniqueOrThrow({
      where: { username: "ersen" },
    });
    expect(await verifyPassword(ersen.passwordHash, CHOSEN)).toBe(true);

    // Mila can sign in, in Gading Serpong.
    const res = await request(app)
      .post("/api/auth/login")
      .send({ username: "mila", password: INITIAL_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.staff.store.key).toBe("main");
  });

  it("promotes an existing admin named as the owner, keeping what widatech gave", async () => {
    await grantAccess(db, "s_dina", "main", "ADMIN", {
      canApprove: true,
      canViewFinance: true,
    });
    const lines = await seedAccounts(
      db,
      { owner: "dina", dryRun: false },
      initialHash,
    );
    expect(lines.find((l) => l.username === "dina")).toMatchObject({
      action: "dijadikan superadmin",
      role: "SUPERADMIN",
    });
    expect(await rowsOf("s_dina")).toEqual([
      ["main", "SUPERADMIN", true, true],
      ["store2", "SUPERADMIN", false, true],
    ]);
  });

  it("changes nothing the second time", async () => {
    await seedAccounts(db, { owner: "rini", dryRun: false }, initialHash);
    const again = await seedAccounts(
      db,
      { owner: "rini", dryRun: false },
      initialHash,
    );
    expect(again.every((l) => l.action === "tetap")).toBe(true);
  });

  it("writes nothing on a dry run", async () => {
    const before = await db.staff.count();
    const rows = await db.staffStore.count();
    const lines = await seedAccounts(
      db,
      { owner: "rini", dryRun: true },
      initialHash,
    );
    expect(lines.some((l) => l.action === "dibuat")).toBe(true);
    expect(await db.staff.count()).toBe(before);
    expect(await db.staffStore.count()).toBe(rows);
  });
});
