/**
 * One database, two stores (docs/superpowers/specs/2026-12-04-one-database-stores-design.md):
 * what the database itself holds — every store table carries its store and
 * cannot lose it, Pagedangan's documents are numbered with their mark and
 * cannot carry Gading Serpong's, a variant stays in its product's store, and
 * clearing Activity clears one store.
 *
 * Runs against a real, migrated database (TEST_DATABASE_URL), as the owner
 * and as the app and agent roles (packages/db/prisma/roles.sql).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "pg";
import { PrismaClient } from "../src/client.js";
import { nextDocCode } from "../src/docCodes.js";
import { storeModels } from "../src/storeOwnership.js";

const URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";

function as(user: string): string {
  const u = new globalThis.URL(URL);
  u.username = user;
  u.password = "";
  return u.toString();
}

let owner: Client;
let app: Client;
let agent: Client;
let db: PrismaClient;

beforeAll(async () => {
  db = new PrismaClient({ datasourceUrl: URL });
  owner = new Client({ connectionString: URL });
  app = new Client({ connectionString: as("nusantara_app") });
  agent = new Client({ connectionString: as("nusantara_agent") });
  await Promise.all([owner.connect(), app.connect(), agent.connect()]);
});

afterAll(async () => {
  await Promise.all([owner.end(), app.end(), agent.end(), db.$disconnect()]);
});

const LOC = "od_loc";
const LOC2 = "od_loc2";
const STAFF = "od_staff";
const CAT = "od_cat";

beforeEach(async () => {
  const { rows } = await owner.query<{ t: string }>(
    `SELECT quote_ident(tablename) AS t FROM pg_tables
      WHERE schemaname='public' AND tablename <> '_prisma_migrations'`,
  );
  await owner.query(
    `TRUNCATE TABLE ${rows.map((r) => r.t).join(", ")} RESTART IDENTITY CASCADE`,
  );
  // Pagedangan's sequences start from nothing in every case; Gading
  // Serpong's are left alone, as they are in production.
  await owner.query(`
    DO $$
    DECLARE s text;
    BEGIN
      FOR s IN SELECT sequencename FROM pg_sequences
                WHERE schemaname = 'public' AND sequencename LIKE 'doccode\\_pgd\\_%'
      LOOP
        EXECUTE format('DROP SEQUENCE %I', s);
      END LOOP;
    END
    $$`);
  await owner.query(
    `INSERT INTO "Location" (id, code, name, kind, active, "sortOrder", "storeId")
     VALUES ($1,'TOKO-1','Toko Utama','TOKO',true,1,'main'),
            ($2,'TOKO-P','Toko Pagedangan','TOKO',true,1,'store2')`,
    [LOC, LOC2],
  );
  await owner.query(
    `INSERT INTO "Staff" (id, username, name, role, "canApprove", active, "passwordHash", "createdAt")
     VALUES ($1,'kasir','Kasir','STAFF',false,true,'x',now())`,
    [STAFF],
  );
  await owner.query(
    `INSERT INTO "Category" (id, name, "sortOrder", "marginMode", "marginMin", "marginMax", "createdAt")
     VALUES ($1,'Laptop',1,'PCT',10,50,now())`,
    [CAT],
  );
});

async function rejection(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("expected the database to refuse, but the write succeeded");
}

describe("store columns", () => {
  it("gives every store table a storeId that defaults to main and knows only main and store2", async () => {
    const missing: string[] = [];
    for (const table of storeModels()) {
      const { rows: col } = await owner.query<{
        column_default: string | null;
        is_nullable: string;
        data_type: string;
      }>(
        `SELECT column_default, is_nullable, data_type FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = $1 AND column_name = 'storeId'`,
        [table],
      );
      const c = col[0];
      if (
        c === undefined ||
        c.column_default !== "'main'::text" ||
        c.is_nullable !== "NO" ||
        c.data_type !== "text"
      ) {
        missing.push(`${table}: column`);
      }
      const { rows: check } = await owner.query(
        `SELECT 1 FROM pg_constraint
          WHERE conrelid = format('%I', $1::text)::regclass AND contype = 'c'
            AND pg_get_constraintdef(oid) LIKE '%"storeId"%''main''%''store2''%'`,
        [table],
      );
      if (check.length !== 1) missing.push(`${table}: check`);
      const { rows: index } = await owner.query(
        `SELECT 1 FROM pg_index i JOIN pg_attribute a
            ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
          WHERE i.indrelid = format('%I', $1::text)::regclass AND a.attname = 'storeId'`,
        [table],
      );
      if (index.length === 0) missing.push(`${table}: index`);
      const { rows: trigger } = await owner.query(
        `SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
          WHERE t.tgrelid = format('%I', $1::text)::regclass AND p.proname = 'store_id_immutable'`,
        [table],
      );
      if (trigger.length !== 1) missing.push(`${table}: trigger`);
    }
    expect(storeModels()).toHaveLength(36);
    expect(missing).toEqual([]);
    expect(
      await rejection(() =>
        owner.query(
          `UPDATE "Location" SET "storeId" = 'store3' WHERE id = $1`,
          [LOC],
        ),
      ),
    ).toMatch(/store_id_immutable|Location_storeId_known/);
    expect(
      await rejection(() =>
        owner.query(
          `INSERT INTO "Location" (id, code, name, kind, active, "sortOrder", "storeId")
           VALUES ('od_x','X','X','TOKO',true,1,'store3')`,
        ),
      ),
    ).toMatch(/Location_storeId_known/);
  });

  it("refuses to move a row to the other store", async () => {
    expect(
      await rejection(() =>
        app.query(`UPDATE "Location" SET "storeId" = 'store2' WHERE id = $1`, [
          LOC,
        ]),
      ),
    ).toMatch(/store_id_immutable/);
    // Any other change to the row still goes through, storeId named or not.
    await app.query(
      `UPDATE "Location" SET name = 'Toko Satu', "storeId" = 'main' WHERE id = $1`,
      [LOC],
    );
    const { rows } = await owner.query(
      `SELECT name, "storeId" FROM "Location" WHERE id = $1`,
      [LOC],
    );
    expect(rows[0]).toEqual({ name: "Toko Satu", storeId: "main" });
  });
});

describe("document numbers", () => {
  const code = async (client: Client, sql: string) =>
    (await client.query<{ code: string }>(`SELECT ${sql} AS code`)).rows[0]!
      .code;
  const n = (c: string) => Number(c.slice(-6));

  it("numbers Gading Serpong exactly as before and Pagedangan with its mark", async () => {
    const gs = await code(app, `next_doc_code('PI', 'main')`);
    expect(gs).toMatch(/^PI-\d{4}\/\d{2}-\d{6}$/);

    const pgd1 = await code(app, `next_doc_code('PI', 'store2')`);
    const pgd2 = await code(agent, `next_doc_code('PI', 'store2')`);
    expect(pgd1).toMatch(/^PI-PGD-\d{4}\/\d{2}-\d{6}$/);
    expect(pgd1.endsWith("-000001")).toBe(true);
    expect(pgd2).toMatch(/^PI-PGD-\d{4}\/\d{2}-\d{6}$/);
    expect(pgd2.endsWith("-000002")).toBe(true);
    const pgd3 = await db.$transaction((tx) => nextDocCode(tx, "PI", "store2"));
    expect(pgd3).toBe(pgd2.replace(/-000002$/, "-000003"));
    // Same month on both sides.
    expect(pgd1.replace("-PGD", "").slice(0, -7)).toBe(gs.slice(0, -7));

    // The one-argument form is Gading Serpong's, and continues its sequence.
    const gs2 = await code(app, `next_doc_code('PI')`);
    expect(gs2).toMatch(/^PI-\d{4}\/\d{2}-\d{6}$/);
    expect(n(gs2)).toBe(n(gs) + 1);

    expect(
      await rejection(() => code(app, `next_doc_code('PI', 'store3')`)),
    ).toMatch(/store3/);
    expect(
      await rejection(() => code(app, `next_doc_code('pi; x', 'store2')`)),
    ).toMatch(/invalid document prefix/);
  });

  it("refuses a Pagedangan document with a Gading Serpong number, and the reverse", async () => {
    const order = (id: string, store: string, docCode: string) =>
      owner.query(
        `INSERT INTO "Order" (id, code, ts, platform, fulfill, status, subtotal, discount, extra,
                              total, "paidTotal", cogs, "tradeCredit", "belowFloor", "soldById",
                              "locationId", "storeId")
         VALUES ($1,$2,now(),'OFFLINE','PICKUP','LUNAS',100,0,0,100,100,50,0,false,$3,$4,$5)`,
        [id, docCode, STAFF, store === "main" ? LOC : LOC2, store],
      );
    expect(
      await rejection(() => order("od_o1", "store2", "SI-2026/12-000999")),
    ).toMatch(/Order_code_store_mark/);
    expect(
      await rejection(() => order("od_o2", "main", "SI-PGD-2026/12-000999")),
    ).toMatch(/Order_code_store_mark/);
    await order("od_o3", "store2", "SI-PGD-2026/12-000999");
    await order("od_o4", "main", "SI-2026/12-000999");

    // The mark CHECK is on every coded store table.
    const tables = [
      "PurchaseOrder",
      "SupplierReturn",
      "OpnameSession",
      "Order",
      "Reservation",
      "WarrantyClaim",
      "CustomerPurchase",
      "ChangeRequest",
      "UnitReturn",
    ];
    const { rows } = await owner.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint WHERE contype = 'c' AND conname LIKE '%\\_code\\_store\\_mark'`,
    );
    expect(rows.map((r) => r.conname).sort()).toEqual(
      tables.map((t) => `${t}_code_store_mark`).sort(),
    );
  });

  it("advances a store's numbering past a moved code", async () => {
    const last = async () =>
      (
        await owner.query<{ last_value: string }>(
          `SELECT last_value FROM doccode_pgd_pi_2026_12`,
        )
      ).rows[0]!.last_value;

    await app.query(`SELECT doc_code_advance('PI-PGD-2026/12-000005')`);
    expect(await last()).toBe("5");
    await app.query(`SELECT doc_code_advance('PI-PGD-2026/12-000003')`);
    expect(await last()).toBe("5");

    // Gading Serpong's form advances Gading Serpong's sequence.
    await app.query(`SELECT doc_code_advance('PI-2026/01-000042')`);
    const { rows } = await owner.query<{ last_value: string }>(
      `SELECT last_value FROM doccode_pi_2026_01`,
    );
    expect(Number(rows[0]!.last_value)).toBeGreaterThanOrEqual(42);

    expect(
      await rejection(() => app.query(`SELECT doc_code_advance('nonsense')`)),
    ).toMatch(/document code/);
    const { rows: grants } = await owner.query(
      `SELECT has_function_privilege('nusantara_agent','doc_code_advance(text)','EXECUTE') AS agent_advance,
              has_function_privilege('nusantara_agent','next_doc_code(text, text)','EXECUTE') AS agent_next,
              has_function_privilege('nusantara_app','next_doc_code(text, text)','EXECUTE') AS app_next`,
    );
    expect(grants[0]).toEqual({
      agent_advance: false,
      agent_next: true,
      app_next: true,
    });
  });
});

describe("rows that must agree on their store", () => {
  it("keeps a variant in its product's store", async () => {
    await owner.query(
      `INSERT INTO "CatalogModel" (id, "categoryId", name, archived, "createdAt", "storeId")
       VALUES ('od_model2',$1,'MacBook Air M1',false,now(),'store2')`,
      [CAT],
    );
    const sku = (id: string, store: string) =>
      owner.query(
        `INSERT INTO "Sku" (id, "modelId", code, name, price, landed, archived, "createdAt", "storeId")
         VALUES ($1,'od_model2',$1,'MacBook Air M1 8/256',12000000,9000000,false,now(),$2)`,
        [id, store],
      );
    expect(await rejection(() => sku("od_sku_main", "main"))).toMatch(
      /foreign key/,
    );
    await sku("od_sku_pgd", "store2");
  });
});

describe("unique per store", () => {
  // Each store has its own product and variant, so a store's unit, variant
  // and identifier hang off rows of that same store.
  beforeEach(async () => {
    for (const [store, sfx] of [
      ["main", "gs"],
      ["store2", "pgd"],
    ] as const) {
      await owner.query(
        `INSERT INTO "CatalogModel" (id, "categoryId", name, archived, "createdAt", "storeId")
         VALUES ($1,$2,'MacBook Air M1',false,now(),$3)`,
        [`od_model_${sfx}`, CAT, store],
      );
      await owner.query(
        `INSERT INTO "Sku" (id, "modelId", code, name, price, landed, archived, "createdAt", "storeId")
         VALUES ($1,$2,$3,'MacBook Air M1 8/256',12000000,9000000,false,now(),$4)`,
        [`od_sku_${sfx}`, `od_model_${sfx}`, `OD-SKU-${sfx}`, store],
      );
    }
  });

  const sfx = (store: string) => (store === "main" ? "gs" : "pgd");
  let n = 0;
  const insert: Record<
    string,
    (store: string, value: string) => Promise<unknown>
  > = {
    "Unit.serial": (store, value) =>
      owner.query(
        `INSERT INTO "Unit" (id, serial, "skuId", status, "locationId", buy, landed, "intakeAt", version, "storeId")
         VALUES ($1,$2,$3,'TERSEDIA',$4,1,1,now(),1,$5)`,
        [
          `od_u${++n}`,
          value,
          `od_sku_${sfx(store)}`,
          store === "main" ? LOC : LOC2,
          store,
        ],
      ),
    "Sku.code": (store, value) =>
      owner.query(
        `INSERT INTO "Sku" (id, "modelId", code, name, price, landed, archived, "createdAt", "storeId")
         VALUES ($1,$2,$3,'MacBook Air M1 8/512',13000000,9000000,false,now(),$4)`,
        [`od_s${++n}`, `od_model_${sfx(store)}`, value, store],
      ),
    "Location.code": (store, value) =>
      owner.query(
        `INSERT INTO "Location" (id, code, name, kind, active, "sortOrder", "storeId")
         VALUES ($1,$2,'Gudang','GUDANG',true,2,$3)`,
        [`od_l${++n}`, value, store],
      ),
    "Customer.phone": (store, value) =>
      owner.query(
        `INSERT INTO "Customer" (id, name, phone, "createdAt", "storeId")
         VALUES ($1,'Budi',$2,now(),$3)`,
        [`od_c${++n}`, value, store],
      ),
    "Discount.code": (store, value) =>
      owner.query(
        `INSERT INTO "Discount" (id, code, used, active, scope, type, "amountRp", "storeId")
         VALUES ($1,$2,0,true,'SEMUA','NOMINAL',10000,$3)`,
        [`od_d${++n}`, value, store],
      ),
    "ModelIdentifier.identifier": (store, value) =>
      owner.query(
        `INSERT INTO "ModelIdentifier" (id, "modelId", identifier, "createdAt", "storeId")
         VALUES ($1,$2,$3,now(),$4)`,
        [`od_i${++n}`, `od_model_${sfx(store)}`, value, store],
      ),
  };

  it.each([
    ["Unit", "serial"],
    ["Sku", "code"],
    ["Location", "code"],
    ["Customer", "phone"],
    ["Discount", "code"],
    ["ModelIdentifier", "identifier"],
  ])(
    "lets %s.%s repeat across stores but not within one",
    async (table, column) => {
      const write = insert[`${table}.${column}`]!;
      const value = "C02XK0AAJGH5";
      await write("main", value);
      await write("store2", value);
      expect(await rejection(() => write("store2", value))).toMatch(
        new RegExp(
          `duplicate key value violates unique constraint "${table}_storeId_${column}_key"`,
        ),
      );
      expect(await rejection(() => write("main", value))).toMatch(
        /duplicate key/,
      );
      const { rows } = await owner.query<{ storeId: string }>(
        `SELECT "storeId" FROM ${JSON.stringify(table)} WHERE ${JSON.stringify(column)} = $1 ORDER BY 1`,
        [value],
      );
      expect(rows.map((r) => r.storeId)).toEqual(["main", "store2"]);
    },
  );

  it("refuses a document code twice in one store", async () => {
    const order = (id: string) =>
      owner.query(
        `INSERT INTO "Order" (id, code, ts, platform, fulfill, status, subtotal, discount, extra,
                              total, "paidTotal", cogs, "tradeCredit", "belowFloor", "soldById",
                              "locationId", "storeId")
         VALUES ($1,'SI-PGD-2026/12-000007',now(),'OFFLINE','PICKUP','LUNAS',100,0,0,100,100,50,0,false,$2,$3,'store2')`,
        [id, STAFF, LOC2],
      );
    await order("od_o1");
    expect(await rejection(() => order("od_o2"))).toMatch(
      /duplicate key value violates unique constraint "Order_storeId_code_key"/,
    );
  });

  it("keeps a product's live key per store", async () => {
    const model = (id: string, store: string, name: string, archived = false) =>
      owner.query(
        `INSERT INTO "CatalogModel" (id, "categoryId", name, year, "productKey", archived, "createdAt", "storeId")
         VALUES ($1,$2,$3,'2022','macbook-air-m2',$4,now(),$5)`,
        [id, CAT, name, archived, store],
      );
    await model("od_k1", "main", "MacBook Air M2");
    await model("od_k2", "store2", "MacBook Air M2");
    expect(
      await rejection(() => model("od_k3", "store2", "MacBook Air M2 (2)")),
    ).toMatch(/CatalogModel_productKey_live/);
    // An archived product never held the key.
    await model("od_k4", "store2", "MacBook Air M2 (old)", true);
    // A product's name and year are per store too.
    expect(
      await rejection(() => model("od_k5", "store2", "MacBook Air M2", true)),
    ).toMatch(/CatalogModel_storeId_categoryId_name_year_key/);
  });

  it("holds every per-store key in the database, and none of the old global ones", async () => {
    const { rows } = await owner.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'`,
    );
    const def = new Map(rows.map((r) => [r.indexname, r.indexdef]));
    const perStore: Record<string, string> = {
      Location_storeId_code_key: `"Location" USING btree ("storeId", code)`,
      Sku_storeId_code_key: `"Sku" USING btree ("storeId", code)`,
      Discount_storeId_code_key: `"Discount" USING btree ("storeId", code)`,
      Unit_storeId_serial_key: `"Unit" USING btree ("storeId", serial)`,
      Customer_storeId_phone_key: `"Customer" USING btree ("storeId", phone)`,
      ModelIdentifier_storeId_identifier_key: `"ModelIdentifier" USING btree ("storeId", identifier)`,
      CatalogModel_storeId_categoryId_name_year_key: `"CatalogModel" USING btree ("storeId", "categoryId", name, year)`,
      CatalogModel_productKey_live: `"CatalogModel" USING btree ("storeId", "productKey") WHERE ((archived = false) AND ("productKey" IS NOT NULL))`,
      Reconciliation_storeId_kind_pot_periodStart_key: `"Reconciliation" USING btree ("storeId", kind, pot, "periodStart")`,
      FinSettings_storeId_key: `"FinSettings" USING btree ("storeId")`,
      PettyCash_storeId_key: `"PettyCash" USING btree ("storeId")`,
    };
    for (const t of [
      "PurchaseOrder",
      "SupplierReturn",
      "OpnameSession",
      "Order",
      "Reservation",
      "WarrantyClaim",
      "UnitReturn",
      "CustomerPurchase",
      "ChangeRequest",
    ]) {
      perStore[`${t}_storeId_code_key`] =
        `"${t}" USING btree ("storeId", code)`;
    }
    for (const [name, on] of Object.entries(perStore)) {
      expect(def.get(name), name).toBe(
        `CREATE UNIQUE INDEX "${name}" ON public.${on}`,
      );
    }
    const gone = [
      "Location_code_key",
      "Sku_code_key",
      "Discount_code_key",
      "Unit_serial_key",
      "Customer_phone_key",
      "ModelIdentifier_identifier_key",
      "CatalogModel_categoryId_name_year_key",
      "Reconciliation_kind_pot_periodStart_key",
      ...Object.keys(perStore)
        .filter((k) => k.endsWith("_storeId_code_key"))
        .map((k) => k.replace("_storeId_code_key", "_code_key")),
      // A plain storeId index is redundant behind a unique that leads with it.
      ...Object.keys(perStore)
        .filter((k) => k !== "CatalogModel_productKey_live")
        .map((k) => `${k.split("_")[0]}_storeId_idx`),
    ];
    expect(gone.filter((g) => def.has(g))).toEqual([]);
  });
});

describe("Activity", () => {
  it("clears only one store's activity", async () => {
    const log = (id: string, store: string) =>
      owner.query(
        `INSERT INTO "AuditLog" (id, at, entity, "entityId", action, "storeId")
         VALUES ($1, now(), 'Unit', 'x', 'CREATE', $2)`,
        [id, store],
      );
    const left = async () =>
      (
        await owner.query<{ id: string }>(
          `SELECT id FROM "AuditLog" ORDER BY id`,
        )
      ).rows.map((r) => r.id);

    await log("a_main", "main");
    await log("a_pgd", "store2");
    const { rows: one } = await app.query<{ n: number }>(
      `SELECT audit_log_clear('store2') AS n`,
    );
    expect(one[0]!.n).toBe(1);
    expect(await left()).toEqual(["a_main"]);

    await log("b_pgd", "store2");
    const { rows: zero } = await app.query<{ n: number }>(
      `SELECT audit_log_clear() AS n`,
    );
    expect(zero[0]!.n).toBe(1);
    expect(await left()).toEqual(["b_pgd"]);

    expect(
      await rejection(() => app.query(`SELECT audit_log_clear('store3')`)),
    ).toMatch(/store3/);
    const { rows: grants } = await owner.query(
      `SELECT has_function_privilege('nusantara_app','audit_log_clear(text)','EXECUTE')   AS app_clear,
              has_function_privilege('nusantara_agent','audit_log_clear(text)','EXECUTE') AS agent_clear`,
    );
    expect(grants[0]).toEqual({ app_clear: true, agent_clear: false });
  });
});
