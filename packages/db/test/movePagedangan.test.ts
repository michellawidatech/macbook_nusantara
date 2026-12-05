/**
 * Moving Pagedangan in (docs/superpowers/specs/2026-12-04-one-database-stores-design.md,
 * "Moving Pagedangan in"): its opening stock leaves its own database
 * (`nusantara_pos_store2`, the two-database era) and becomes store `store2`
 * of the one database — in one transaction, with new ids where both
 * databases, born as copies, share one, counted before it commits.
 *
 * Two real databases:
 * - the TARGET (`TEST_DATABASE_URL`), Gading Serpong's shop from `seed`;
 * - the SOURCE (`TEST_MOVE_SOURCE_DATABASE_URL`), migrated only up to
 *   20261204120000_stores — where production's `nusantara_pos_store2`
 *   stopped — holding a copy of Gading Serpong's catalogue and warehouses
 *   WITH THE SAME IDS, plus what Pagedangan added: four categories, the
 *   supplier MIX ITEM LOT, and the opening-stock invoice
 *   PI-PGD-2026/12-000001 with six units and their ledger.
 *
 *   createdb -h localhost -U nusantara nusantara_pos_test_move_source   # once
 *   TEST_DATABASE_URL=postgresql://nusantara@localhost:5432/nus_od_test \
 *   TEST_MOVE_SOURCE_DATABASE_URL=postgresql://nusantara@localhost:5432/nus_od_test_move_source \
 *     pnpm --filter @nusantara/db exec vitest run test/movePagedangan.test.ts
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { comparable } from "@nusantara/store";
import {
  COLLECTION_SCOPE,
  PrismaClient,
  countRowsInStore,
  seed,
  snapshotStore,
} from "../src/index.js";
import {
  MOVED_ID_PREFIX,
  MoveRefusedError,
  movePagedangan,
  type MoveReport,
} from "../src/movePagedangan.js";

const TARGET_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";
const SOURCE_URL =
  process.env["TEST_MOVE_SOURCE_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test_move_source";

/** Where production's nusantara_pos_store2 stopped (pre-flight ruling C5). */
const SOURCE_MIGRATION = "20261204120000_stores";
const MIGRATIONS = fileURLToPath(
  new URL("../prisma/migrations", import.meta.url),
);

const NOW = Date.parse("2026-12-05T03:00:00.000Z");
const MOVED_AT = new Date("2026-12-05T04:00:00.000Z");
const STAFF = "staff_owner";

let target: PrismaClient;
let source: PrismaClient;
let tgt: Client;
let src: Client;

beforeAll(async () => {
  // The source's schema is dropped and rebuilt below: never anything but a
  // test database.
  const name = new URL(SOURCE_URL).pathname.slice(1);
  if (!name.includes("test")) {
    throw new Error(
      `TEST_MOVE_SOURCE_DATABASE_URL names ${name}, not a test database`,
    );
  }
  target = new PrismaClient({ datasourceUrl: TARGET_URL });
  source = new PrismaClient({ datasourceUrl: SOURCE_URL });
  tgt = new Client({ connectionString: TARGET_URL });
  src = new Client({ connectionString: SOURCE_URL });
  await Promise.all([tgt.connect(), src.connect()]);
  await migrateSource();
}, 300_000);

afterAll(async () => {
  await Promise.all([
    tgt?.end(),
    src?.end(),
    target?.$disconnect(),
    source?.$disconnect(),
  ]);
});

// --- the source database, as production's nusantara_pos_store2 is --------

/** Apply every migration up to SOURCE_MIGRATION, once; a marker says so. */
async function migrateSource(): Promise<void> {
  const { rows } = await src.query<{ ok: boolean }>(
    `SELECT to_regclass('public._move_test_source') IS NOT NULL AS ok`,
  );
  if (rows[0]?.ok === true) {
    const marker = await src.query<{ migration: string }>(
      `SELECT migration FROM public._move_test_source LIMIT 1`,
    );
    if (marker.rows[0]?.migration === SOURCE_MIGRATION) return;
  }
  await src.query(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`);
  const names = readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name <= SOURCE_MIGRATION)
    .map((d) => d.name)
    .sort();
  for (const m of names) {
    await src.query(readFileSync(join(MIGRATIONS, m, "migration.sql"), "utf8"));
  }
  await src.query(
    `CREATE TABLE public._move_test_source (migration text NOT NULL);
     INSERT INTO public._move_test_source VALUES ('${SOURCE_MIGRATION}')`,
  );
}

/** Tables copied from Gading Serpong into the source with the same ids. */
const COPIED = [
  "Staff",
  "PaymentMethod",
  "Reason",
  "Location",
  "Rack",
  "Category",
  "CategoryAttribute",
  "CategoryAttributeOption",
  "CategoryVariantAxis",
  "GradingCriterion",
  "GradingOption",
  "GradingRule",
  "GradingRuleOption",
  "CatalogModel",
  "ModelAxis",
  "ModelAxisValue",
  "ModelIdentifier",
  "ModelPhoto",
  "Sku",
  "SkuAxisValue",
] as const;

/**
 * Several statements in one round trip cannot take bind parameters, so the
 * fixture's few values are written in as literals (test data, quoted).
 */
function inlined(sql: string, params: readonly (string | number)[]): string {
  return sql.replace(/\$(\d+)/g, (_, n: string) => {
    const v = params[Number(n) - 1];
    if (v === undefined) throw new Error(`inlined: no $${n}`);
    return typeof v === "number" ? String(v) : `'${v.replace(/'/g, "''")}'`;
  });
}

