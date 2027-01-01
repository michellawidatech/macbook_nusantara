/**
 * Installer 6's rollback guard (docs/stores.md, "Rolling back"): a release
 * from before one database ignores `storeId` and roles, so once Pagedangan
 * lives in the one database it would show Pagedangan's stock in Gading
 * Serpong — and a serial, code or phone held by both stores would make its
 * `findUnique` pick either store's row.
 *
 * The installer asks `nusantara_pos_prod` one question, written on ONE line of
 * `deploy/macmini/ops/nusantara-deploy` (`ONE_DATABASE_IN_USE_SQL`). This reads
 * that very line and asks it of a real, migrated database
 * (TEST_DATABASE_URL), so the query the Mac mini runs is the query tested.
 * The installer's plumbing around it is rehearsed in a scratch directory
 * (Task 13 report).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "pg";

const TEST_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";

const INSTALLER = fileURLToPath(
  new URL("../../../deploy/macmini/ops/nusantara-deploy", import.meta.url),
);

/** The query, exactly as the installer hands it to psql. */
function guardQuery(): string {
  const lines = readFileSync(INSTALLER, "utf8")
    .split("\n")
    .filter((l) => l.startsWith("ONE_DATABASE_IN_USE_SQL="));
  expect(lines).toHaveLength(1);
  const m = /^ONE_DATABASE_IN_USE_SQL="(.*)"$/.exec(lines[0] ?? "");
  if (m?.[1] === undefined)
    throw new Error("ONE_DATABASE_IN_USE_SQL is not one double-quoted line");
  // zsh double quotes: \" is a quote, and nothing else may be special.
  expect(m[1]).not.toMatch(/[$`]/);
  return m[1].replace(/\\"/g, '"');
}

let owner: Client;

/** What `psql -tA -c "$ONE_DATABASE_IN_USE_SQL"` would print. */
async function answer(): Promise<string> {
  const { rows } = await owner.query<Record<string, unknown>>(guardQuery());
  expect(rows).toHaveLength(1);
  return String(Object.values(rows[0] ?? {})[0]);
}

beforeAll(async () => {
  owner = new Client({ connectionString: TEST_URL });
  await owner.connect();
});

afterAll(async () => {
  await owner.end();
});

beforeEach(async () => {
  const { rows } = await owner.query<{ t: string }>(
    `SELECT quote_ident(tablename) AS t FROM pg_tables
      WHERE schemaname='public' AND tablename <> '_prisma_migrations'`,
  );
  await owner.query(
    `TRUNCATE TABLE ${rows.map((r) => r.t).join(", ")} RESTART IDENTITY CASCADE`,
  );
  // Gading Serpong as it is on the day of the release: a warehouse, a
  // customer, and a superadmin whose backfilled rows name BOTH stores.
  await owner.query(
    `INSERT INTO "Location" (id, code, name, kind, active, "sortOrder")
     VALUES ('rg_loc_gs','TOKO-1','Toko Utama','TOKO',true,1)`,
  );
  await owner.query(
    `INSERT INTO "Customer" (id, name, phone, "createdAt")
     VALUES ('rg_cust_gs','Budi','628111000111',now())`,
  );
  await staff("ersen");
  await owner.query(
    `INSERT INTO "StaffStore" ("staffId", store, role, "canApprove", "canViewFinance")
     VALUES ('rg_ersen','main','SUPERADMIN',true,true),
            ('rg_ersen','store2','SUPERADMIN',true,true)`,
  );
}, 60_000);

async function staff(username: string): Promise<void> {
  await owner.query(
    `INSERT INTO "Staff" (id, username, name, role, "canApprove", "canViewFinance",
                          active, "passwordHash", "createdAt")
     VALUES ($1,$2,$2,'STAFF',false,false,true,'x',now())`,
    [`rg_${username}`, username],
  );
}

describe("installer 6's question: is Pagedangan in the one database?", () => {
  it("lets a rollback through while everything is Gading Serpong's", async () => {
    // A superadmin's Pagedangan row is not Pagedangan living here: every
    // superadmin has one from the backfill.
    expect(await answer()).toBe("0");
  });

  it("refuses once Pagedangan has a warehouse", async () => {
    await owner.query(
      `INSERT INTO "Location" (id, code, name, kind, active, "sortOrder", "storeId")
       VALUES ('rg_loc_pgd','TOKO-1','Toko Pagedangan','TOKO',true,1,'store2')`,
    );
    expect(await answer()).toBe("1");
  });

  it("refuses once Pagedangan has an admin", async () => {
    await staff("yopi");
    await owner.query(
      `INSERT INTO "StaffStore" ("staffId", store, role) VALUES ('rg_yopi','store2','ADMIN')`,
    );
    expect(await answer()).toBe("1");
  });

  it("refuses once a phone (or a serial, or a code) is held by both stores", async () => {
    // The release before this one finds a customer by phone with findUnique;
    // with the same phone in each store it would pick either.
    await owner.query(
      `INSERT INTO "Customer" (id, name, phone, "createdAt", "storeId")
       VALUES ('rg_cust_pgd','Budi','628111000111',now(),'store2')`,
    );
    expect(await answer()).toBe("1");
  });
});