interface World {
  /** A Gading Serpong warehouse the source's units sit in: the same id in both. */
  readonly locA: string;
  readonly locB: string;
  readonly rack: string;
  /** A Gading Serpong variant Pagedangan also stocks: the same id in both. */
  readonly sharedSku: string;
  /** A serial Gading Serpong holds too. */
  readonly sharedSerial: string;
}

/**
 * Gading Serpong's shop in the target; in the source, a copy of its
 * catalogue and warehouses with the same ids and Pagedangan's opening stock.
 */
async function freshWorld(): Promise<World> {
  await seed(target, { now: NOW });
  // Pagedangan's numbering starts from nothing; Gading Serpong's is left alone.
  await tgt.query(`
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
  const locs = await tgt.query<{ id: string }>(
    `SELECT id FROM "Location" ORDER BY "sortOrder", id LIMIT 2`,
  );
  const locA = locs.rows[0]!.id;
  const locB = locs.rows[1]!.id;
  // A Gading Serpong shelf in the second warehouse, copied with it.
  const rack = "rack_gs_b1";
  await tgt.query(
    `INSERT INTO "Rack" (id, "locationId", name, active, "sortOrder", "createdAt")
     VALUES ($1, $2, 'B1', true, 1, now())`,
    [rack, locB],
  );
  const sku = await tgt.query<{ id: string; attr: string }>(
    `SELECT s.id, a.id AS attr FROM "Sku" s
       JOIN "CatalogModel" m ON m.id = s."modelId"
       JOIN "CategoryAttribute" a ON a."categoryId" = m."categoryId"
      WHERE NOT s.archived
      ORDER BY s.id, a.id LIMIT 1`,
  );
  const sharedSku = sku.rows[0]!.id;
  const sharedAttr = sku.rows[0]!.attr;
  const serial = await tgt.query<{ serial: string }>(
    `SELECT serial FROM "Unit" ORDER BY serial LIMIT 1`,
  );
  const sharedSerial = serial.rows[0]!.serial;
  const method = await tgt.query<{ id: string }>(
    `SELECT id FROM "PaymentMethod" WHERE "forPo" ORDER BY "sortOrder", id LIMIT 1`,
  );
  const methodId = method.rows[0]!.id;

  // The category Apple's verified iPads live in, in both since the copy.
  await tgt.query(
    `INSERT INTO "Category" (id, name, "sortOrder", "marginMode", "marginMin", "marginMax", "createdAt")
     VALUES ('b2s-cat-ipad', 'iPad (B2Soft)', 50, 'PCT', 10, 30, now())`,
  );

  // --- the source: emptied, then the copy -------------------------------
  const tables = await src.query<{ t: string }>(
    `SELECT quote_ident(tablename) AS t FROM pg_tables
      WHERE schemaname = 'public' AND tablename <> '_move_test_source'`,
  );
  await src.query(
    `TRUNCATE TABLE ${tables.rows.map((r) => r.t).join(", ")} RESTART IDENTITY CASCADE`,
  );
  for (const t of COPIED) {
    const { rows } = await tgt.query<{ j: string }>(
      `SELECT coalesce(json_agg(t), '[]')::text AS j FROM "${t}" t`,
    );
    await src.query(
      `INSERT INTO "${t}" SELECT * FROM json_populate_recordset(NULL::"${t}", $1::json)`,
      [rows[0]!.j],
    );
  }

  // Apple's verified iPads, added to both databases on 2026-12-05 after the
  // copy — so under different ids in each, price 0, no stock.
  await tgt.query(`
    INSERT INTO "CatalogModel" (id, "categoryId", name, year, archived, "createdAt") VALUES
      ('apl_gs_ipad10', 'b2s-cat-ipad', 'iPad (10th generation)', '2022', false, now());
    INSERT INTO "ModelAxis" (id, "modelId", name, "sortOrder") VALUES ('apa_gs_ipad10', 'apl_gs_ipad10', 'Storage', 1);
    INSERT INTO "ModelAxisValue" (id, "axisId", value, "sortOrder") VALUES ('apv_gs_ipad10_64', 'apa_gs_ipad10', '64GB', 1);
    INSERT INTO "Sku" (id, "storeId", "modelId", code, name, "variantLabel", price, landed, archived, "createdAt") VALUES
      ('aps_gs_ipad10_64', 'main', 'apl_gs_ipad10', 'IPAD10-64', 'iPad (10th generation) 64GB', '64GB', 0, 0, false, now());
  `);
  await src.query(`
    INSERT INTO "CatalogModel" (id, "categoryId", name, year, archived, "createdAt") VALUES
      ('apl_pgd_ipad10', 'b2s-cat-ipad', 'iPad (10th generation)', '2022', false, now()),
      ('apl_pgd_air_m2', 'b2s-cat-ipad', 'iPad Air (M2)', '2024', false, now());
    INSERT INTO "ModelAxis" (id, "modelId", name, "sortOrder") VALUES
      ('apa_pgd_ipad10', 'apl_pgd_ipad10', 'Storage', 1),
      ('apa_pgd_air_m2', 'apl_pgd_air_m2', 'Storage', 1);
    INSERT INTO "ModelAxisValue" (id, "axisId", value, "sortOrder") VALUES
      ('apv_pgd_ipad10_64', 'apa_pgd_ipad10', '64GB', 1),
      ('apv_pgd_ipad10_256', 'apa_pgd_ipad10', '256GB', 2),
      ('apv_pgd_air_m2_128', 'apa_pgd_air_m2', '128GB', 1);
    INSERT INTO "Sku" (id, "modelId", code, name, "variantLabel", price, landed, archived, "createdAt") VALUES
      ('aps_pgd_ipad10_64', 'apl_pgd_ipad10', 'IPAD10-64', 'iPad (10th generation) 64GB', '64GB', 0, 0, false, now()),
      ('aps_pgd_ipad10_256', 'apl_pgd_ipad10', 'IPAD10-256', 'iPad (10th generation) 256GB', '256GB', 0, 0, false, now()),
      ('aps_pgd_air_m2_128', 'apl_pgd_air_m2', 'IPADAIRM2-128', 'iPad Air (M2) 128GB', '128GB', 0, 0, false, now());
  `);

  // --- what Pagedangan added ---------------------------------------------
  await src.query(`
    INSERT INTO "Category" (id, name, "sortOrder", "marginMode", "marginMin", "marginMax", "createdAt", "tracksSerial") VALUES
      ('cat_pgd_monitor', 'Monitor', 90, 'PCT', 10, 30, now(), true),
      ('cat_pgd_pc', 'PC', 91, 'PCT', 10, 30, now(), true),
      ('cat_pgd_phone', 'Desk Phone', 92, 'RP', 50000, 150000, now(), false),
      ('cat_pgd_other', 'Other', 93, 'PCT', 5, 20, now(), false);
    INSERT INTO "CategoryAttribute" (id, "categoryId", key, label, type, unit, "sortOrder") VALUES
      ('attr_pgd_panel', 'cat_pgd_monitor', 'panel', 'Panel', 'SELECT', NULL, 1);
    INSERT INTO "CategoryAttributeOption" (id, "attributeId", value, "sortOrder") VALUES
      ('opt_pgd_ips', 'attr_pgd_panel', 'IPS', 1),
      ('opt_pgd_va', 'attr_pgd_panel', 'VA', 2);
    INSERT INTO "CategoryVariantAxis" (id, "categoryId", name, "sortOrder") VALUES
      ('axis_pgd_size', 'cat_pgd_monitor', 'Ukuran', 1);
    INSERT INTO "GradingCriterion" (id, "categoryId", name, "sortOrder", "createdAt") VALUES
      ('gc_pgd_screen', 'cat_pgd_monitor', 'Layar', 1, now());
    INSERT INTO "GradingOption" (id, "criterionId", label, "sortOrder") VALUES
      ('go_pgd_clean', 'gc_pgd_screen', 'Mulus', 1);
    INSERT INTO "GradingRule" (id, "categoryId", grade, "sortOrder", "createdAt") VALUES
      ('gr_pgd_a', 'cat_pgd_monitor', 'A', 1, now());
    INSERT INTO "GradingRuleOption" (id, "ruleId", "criterionId", "optionId", "sortOrder") VALUES
      ('gro_pgd_a', 'gr_pgd_a', 'gc_pgd_screen', 'go_pgd_clean', 1);

    INSERT INTO "Supplier" (id, name, active, "createdAt") VALUES
      ('sup_pgd_mix', 'MIX ITEM LOT', true, now());

    INSERT INTO "CatalogModel" (id, "categoryId", name, year, archived, "createdAt") VALUES
      ('mdl_pgd_monitor', 'cat_pgd_monitor', 'Dell P2419H', NULL, false, now());
    INSERT INTO "ModelAxis" (id, "modelId", name, "sortOrder") VALUES
      ('max_pgd_size', 'mdl_pgd_monitor', 'Ukuran', 1);
    INSERT INTO "ModelAxisValue" (id, "axisId", value, "sortOrder") VALUES
      ('mav_pgd_24', 'max_pgd_size', '24 inch', 1);
    INSERT INTO "ModelIdentifier" (id, "modelId", identifier, "createdAt") VALUES
      ('mid_pgd_p2419h', 'mdl_pgd_monitor', 'P2419H', now());
    INSERT INTO "ModelPhoto" (id, "modelId", url, "sortOrder") VALUES
      ('mph_pgd_1', 'mdl_pgd_monitor', 'https://example.invalid/p2419h.jpg', 1);
    INSERT INTO "Sku" (id, "modelId", code, name, "variantLabel", price, landed, archived, "createdAt") VALUES
      ('sku_pgd_monitor', 'mdl_pgd_monitor', 'MON-P2419H', 'Dell P2419H 24 inch', '24 inch', 1500000, 1000000, false, now());
    INSERT INTO "SkuAxisValue" (id, "skuId", axis, value, "sortOrder") VALUES
      ('sav_pgd_size', 'sku_pgd_monitor', 'Ukuran', '24 inch', 1);
  `);

  await src.query(
    `INSERT INTO "PurchaseOrder" (id, code, "supplierId", invoice, "noInvoice", status, "orderedAt", "receivedAt",
        subtotal, "feesTaxPct", "feesTotal", total, discount, "locationId", "staffId", note, "createdAt")
     VALUES ('po_pgd_1', 'PI-PGD-2026/12-000001', 'sup_pgd_mix', 'MIX-001', false, 'DITERIMA',
        '2026-12-04 08:00', '2026-12-04 09:00', 18000000, 11.00, 60000, 18060000, 0, $1, $2, 'stok awal', '2026-12-04 08:00')`,
    [locA, STAFF],
  );
  await src.query(
    inlined(
      `INSERT INTO "PurchaseOrderItem" (id, "poId", "skuId", produk, qty, "unitCost", "lineTotal", "allocatedFee", "sortOrder") VALUES
       ('poi_pgd_1', 'po_pgd_1', $1, 'shared variant', 3, 5000000, 15000000, 30000, 0),
       ('poi_pgd_2', 'po_pgd_1', 'sku_pgd_monitor', 'Dell P2419H', 3, 1000000, 3000000, 30000, 1);
     INSERT INTO "PurchaseOrderFee" (id, "poId", label, kind, amount) VALUES
       ('pof_pgd_1', 'po_pgd_1', 'Ongkir', 'ONGKIR', 60000);
     INSERT INTO "PurchaseOrderPackage" (id, "poId", label, qty, "weightGram") VALUES
       ('pop_pgd_1', 'po_pgd_1', 'Dus', 2, 12000);
     INSERT INTO "ArrivalPhoto" (id, "poId", url, "takenAt", "staffId") VALUES
       ('ap_pgd_1', 'po_pgd_1', 'https://example.invalid/arrival.jpg', '2026-12-04 09:00', $2);
     INSERT INTO "Payment" (id, "poId", direction, "methodId", amount, "appliedTo", status, "paidAt", "staffId", "recordedAt", "sortOrder", "inBalance") VALUES
       ('pay_pgd_1', 'po_pgd_1', 'KELUAR', $3, 18060000, 'BARANG', 'LUNAS', '2026-12-04 10:00', $2, '2026-12-04 10:00', 0, true);
     INSERT INTO "PaymentLog" (id, "paymentId", at, "staffId", action, "afterAmount", "afterStatus") VALUES
       ('plog_pgd_1', 'pay_pgd_1', '2026-12-04 10:00', $2, 'ADDED', 18060000, 'LUNAS')`,
      [sharedSku, STAFF, methodId],
    ),
  );

  // Six units: three of the shared variant, three monitors. The first was
  // QC'd and moved to the second warehouse's shelf (an unmarked transfer
  // number, as the two-database era wrote them); the second has a serial
  // Gading Serpong holds as well.
  const units = [
    {
      id: "u_pgd_1",
      serial: "SPGD00000001",
      sku: sharedSku,
      item: "poi_pgd_1",
      buy: 5000000,
    },
    {
      id: "u_pgd_2",
      serial: sharedSerial,
      sku: sharedSku,
      item: "poi_pgd_1",
      buy: 5000000,
    },
    {
      id: "u_pgd_3",
      serial: "SPGD00000003",
      sku: sharedSku,
      item: "poi_pgd_1",
      buy: 5000000,
    },
    {
      id: "u_pgd_4",
      serial: "SPGD00000004",
      sku: "sku_pgd_monitor",
      item: "poi_pgd_2",
      buy: 1000000,
    },
    {
      id: "u_pgd_5",
      serial: "SPGD00000005",
      sku: "sku_pgd_monitor",
      item: "poi_pgd_2",
      buy: 1000000,
    },
    {
      id: "u_pgd_6",
      serial: "SPGD00000006",
      sku: "sku_pgd_monitor",
      item: "poi_pgd_2",
      buy: 1000000,
    },
  ];
  for (const u of units) {
    const first = u.id === "u_pgd_1";
    await src.query(
      `INSERT INTO "Unit" (id, serial, "skuId", status, "locationId", buy, landed, "rackId", "purchaseOrderId", "poItemId", "intakeAt", version)
       VALUES ($1, $2, $3, $4, $5, $6, $10, $7, 'po_pgd_1', $8, '2026-12-04 09:00', $9)`,
      [
        u.id,
        u.serial,
        u.sku,
        first ? "TERSEDIA" : "QC",
        first ? locB : locA,
        u.buy,
        first ? rack : null,
        u.item,
        first ? 3 : 1,
        u.buy + 10000,
      ],
    );
    await src.query(
      `INSERT INTO "UnitEvent" (id, "unitId", serial, seq, type, at, "fromStatus", "toStatus", "fromLocationId", "toLocationId", "purchaseOrderId", "costDelta", "staffId")
       VALUES ($1, $2, $3, 1, 'DITERIMA', '2026-12-04 09:00', NULL, 'QC', NULL, $4, 'po_pgd_1', $5, $6)`,
      [`ev_${u.id}_1`, u.id, u.serial, locA, u.buy + 10000, STAFF],
    );
    await src.query(
      `INSERT INTO "PurchaseOrderItemSerial" (id, "itemId", serial, "unitId") VALUES ($1, $2, $3, $4)`,
      [`pois_${u.id}`, u.item, u.serial, u.id],
    );
  }
  await src.query(
    inlined(
      `INSERT INTO "UnitEvent" (id, "unitId", serial, seq, type, at, "fromStatus", "toStatus", "fromLocationId", "toLocationId", code, "costDelta", "staffId") VALUES
       ('ev_u_pgd_1_2', 'u_pgd_1', 'SPGD00000001', 2, 'QC_SELESAI', '2026-12-04 10:00', 'QC', 'TERSEDIA', NULL, NULL, NULL, 0, $1),
       ('ev_u_pgd_1_3', 'u_pgd_1', 'SPGD00000001', 3, 'DIPINDAH', '2026-12-04 11:00', 'TERSEDIA', 'TERSEDIA', $2, $3, 'TX-2026/12-000001', 0, $1);
     INSERT INTO "UnitAttribute" (id, "unitId", "attributeId", value) VALUES
       ('ua_pgd_1', 'u_pgd_1', $4, '91'),
       ('ua_pgd_4', 'u_pgd_4', 'attr_pgd_panel', 'IPS');
     INSERT INTO "UnitNote" (id, "unitId", serial, body, "staffId", at) VALUES
       ('un_pgd_4', 'u_pgd_4', 'SPGD00000004', 'dus penyok', $1, '2026-12-04 09:30');
     INSERT INTO "UnitNotePhoto" (id, "noteId", url, "sortOrder", data, "contentType") VALUES
       ('unp_pgd_4', 'un_pgd_4', '', 0, '\\x89504e470d0a1a0a'::bytea, 'image/png');
     INSERT INTO "StockIn" (id, "unitId", "skuId", "purchaseOrderId", "locationId", "rackId", decision, buy, at, "staffId") VALUES
       ('si_pgd_1', 'u_pgd_1', $5, 'po_pgd_1', $2, NULL, 'ACCEPTED', 5000000, '2026-12-04 10:00', $1);
     INSERT INTO "StockMove" (id, "skuId", "locationId", qty, "unitCost", type, at, "refCode", "purchaseOrderId", "poItemId", "staffId") VALUES
       ('sm_pgd_1', 'sku_pgd_monitor', $2, 3, 1000000, 'MASUK', '2026-12-04 09:00', 'PI-PGD-2026/12-000001', 'po_pgd_1', 'poi_pgd_2', $1)`,
      [STAFF, locA, locB, sharedAttr, sharedSku],
    ),
  );

  await src.query(`
    INSERT INTO "AppSetting" (key, value, "updatedAt") VALUES
      ('shop.name', 'Macbook Nusantara Pagedangan', now()),
      ('story.address', 'Pagedangan, Tangerang', now()),
      ('finance.openingCash', '1000000', now()),
      ('battery.goodMin', '85', now());
    INSERT INTO "StoreChange" (collection, "rowKey") VALUES ('pos', 'po_pgd_1'), ('units', 'SPGD00000001');
  `);

  return { locA, locB, rack, sharedSku, sharedSerial };
}

// --- helpers -----------------------------------------------------------

async function store2Counts(): Promise<Record<string, number>> {
  return countRowsInStore(target, "store2");
}

function nonZero(counts: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(counts).filter(([, n]) => n !== 0));
}

async function rejection(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error("expected the move to be refused, but it went through");
}

async function categoriesNamed(names: readonly string[]): Promise<string[]> {
  const { rows } = await tgt.query<{ name: string }>(
    `SELECT name FROM "Category" WHERE name = ANY($1::text[]) ORDER BY name`,
    [names],
  );
  return rows.map((r) => r.name);
}

const ADDED = ["Desk Phone", "Monitor", "Other", "PC"];

// --- a committed move ----------------------------------------------------

describe("a committed move", () => {
  let world: World;
  let report: MoveReport;
  let gsBefore: { db: Record<string, unknown> };
  let gsCountsBefore: Record<string, number>;
  let sharedLocBefore: unknown;
  let sharedSkuBefore: unknown;

  beforeAll(async () => {
    world = await freshWorld();
    // As in production between the release and the move: a master change
    // announced to Pagedangan's feed too, and a superadmin's look around.
    await tgt.query(
      `INSERT INTO "StoreChange" ("storeId", collection, "rowKey") VALUES ('store2', 'suppliers', 'sup_x');
       INSERT INTO "AuditLog" (id, "storeId", at, "staffId", entity, "entityId", action)
       VALUES ('al_pgd_look', 'store2', now(), '${STAFF}', 'Supplier', 'sup_x', 'CREATE')`,
    );
    gsBefore = await snapshotStore(target, { staffId: STAFF, store: "main" });
    gsCountsBefore = await countRowsInStore(target, "main");
    sharedLocBefore = (
      await tgt.query(`SELECT * FROM "Location" WHERE id = $1`, [world.locA])
    ).rows;
    sharedSkuBefore = (
      await tgt.query(`SELECT * FROM "Sku" WHERE id = $1`, [world.sharedSku])
    ).rows;
    report = await movePagedangan({
      source,
      target,
      staffId: STAFF,
      commit: true,
      now: MOVED_AT,
    });
  }, 300_000);

  it("moves the opening stock in as Pagedangan's, with new ids where ids collide", async () => {
    expect(report.committed).toBe(true);
    expect(report.moved["Unit"]).toEqual({ source: 6, moved: 6 });
    expect(report.moved["UnitEvent"]).toEqual({ source: 8, moved: 8 });
    expect(report.moved["PurchaseOrder"]).toEqual({ source: 1, moved: 1 });
    // Two stocked variants and their two products, plus Apple's verified
    // iPads Pagedangan holds (two products, three variants, no stock).
    expect(report.moved["Sku"]).toEqual({ source: 5, moved: 5 });
    expect(report.moved["CatalogModel"]).toEqual({ source: 4, moved: 4 });
    expect(report.moved["Location"]).toEqual({ source: 2, moved: 2 });
    expect(report.moved["Rack"]).toEqual({ source: 1, moved: 1 });
    expect(report.moved["StockMove"]).toEqual({ source: 1, moved: 1 });
    expect(report.moved["Payment"]).toEqual({ source: 1, moved: 1 });

    const units = await tgt.query<{
      id: string;
      serial: string;
      skuId: string;
      locationId: string;
    }>(
      `SELECT id, serial, "skuId", "locationId" FROM "Unit" WHERE "storeId" = 'store2' ORDER BY id`,
    );
    expect(units.rows).toHaveLength(6);
    for (const u of units.rows) {
      expect(u.id.startsWith(MOVED_ID_PREFIX)).toBe(true);
      expect(u.skuId.startsWith(MOVED_ID_PREFIX)).toBe(true);
      expect(u.locationId.startsWith(MOVED_ID_PREFIX)).toBe(true);
    }
    // The same serial is a record in each store.
    const twins = await tgt.query<{ storeId: string }>(
      `SELECT "storeId" FROM "Unit" WHERE serial = $1 ORDER BY "storeId"`,
      [world.sharedSerial],
    );
    expect(twins.rows.map((r) => r.storeId)).toEqual(["main", "store2"]);

    // The rows whose ids both databases share are Gading Serpong's, untouched;
    // Pagedangan's copies sit beside them under new ids.
    expect(
      (await tgt.query(`SELECT * FROM "Location" WHERE id = $1`, [world.locA]))
        .rows,
    ).toEqual(sharedLocBefore);
    expect(
      (await tgt.query(`SELECT * FROM "Sku" WHERE id = $1`, [world.sharedSku]))
        .rows,
    ).toEqual(sharedSkuBefore);
    const copies = await tgt.query<{ id: string; storeId: string }>(
      `SELECT id, "storeId" FROM "Location" WHERE id IN ($1, $2) UNION ALL
       SELECT id, "storeId" FROM "Sku" WHERE id = $3`,
      [
        `${MOVED_ID_PREFIX}${world.locA}`,
        `${MOVED_ID_PREFIX}${world.locB}`,
        `${MOVED_ID_PREFIX}${world.sharedSku}`,
      ],
    );
    expect(copies.rows.map((r) => r.storeId)).toEqual([
      "store2",
      "store2",
      "store2",
    ]);

    // Pagedangan's own copy of Apple's iPads, whole, as its catalogue;
    // Gading Serpong's copy untouched, and never merged with it.
    const apple = await tgt.query<{ t: string; id: string; storeId: string }>(
      `SELECT 'model' AS t, id, "storeId" FROM "CatalogModel" WHERE id LIKE '%apl\\_%'
       UNION ALL SELECT 'axis', a.id, m."storeId" FROM "ModelAxis" a JOIN "CatalogModel" m ON m.id = a."modelId" WHERE a.id LIKE '%apa\\_%'
       UNION ALL SELECT 'value', v.id, m."storeId" FROM "ModelAxisValue" v JOIN "ModelAxis" a ON a.id = v."axisId"
                   JOIN "CatalogModel" m ON m.id = a."modelId" WHERE v.id LIKE '%apv\\_%'
       UNION ALL SELECT 'sku', id, "storeId" FROM "Sku" WHERE id LIKE '%aps\\_%'
       `,
    );
    const byKind = (
      a: { t: string; id: string },
      b: { t: string; id: string },
    ) => (a.t === b.t ? (a.id < b.id ? -1 : 1) : a.t < b.t ? -1 : 1);
    expect([...apple.rows].sort(byKind)).toEqual([
      { t: "axis", id: "apa_gs_ipad10", storeId: "main" },
      { t: "axis", id: "pgd_apa_pgd_air_m2", storeId: "store2" },
      { t: "axis", id: "pgd_apa_pgd_ipad10", storeId: "store2" },
      { t: "model", id: "apl_gs_ipad10", storeId: "main" },
      { t: "model", id: "pgd_apl_pgd_air_m2", storeId: "store2" },
      { t: "model", id: "pgd_apl_pgd_ipad10", storeId: "store2" },
      { t: "sku", id: "aps_gs_ipad10_64", storeId: "main" },
      { t: "sku", id: "pgd_aps_pgd_air_m2_128", storeId: "store2" },
      { t: "sku", id: "pgd_aps_pgd_ipad10_256", storeId: "store2" },
      { t: "sku", id: "pgd_aps_pgd_ipad10_64", storeId: "store2" },
      { t: "value", id: "apv_gs_ipad10_64", storeId: "main" },
      { t: "value", id: "pgd_apv_pgd_air_m2_128", storeId: "store2" },
      { t: "value", id: "pgd_apv_pgd_ipad10_256", storeId: "store2" },
      { t: "value", id: "pgd_apv_pgd_ipad10_64", storeId: "store2" },
    ]);

    // Its warehouses are only the ones its rows name.
    const locs = await tgt.query(
      `SELECT 1 FROM "Location" WHERE "storeId" = 'store2'`,
    );
    expect(locs.rowCount).toBe(2);

    // Not moved, and said so: the rest of the copied catalogue, the change
    // feed, the settings that are not Pagedangan's own.
    expect(report.notMoved["Sku"]).toBeGreaterThan(0);
    expect(report.notMoved["StoreChange"]).toBe(2);
    expect(report.notMoved["AppSetting"]).toBe(2);
  });

  it("adds the master additions once", async () => {
    expect(await categoriesNamed(ADDED)).toEqual(ADDED);
    const sup = await tgt.query(
      `SELECT 1 FROM "Supplier" WHERE name = 'MIX ITEM LOT'`,
    );
    expect(sup.rowCount).toBe(1);
    expect([...report.addedCategories].sort()).toEqual(ADDED);
    expect(report.addedSuppliers).toEqual(["MIX ITEM LOT"]);
    // With what makes them usable: attributes and options, axes, grading.
    const monitor = await tgt.query<{
      attrs: number;
      opts: number;
      axes: number;
      crit: number;
      rules: number;
      ruleopts: number;
    }>(
      `SELECT (SELECT count(*)::int FROM "CategoryAttribute" a WHERE a."categoryId" = c.id) AS attrs,
              (SELECT count(*)::int FROM "CategoryAttributeOption" o JOIN "CategoryAttribute" a ON a.id = o."attributeId" WHERE a."categoryId" = c.id) AS opts,
              (SELECT count(*)::int FROM "CategoryVariantAxis" x WHERE x."categoryId" = c.id) AS axes,
              (SELECT count(*)::int FROM "GradingCriterion" g WHERE g."categoryId" = c.id) AS crit,
              (SELECT count(*)::int FROM "GradingRule" r WHERE r."categoryId" = c.id) AS rules,
              (SELECT count(*)::int FROM "GradingRuleOption" ro JOIN "GradingRule" r ON r.id = ro."ruleId" WHERE r."categoryId" = c.id) AS ruleopts
         FROM "Category" c WHERE c.name = 'Monitor'`,
    );
    expect(monitor.rows[0]).toEqual({
      attrs: 1,
      opts: 2,
      axes: 1,
      crit: 1,
      rules: 1,
      ruleopts: 1,
    });
    // A moved model of a copied category names Gading Serpong's category.
    const model = await tgt.query<{ category: string }>(
      `SELECT c.name AS category FROM "CatalogModel" m JOIN "Category" c ON c.id = m."categoryId"
        WHERE m."storeId" = 'store2' AND m.name = 'Dell P2419H'`,
    );
    expect(model.rows).toEqual([{ category: "Monitor" }]);
  });

  it("keeps the invoice number and continues it", async () => {
    const po = await tgt.query<{
      code: string;
      storeId: string;
      supplier: string;
    }>(
      `SELECT p.code, p."storeId", s.name AS supplier FROM "PurchaseOrder" p
         JOIN "Supplier" s ON s.id = p."supplierId" WHERE p."storeId" = 'store2'`,
    );
    expect(po.rows).toEqual([
      {
        code: "PI-PGD-2026/12-000001",
        storeId: "store2",
        supplier: "MIX ITEM LOT",
      },
    ]);
    const seq = await tgt.query<{ last_value: string }>(
      `SELECT last_value::text FROM doccode_pgd_pi_2026_12`,
    );
    expect(seq.rows[0]?.last_value).toBe("1");
    // An unmarked transfer number gains Pagedangan's mark, and its numbering
    // continues past it too.
    const tx = await tgt.query<{ code: string }>(
      `SELECT e.code FROM "UnitEvent" e JOIN "Unit" u ON u.id = e."unitId"
        WHERE u."storeId" = 'store2' AND e.code IS NOT NULL`,
    );
    expect(tx.rows).toEqual([{ code: "TX-PGD-2026/12-000001" }]);
    const txSeq = await tgt.query<{ last_value: string }>(
      `SELECT last_value::text FROM doccode_pgd_tx_2026_12`,
    );
    expect(txSeq.rows[0]?.last_value).toBe("1");
    const next = await tgt.query<{ code: string }>(
      `SELECT next_doc_code('PI', 'store2') AS code`,
    );
    expect(next.rows[0]?.code).toMatch(/^PI-PGD-\d{4}\/\d{2}-\d{6}$/);
    expect(next.rows[0]?.code).not.toBe("PI-PGD-2026/12-000001");
  });

  it("copies shop identity but never Gading Serpong's opening balances", async () => {
    const keys = await tgt.query<{ key: string; value: string }>(
      `SELECT key, value FROM "AppSetting" WHERE key LIKE 'store2:%' ORDER BY key`,
    );
    expect(keys.rows).toEqual([
      { key: "store2:shop.name", value: "Macbook Nusantara Pagedangan" },
      { key: "store2:story.address", value: "Pagedangan, Tangerang" },
    ]);
    const finance = await tgt.query(
      `SELECT 1 FROM "AppSetting" WHERE key LIKE 'store2:finance.%'`,
    );
    expect(finance.rowCount).toBe(0);
    // A master setting stays the one database's own.
    const battery = await tgt.query(
      `SELECT 1 FROM "AppSetting" WHERE key LIKE '%battery.goodMin' AND value = '85'`,
    );
    expect(battery.rowCount).toBe(0);
  });

  it("leaves every moved unit's projection equal to its ledger", async () => {
    const { rows } = await tgt.query<{
      id: string;
      status: string;
      locationId: string;
      toStatus: string;
      toLocationId: string;
    }>(
      `SELECT u.id, u.status::text, u."locationId", last."toStatus"::text, loc."toLocationId"
         FROM "Unit" u
         JOIN LATERAL (SELECT "toStatus" FROM "UnitEvent" e WHERE e."unitId" = u.id ORDER BY seq DESC LIMIT 1) last ON true
         JOIN LATERAL (SELECT "toLocationId" FROM "UnitEvent" e WHERE e."unitId" = u.id AND "toLocationId" IS NOT NULL
                        ORDER BY seq DESC LIMIT 1) loc ON true
        WHERE u."storeId" = 'store2' ORDER BY u.id`,
    );
    expect(rows).toHaveLength(6);
    for (const r of rows) {
      expect(r.status).toBe(r.toStatus);
      expect(r.locationId).toBe(r.toLocationId);
    }
    const moved = rows.find((r) => r.id === `${MOVED_ID_PREFIX}u_pgd_1`);
    expect(moved?.locationId).toBe(`${MOVED_ID_PREFIX}${world.locB}`);
    expect(moved?.status).toBe("TERSEDIA");
    // Every child row reaches the moved unit, the moved invoice, the moved shelf.
    const unit = await tgt.query<{
      rackId: string;
      poItemId: string;
      purchaseOrderId: string;
    }>(
      `SELECT "rackId", "poItemId", "purchaseOrderId" FROM "Unit" WHERE id = $1`,
      [`${MOVED_ID_PREFIX}u_pgd_1`],
    );
    expect(unit.rows[0]).toEqual({
      rackId: `${MOVED_ID_PREFIX}${world.rack}`,
      poItemId: `${MOVED_ID_PREFIX}poi_pgd_1`,
      purchaseOrderId: `${MOVED_ID_PREFIX}po_pgd_1`,
    });
    const photo = await tgt.query<{ data: Buffer }>(
      `SELECT data FROM "UnitNotePhoto" WHERE id = $1`,
      [`${MOVED_ID_PREFIX}unp_pgd_4`],
    );
    expect(photo.rows[0]?.data.toString("hex")).toBe("89504e470d0a1a0a");
    const audit = await tgt.query<{
      storeId: string;
      entity: string;
      entityId: string;
      action: string;
      after: string;
      staffId: string;
    }>(
      `SELECT "storeId", entity, "entityId", action::text, after, "staffId" FROM "AuditLog" WHERE entity = 'Store'`,
    );
    expect(audit.rows).toEqual([
      {
        storeId: "store2",
        entity: "Store",
        entityId: "store2",
        action: "CREATE",
        after: "moved: 6 units, 5 variants, 1 invoices",
        staffId: STAFF,
      },
    ]);
  });

  it("refuses to move twice", async () => {
    const before = await store2Counts();
    const e = await rejection(
      movePagedangan({
        source,
        target,
        staffId: STAFF,
        commit: true,
        now: MOVED_AT,
      }),
    );
    expect(e).toBeInstanceOf(MoveRefusedError);
    expect(e.message).toMatch(/already/);
    expect(await store2Counts()).toEqual(before);
    expect(await categoriesNamed(["Monitor"])).toEqual(["Monitor"]);
  });

  it("leaves Gading Serpong's data exactly as it was", async () => {
    const after = await snapshotStore(target, {
      staffId: STAFF,
      store: "main",
    });
    for (const [name, rows] of Object.entries(gsBefore.db)) {
      const scope = (
        COLLECTION_SCOPE as Record<string, { kind: string } | undefined>
      )[name];
      if (scope?.kind === "master") {
        // Shared lists gain Pagedangan's additions; nothing already there changes.
        const now = new Set(
          (after.db[name] as unknown[]).map((r) => comparable(r)),
        );
        for (const r of rows as unknown[])
          expect(now.has(comparable(r)), `${name}: ${comparable(r)}`).toBe(
            true,
          );
      } else {
        expect(comparable(after.db[name]), name).toBe(comparable(rows));
      }
    }
    const counts = await countRowsInStore(target, "main");
    expect(counts).toEqual(gsCountsBefore);
  });
});

// --- a dry run -----------------------------------------------------------

describe("a dry run", () => {
  it("writes nothing on a dry run, and reports the same counts", async () => {
    await freshWorld();
    const settingsBefore = await tgt.query(
      `SELECT key FROM "AppSetting" ORDER BY key`,
    );
    const dry = await movePagedangan({
      source,
      target,
      staffId: STAFF,
      commit: false,
      now: MOVED_AT,
    });
    expect(dry.committed).toBe(false);
    expect(nonZero(await store2Counts())).toEqual({});
    expect(await categoriesNamed(ADDED)).toEqual([]);
    expect(
      (await tgt.query(`SELECT 1 FROM "Supplier" WHERE name = 'MIX ITEM LOT'`))
        .rowCount,
    ).toBe(0);
    expect(
      (await tgt.query(`SELECT key FROM "AppSetting" ORDER BY key`)).rows,
    ).toEqual(settingsBefore.rows);
    expect(
      (await tgt.query(`SELECT 1 FROM "AuditLog" WHERE entity = 'Store'`))
        .rowCount,
    ).toBe(0);

    const real = await movePagedangan({
      source,
      target,
      staffId: STAFF,
      commit: true,
      now: MOVED_AT,
    });
    expect(real.committed).toBe(true);
    expect({ ...dry, committed: true }).toEqual(real);
  }, 300_000);
});

// --- refusals ------------------------------------------------------------

describe("refusals", () => {
  it("refuses a source that recorded a sale", async () => {
    const world = await freshWorld();
    await src.query(
      `INSERT INTO "Order" (id, code, ts, platform, fulfill, status, subtotal, discount, extra, total, "paidTotal",
          cogs, "tradeCredit", "belowFloor", "soldById", "locationId")
       VALUES ('ord_pgd_1', 'SI-2026/12-000001', now(), (enum_range(NULL::"Platform"))[1],
          (enum_range(NULL::"Fulfillment"))[1], (enum_range(NULL::"OrderStatus"))[1],
          0, 0, 0, 0, 0, 0, 0, false, $1, $2)`,
      [STAFF, world.locA],
    );
    const e = await rejection(
      movePagedangan({
        source,
        target,
        staffId: STAFF,
        commit: true,
        now: MOVED_AT,
      }),
    );
    expect(e).toBeInstanceOf(MoveRefusedError);
    expect(e.message).toMatch(/Order/);
    expect(nonZero(await store2Counts())).toEqual({});
    expect(await categoriesNamed(ADDED)).toEqual([]);
  }, 300_000);

  it("refuses when Pagedangan changed during the move", async () => {
    await freshWorld();
    const e = await rejection(
      movePagedangan({
        source,
        target,
        staffId: STAFF,
        commit: true,
        now: MOVED_AT,
        onBeforeCommit: async () => {
          await src.query(
            `INSERT INTO "StoreChange" (collection, "rowKey") VALUES ('units', 'SPGD00000007')`,
          );
        },
      }),
    );
    expect(e).toBeInstanceOf(MoveRefusedError);
    expect(e.message).toMatch(/Pagedangan changed during the move/);
    expect(nonZero(await store2Counts())).toEqual({});
    expect(await categoriesNamed(ADDED)).toEqual([]);
    expect(
      (await tgt.query(`SELECT 1 FROM "AppSetting" WHERE key LIKE 'store2:%'`))
        .rowCount,
    ).toBe(0);
  }, 300_000);
});
