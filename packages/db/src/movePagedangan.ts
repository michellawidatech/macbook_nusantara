/**
 * Moving Pagedangan in (docs/superpowers/specs/2026-12-04-one-database-stores-design.md,
 * "Moving Pagedangan in"): its opening stock leaves its own database
 * (`nusantara_pos_store2`, the two-database era) and becomes store `store2`
 * of the one database (`nusantara_pos_prod`).
 *
 * Both databases began as copies of one shop, so a row Pagedangan holds may
 * carry the very id of a Gading Serpong row — its warehouses and catalogue
 * are Gading Serpong's, copied. Every store-owned row that moves is therefore
 * inserted as `pgd_<its id>`, and every foreign key is rewritten through
 * that map; master rows (categories, suppliers, payment methods, reasons,
 * accounts) are matched by their natural key and added only when missing.
 *
 * - The source is only READ, in one REPEATABLE READ, READ ONLY transaction,
 *   by named columns: it stays at migration 20261204120000_stores (no
 *   `storeId` anywhere), so nothing here may assume today's schema of it.
 * - The target is written in ONE transaction holding the store commit lock.
 *   `commit: false` runs the very same transaction and rolls it back after
 *   every check: a dry run is the move, minus the COMMIT.
 * - It refuses a source that recorded anything beyond its opening stock
 *   (a sale, a customer, money), a target where Pagedangan already has rows,
 *   and a source that changed while it ran.
 * - Before it commits it counts: Pagedangan's rows per model equal what was
 *   selected, every moved unit's projection equals its ledger, and Gading
 *   Serpong's counts are what they were.
 */
import { Prisma, type PrismaClient, type Tx } from "./client.js";
import { takeStoreLock } from "./store/context.js";
import {
  OWNERSHIP,
  countRowsInStore,
  storeOwnedModels,
} from "./storeOwnership.js";
import type { StoreKey } from "./stores.js";

export const MOVED_ID_PREFIX = "pgd_";

const STORE: StoreKey = "store2";
const MARK = "PGD";

export interface MoveInput {
  /** nusantara_pos_store2; raw queries only (it stays at migration 20261204120000_stores). */
  readonly source: PrismaClient;
  /** nusantara_pos_prod, or a rehearsal copy. */
  readonly target: PrismaClient;
  /** Who ran it — the one AuditLog line. */
  readonly staffId: string;
  /** false: the very same transaction, rolled back after the checks. */
  readonly commit: boolean;
  readonly now?: Date;
  /** Tests only: runs after the checks, before the source is looked at again. */
  readonly onBeforeCommit?: () => Promise<void>;
}

export interface MoveReport {
  /** Per model: rows selected from the source, rows Pagedangan holds after the move. */
  readonly moved: Readonly<Record<string, { source: number; moved: number }>>;
  readonly addedCategories: readonly string[];
  readonly addedSuppliers: readonly string[];
  /** Attributes added to a category the one database already had (`Category.key`). */
  readonly addedAttributes: readonly string[];
  /** Per model: source rows the move leaves behind. */
  readonly notMoved: Readonly<Record<string, number>>;
  readonly committed: boolean;
}

export class MoveRefusedError extends Error {
  override readonly name = "MoveRefusedError";
}

/** A source row: every column as its text form, the way Postgres prints it. */
type Row = Record<string, string | null>;
type Model = Prisma.ModelName;

/**
 * Anything here means Pagedangan did more than receive its opening stock —
 * the move carries stock, not trade, and would silently drop it.
 */
const REFUSED_IF_ANY: readonly Model[] = [
  "Order",
  "Customer",
  "Reservation",
  "OpnameSession",
  "ServiceVisit",
  "Expense",
  "ManualIncome",
  "Settlement",
  "SupplierDeposit",
  "CustomerPurchase",
  "UnitReturn",
  "SupplierReturn",
  "Reconciliation",
  "ChangeRequest",
  "WarrantyClaim",
];

/** The store-owned and child models that move, parents before children. */
const MOVED: readonly Model[] = [
  "Location",
  "Rack",
  "CatalogModel",
  "ModelIdentifier",
  "ModelAxis",
  "ModelAxisValue",
  "ModelPhoto",
  "Sku",
  "SkuAxisValue",
  "PurchaseOrder",
  "PurchaseOrderItem",
  "PurchaseOrderFee",
  "PurchaseOrderPackage",
  "ArrivalPhoto",
  "Unit",
  "PurchaseOrderItemSerial",
  "UnitAttribute",
  "UnitWriteDown",
  "UnitEvent",
  "UnitNote",
  "UnitNotePhoto",
  "StockIn",
  "StockAdjustment",
  "StockMove",
  "Payment",
  "PaymentLog",
];

/** Master models a category brings with it when the one database lacks it. */
const CATEGORY_PARTS: readonly Model[] = [
  "CategoryAttribute",
  "CategoryAttributeOption",
  "CategoryVariantAxis",
  "GradingCriterion",
  "GradingOption",
  "GradingRule",
  "GradingRuleOption",
];

/** Apple-verified products (2026-12-05): `apl_` models, carried whole, stock or not. */
const APPLE_MODELS = "apl\\_%";

/**
 * Pagedangan rows the one database may hold before the move: its change
 * feed (every master change is announced to both stores) and its Activity.
 */
const BEFORE_THE_MOVE: ReadonlySet<string> = new Set([
  "StoreChange",
  "AuditLog",
]);

/** Settings that are a store's own (plan rulings): shop identity and the price-list story. */
const OWN_SETTINGS = /^(shop|story)\./;

const q = (identifier: string) => `"${identifier.replace(/"/g, '""')}"`;

// --- document codes --------------------------------------------------------

const UNMARKED_CODE = /^([A-Z]{2,4})-(\d{4}\/\d{2}-\d{6,18})$/;
const MARKED_CODE = new RegExp(`^[A-Z]{2,4}-${MARK}-\\d{4}/\\d{2}-\\d{6,18}$`);

/** `PI-2026/12-000001` → `PI-PGD-2026/12-000001`; a marked code is kept. */
export function markedCode(code: string): string {
  const m = UNMARKED_CODE.exec(code);
  return m === null ? code : `${m[1]}-${MARK}-${m[2]}`;
}

// --- the schema, as Prisma knows it -----------------------------------------

interface Relation {
  readonly column: string;
  readonly to: Model;
  readonly toField: string;
}

function relationsOf(model: Model): Relation[] {
  const m = Prisma.dmmf.datamodel.models.find((x) => x.name === model);
  if (m === undefined) throw new Error(`movePagedangan: no model ${model}`);
  return m.fields.flatMap((f) => {
    const from = f.relationFromFields ?? [];
    const to = f.relationToFields ?? [];
    if (f.kind !== "object" || from.length === 0) return [];
    return from.map((column, i) => ({
      column,
      to: f.type as Model,
      toField: to[i] ?? "",
    }));
  });
}

// --- reading the source ------------------------------------------------------

interface Columns {
  /** Read from the source and written to the target. */
  readonly read: readonly string[];
}

async function columnsOf(
  db: Tx | PrismaClient,
  table: string,
): Promise<Map<string, { nullable: boolean; hasDefault: boolean }>> {
  const rows = await db.$queryRaw<
    { name: string; nullable: boolean; has_default: boolean }[]
  >`SELECT column_name AS name, is_nullable = 'YES' AS nullable,
           column_default IS NOT NULL AS has_default
      FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = ${table}`;
  return new Map(
    rows.map((r) => [
      r.name,
      { nullable: r.nullable, hasDefault: r.has_default },
    ]),
  );
}

/**
 * What to read of a table: the target's columns that the source also has.
 * `storeId` is the move's to write; any other target column the source lacks
 * must be one the target can fill itself.
 */
async function plan(
  src: Tx,
  tgt: Tx | PrismaClient,
  table: string,
): Promise<Columns> {
  const [have, want] = await Promise.all([
    columnsOf(src, table),
    columnsOf(tgt, table),
  ]);
  if (have.size === 0)
    throw new Error(`movePagedangan: the source has no table ${table}`);
  const read: string[] = [];
  for (const [name, c] of want) {
    if (name === "storeId") continue;
    if (have.has(name)) read.push(name);
    else if (!c.nullable && !c.hasDefault) {
      throw new Error(
        `movePagedangan: the source's ${table} has no ${name}, which the target needs`,
      );
    }
  }
  return { read: read.sort() };
}

async function select(
  src: Tx,
  table: string,
  cols: Columns,
  where = "",
  ...params: unknown[]
): Promise<Row[]> {
  const list = cols.read.map((c) => `t.${q(c)}::text AS ${q(c)}`).join(", ");
  const order = cols.read.includes("id") ? `t."id"` : `t."key"`;
  return src.$queryRawUnsafe<Row[]>(
    `SELECT ${list} FROM ${q(table)} t ${where} ORDER BY ${order}`,
    ...params,
  );
}

function ids(rows: readonly Row[], ...columns: string[]): string[] {
  const out = new Set<string>();
  for (const r of rows) {
    for (const c of columns) {
      const v = r[c];
      if (v !== null && v !== undefined) out.add(v);
    }
  }
  return [...out].sort();
}

interface Selected {
  readonly columns: Map<string, Columns>;
  readonly rows: Map<Model, Row[]>;
  readonly master: Map<Model, Row[]>;
  readonly settings: Row[];
  readonly sourceCounts: Map<string, number>;
  readonly lastChange: string;
}

async function refusals(src: Tx): Promise<void> {
  const found: string[] = [];
  for (const table of REFUSED_IF_ANY) {
    const [r] = await src.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT count(*) AS n FROM ${q(table)}`,
    );
    const n = Number(r?.n ?? 0);
    if (n > 0) found.push(`${table}: ${n}`);
  }
  const [p] = await src.$queryRawUnsafe<{ n: bigint }[]>(
    `SELECT count(*) AS n FROM "Payment" WHERE "poId" IS NULL`,
  );
  const payments = Number(p?.n ?? 0);
  if (payments > 0) found.push(`Payment without an invoice: ${payments}`);
  if (found.length > 0) {
    throw new MoveRefusedError(
      `Pagedangan's database recorded more than its opening stock (${found.join(", ")}) — the move carries opening stock only; nothing was written.`,
    );
  }
}

async function readSource(
  source: PrismaClient,
  target: PrismaClient,
): Promise<Selected> {
  return source.$transaction(
    async (src) => {
      await src.$executeRawUnsafe(`SET TRANSACTION READ ONLY`);
      await refusals(src);
      const [change] = await src.$queryRawUnsafe<{ id: string }[]>(
        `SELECT coalesce(max(id), 0)::text AS id FROM "StoreChange"`,
      );
      const lastChange = change?.id ?? "0";

      // Column lists are read off both schemas; the target's outside its
      // transaction, which is fine — migrations do not run during a move.
      const columns = new Map<string, Columns>();
      const tables = [
        ...MOVED,
        "Category",
        "Supplier",
        ...CATEGORY_PARTS,
        "PaymentMethod",
        "Reason",
        "AppSetting",
      ];
      for (const t of tables) columns.set(t, await plan(src, target, t));
      const cols = (t: string): Columns => columns.get(t)!;
      const rows = new Map<Model, Row[]>();
      const all = (t: Model) => select(src, t, cols(t));
      const by = (t: Model, column: string, values: readonly string[]) =>
        select(src, t, cols(t), `WHERE t.${q(column)} = ANY($1::text[])`, [
          ...values,
        ]);

      // Every unit and its ledger.
      rows.set("Unit", await all("Unit"));
      const units = ids(rows.get("Unit")!, "id");
      for (const t of [
        "UnitEvent",
        "UnitAttribute",
        "UnitNote",
        "UnitWriteDown",
      ] as const) {
        rows.set(t, await by(t, "unitId", units));
      }
      rows.set(
        "UnitNotePhoto",
        await by("UnitNotePhoto", "noteId", ids(rows.get("UnitNote")!, "id")),
      );
      rows.set("StockIn", await all("StockIn"));
      rows.set("StockAdjustment", await all("StockAdjustment"));

      // Every invoice and what hangs off it, its payments among it.
      rows.set("PurchaseOrder", await all("PurchaseOrder"));
      const pos = ids(rows.get("PurchaseOrder")!, "id");
      for (const t of [
        "PurchaseOrderItem",
        "PurchaseOrderFee",
        "PurchaseOrderPackage",
        "ArrivalPhoto",
      ] as const) {
        rows.set(t, await by(t, "poId", pos));
      }
      rows.set(
        "PurchaseOrderItemSerial",
        await by(
          "PurchaseOrderItemSerial",
          "itemId",
          ids(rows.get("PurchaseOrderItem")!, "id"),
        ),
      );
      rows.set("Payment", await by("Payment", "poId", pos));
      rows.set(
        "PaymentLog",
        await by("PaymentLog", "paymentId", ids(rows.get("Payment")!, "id")),
      );
      rows.set("StockMove", await all("StockMove"));

      // Apple's verified catalogue (owner, 2026-12-05): every `apl_` product
      // Pagedangan holds, with all its variants, stocked or not. Gading
      // Serpong has its own copy under other ids; the two are never merged.
      const appleModels = ids(
        await select(
          src,
          "CatalogModel",
          cols("CatalogModel"),
          `WHERE t."id" LIKE $1`,
          APPLE_MODELS,
        ),
        "id",
      );
      const appleSkus = ids(await by("Sku", "modelId", appleModels), "id");

      // The variants those name — and any they were merged into — and their products.
      let skuIds = new Set([
        ...ids(rows.get("Unit")!, "skuId"),
        ...ids(rows.get("PurchaseOrderItem")!, "skuId"),
        ...ids(rows.get("StockMove")!, "skuId"),
        ...ids(rows.get("StockIn")!, "skuId"),
        ...appleSkus,
      ]);
      let skus: Row[] = [];
      for (;;) {
        skus = await by("Sku", "id", [...skuIds].sort());
        const more = ids(skus, "mergedIntoId").filter((id) => !skuIds.has(id));
        if (more.length === 0) break;
        skuIds = new Set([...skuIds, ...more]);
      }
      rows.set("Sku", skus);
      rows.set(
        "SkuAxisValue",
        await by("SkuAxisValue", "skuId", ids(skus, "id")),
      );
      const models = [
        ...new Set([...ids(skus, "modelId"), ...appleModels]),
      ].sort();
      rows.set("CatalogModel", await by("CatalogModel", "id", models));
      for (const t of ["ModelIdentifier", "ModelAxis", "ModelPhoto"] as const) {
        rows.set(t, await by(t, "modelId", models));
      }
      rows.set(
        "ModelAxisValue",
        await by("ModelAxisValue", "axisId", ids(rows.get("ModelAxis")!, "id")),
      );

      // The warehouses those name, with every shelf of them.
      const namedRacks = await by("Rack", "id", [
        ...new Set([
          ...ids(rows.get("Unit")!, "rackId"),
          ...ids(rows.get("StockIn")!, "rackId"),
        ]),
      ]);
      const locations = [
        ...new Set([
          ...ids(rows.get("Unit")!, "locationId"),
          ...ids(rows.get("UnitEvent")!, "fromLocationId", "toLocationId"),
          ...ids(rows.get("PurchaseOrder")!, "locationId"),
          ...ids(rows.get("StockMove")!, "locationId"),
          ...ids(rows.get("StockIn")!, "locationId"),
          ...ids(namedRacks, "locationId"),
        ]),
      ].sort();
      rows.set("Location", await by("Location", "id", locations));
      rows.set("Rack", await by("Rack", "locationId", locations));

      // Master rows, whole: they are small, and matched by natural key.
      const master = new Map<Model, Row[]>();
      for (const t of [
        "Category",
        "Supplier",
        ...CATEGORY_PARTS,
        "PaymentMethod",
        "Reason",
      ] as Model[]) {
        master.set(t, await all(t));
      }
      const settings = (await all("AppSetting")).filter((r) =>
        OWN_SETTINGS.test(r["key"] ?? ""),
      );

      // What the source holds, so the report can say what stays behind.
      const sourceCounts = new Map<string, number>();
      for (const t of [...storeOwnedModels(), "AppSetting"]) {
        const [exists] = await src.$queryRawUnsafe<{ ok: boolean }[]>(
          `SELECT to_regclass($1) IS NOT NULL AS ok`,
          `public.${q(t)}`,
        );
        if (exists?.ok !== true) continue;
        const [r] = await src.$queryRawUnsafe<{ n: bigint }[]>(
          `SELECT count(*) AS n FROM ${q(t)}`,
        );
        sourceCounts.set(t, Number(r?.n ?? 0));
      }
      return { columns, rows, master, settings, sourceCounts, lastChange };
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      maxWait: 30_000,
      timeout: 600_000,
    },
  );
}

// --- writing the target ------------------------------------------------------

async function insert(
  tx: Tx,
  table: string,
  cols: Columns,
  rows: readonly Row[],
  store: StoreKey | null,
): Promise<void> {
  if (rows.length === 0) return;
  const names = [...cols.read, ...(store === null ? [] : ["storeId"])];
  const payload = rows.map((r) => {
    const out: Row = {};
    for (const c of cols.read) out[c] = r[c] ?? null;
    if (store !== null) out["storeId"] = store;
    return out;
  });
  const list = names.map(q).join(", ");
  await tx.$executeRawUnsafe(
    `INSERT INTO ${q(table)} (${list}) SELECT ${list} FROM jsonb_populate_recordset(NULL::${q(table)}, $1::jsonb)`,
    JSON.stringify(payload),
  );
}

/** A master row's id in the target: its own when free, `pgd_` when taken. */
async function freeIds(
  tx: Tx,
  table: string,
  sourceIds: readonly string[],
): Promise<Map<string, string>> {
  const taken = await tx.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id FROM ${q(table)} WHERE id = ANY($1::text[])`,
    [...sourceIds],
  );
  const used = new Set(taken.map((r) => r.id));
  return new Map(
    sourceIds.map((id) => [id, used.has(id) ? `${MOVED_ID_PREFIX}${id}` : id]),
  );
}

type IdMaps = Map<Model, Map<string, string>>;

function mapOf(maps: IdMaps, model: Model): Map<string, string> {
  let m = maps.get(model);
  if (m === undefined) {
    m = new Map();
    maps.set(model, m);
  }
  return m;
}

/** A copy of `row` with its id and every foreign key in the target's terms. */
function remap(model: Model, row: Row, maps: IdMaps): Row {
  const out: Row = { ...row };
  for (const rel of relationsOf(model)) {
    if (rel.column === "storeId" || rel.toField === "storeId") continue;
    const value = row[rel.column];
    if (value === null || value === undefined) continue;
    const mapped =
      rel.toField === "id" ? maps.get(rel.to)?.get(value) : undefined;
    if (mapped === undefined) {
      throw new MoveRefusedError(
        `${model} ${row["id"] ?? ""} names ${rel.to} ${value}, which the move cannot carry or find in the one database; nothing was written.`,
      );
    }
    out[rel.column] = mapped;
  }
  const id = row["id"];
  const own =
    id === null || id === undefined ? undefined : maps.get(model)?.get(id);
  if (own === undefined)
    throw new Error(
      `movePagedangan: ${model} ${id ?? "?"} has no id in the target`,
    );
  out["id"] = own;
  return out;
}

class DryRun extends Error {
  constructor(readonly report: MoveReport) {
    super("dry run — rolled back");
  }
}

export async function movePagedangan(input: MoveInput): Promise<MoveReport> {
  const now = input.now ?? new Date();
  const sel = await readSource(input.source, input.target);
  const cols = (t: string): Columns => sel.columns.get(t)!;
  const rowsOf = (t: Model): Row[] => sel.rows.get(t) ?? [];
  const masterOf = (t: Model): Row[] => sel.master.get(t) ?? [];

  try {
    return await input.target.$transaction(
      async (tx) => {
        await takeStoreLock(tx);

        // --- 1. Refuse a second move --------------------------------------
        // Pagedangan's change feed and Activity may hold rows already: a
        // master change is announced to both stores, and a superadmin may
        // have looked in. Anything else of Pagedangan's means it is here.
        const store2Before = await countRowsInStore(tx, STORE);
        const already = Object.entries(store2Before).filter(
          ([m, n]) => n > 0 && !BEFORE_THE_MOVE.has(m),
        );
        const [line] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM "AuditLog"
           WHERE "storeId" = ${STORE} AND entity = 'Store' AND "entityId" = ${STORE} AND action = 'CREATE'
           LIMIT 1`;
        if (line !== undefined)
          already.push(["AuditLog (the move's own line)", 1]);
        if (already.length > 0) {
          throw new MoveRefusedError(
            `Pagedangan is already moved: the one database holds its ${already
              .map(([m, n]) => `${m} (${n})`)
              .join(", ")}; nothing was written.`,
          );
        }
        const prefixed = sel.settings.map((s) => `${STORE}:${s["key"]}`);
        const clash = await tx.$queryRawUnsafe<{ key: string }[]>(
          `SELECT key FROM "AppSetting" WHERE key = ANY($1::text[])`,
          prefixed,
        );
        if (clash.length > 0) {
          throw new MoveRefusedError(
            `Pagedangan is already moved: the one database has ${clash.map((c) => c.key).join(", ")}; nothing was written.`,
          );
        }
        const [mover] = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM "Staff" WHERE id = ${input.staffId}`;
        if (mover === undefined)
          throw new MoveRefusedError(
            `no account ${input.staffId} in the one database`,
          );
        const gsBefore = await countRowsInStore(tx, "main");

        const maps: IdMaps = new Map();

        // --- 3. Master rows by natural key ----------------------------------
        // Accounts: the same people, the same ids (they were copied in).
        const staffIds = new Set<string>();
        for (const t of MOVED) {
          for (const rel of relationsOf(t)) {
            if (rel.to === "Staff")
              for (const v of ids(rowsOf(t), rel.column)) staffIds.add(v);
          }
        }
        const staff = await tx.$queryRawUnsafe<{ id: string }[]>(
          `SELECT id FROM "Staff" WHERE id = ANY($1::text[])`,
          [...staffIds],
        );
        const staffMap = mapOf(maps, "Staff");
        for (const s of staff) staffMap.set(s.id, s.id);
        const missingStaff = [...staffIds].filter((id) => !staffMap.has(id));
        if (missingStaff.length > 0) {
          throw new MoveRefusedError(
            `Pagedangan's rows name accounts the one database does not have: ${missingStaff.join(", ")}; nothing was written.`,
          );
        }

        // Payment methods by code, reasons by (activity, label): never added.
        const methods = await tx.$queryRaw<
          { id: string; code: string }[]
        >`SELECT id, code FROM "PaymentMethod"`;
        const methodByCode = new Map(methods.map((m) => [m.code, m.id]));
        for (const m of masterOf("PaymentMethod")) {
          const to = methodByCode.get(m["code"] ?? "");
          if (to !== undefined) mapOf(maps, "PaymentMethod").set(m["id"]!, to);
        }
        const reasons = await tx.$queryRaw<
          { id: string; activity: string; label: string }[]
        >`
          SELECT id, activity::text AS activity, label FROM "Reason"`;
        const reasonByKey = new Map(
          reasons.map((r) => [`${r.activity}\u0000${r.label}`, r.id]),
        );
        for (const r of masterOf("Reason")) {
          const to = reasonByKey.get(`${r["activity"]}\u0000${r["label"]}`);
          if (to !== undefined) mapOf(maps, "Reason").set(r["id"]!, to);
        }

        // Categories by name; a missing one comes with its attributes,
        // options, axes and grading. One whose id the one database has under
        // another name is that category, renamed since the copy.
        const categories = await tx.$queryRaw<
          { id: string; name: string }[]
        >`SELECT id, name FROM "Category"`;
        const categoryByName = new Map(categories.map((c) => [c.name, c.id]));
        const categoryIds = new Set(categories.map((c) => c.id));
        const newCategories = masterOf("Category").filter(
          (c) => !categoryByName.has(c["name"]!) && !categoryIds.has(c["id"]!),
        );
        const categoryMap = mapOf(maps, "Category");
        for (const c of masterOf("Category")) {
          const to =
            categoryByName.get(c["name"]!) ??
            (categoryIds.has(c["id"]!) ? c["id"]! : undefined);
          if (to !== undefined) categoryMap.set(c["id"]!, to);
        }
        const newCategoryIds = await freeIds(
          tx,
          "Category",
          ids(newCategories, "id"),
        );
        for (const [from, to] of newCategoryIds) categoryMap.set(from, to);
        const addedCategories = newCategories.map((c) => c["name"]!).sort();

        // The parts of a new category, each table's rows under free ids.
        const parentOf: Readonly<Record<string, readonly [string, Model]>> = {
          CategoryAttribute: ["categoryId", "Category"],
          CategoryAttributeOption: ["attributeId", "CategoryAttribute"],
          CategoryVariantAxis: ["categoryId", "Category"],
          GradingCriterion: ["categoryId", "Category"],
          GradingOption: ["criterionId", "GradingCriterion"],
          GradingRule: ["categoryId", "Category"],
          GradingRuleOption: ["ruleId", "GradingRule"],
        };
        const newParts = new Map<Model, Row[]>();
        const isNew = new Map<Model, Set<string>>([
          ["Category", new Set(newCategoryIds.keys())],
        ]);
        for (const t of CATEGORY_PARTS) {
          const [column, parent] = parentOf[t]!;
          const parents = isNew.get(parent) ?? new Set<string>();
          const rows = masterOf(t).filter((r) => parents.has(r[column] ?? ""));
          newParts.set(t, rows);
          isNew.set(t, new Set(ids(rows, "id")));
          for (const [from, to] of await freeIds(tx, t, ids(rows, "id")))
            mapOf(maps, t).set(from, to);
        }

        // Attributes of a category both have: by (category, key). One a
        // moved unit names and the one database lacks is added.
        const attrs = await tx.$queryRaw<
          { id: string; categoryId: string; key: string }[]
        >`
          SELECT id, "categoryId", key FROM "CategoryAttribute"`;
        const attrByKey = new Map(
          attrs.map((a) => [`${a.categoryId}\u0000${a.key}`, a.id]),
        );
        const attrMap = mapOf(maps, "CategoryAttribute");
        const named = new Set(ids(rowsOf("UnitAttribute"), "attributeId"));
        const addedAttrRows: Row[] = [];
        const addedAttributes: string[] = [];
        for (const a of masterOf("CategoryAttribute")) {
          if (attrMap.has(a["id"]!)) continue; // a new category's
          const category = categoryMap.get(a["categoryId"]!);
          if (category === undefined) continue;
          const to = attrByKey.get(`${category}\u0000${a["key"]}`);
          if (to !== undefined) attrMap.set(a["id"]!, to);
          else if (named.has(a["id"]!)) addedAttrRows.push(a);
        }
        for (const [from, to] of await freeIds(
          tx,
          "CategoryAttribute",
          ids(addedAttrRows, "id"),
        )) {
          attrMap.set(from, to);
        }
        const categoryName = new Map(
          masterOf("Category").map((c) => [c["id"]!, c["name"]!]),
        );
        for (const a of addedAttrRows)
          addedAttributes.push(
            `${categoryName.get(a["categoryId"]!) ?? a["categoryId"]}.${a["key"]}`,
          );
        const addedAttrIds = new Set(ids(addedAttrRows, "id"));
        const addedOptions = masterOf("CategoryAttributeOption").filter((o) =>
          addedAttrIds.has(o["attributeId"] ?? ""),
        );
        for (const [from, to] of await freeIds(
          tx,
          "CategoryAttributeOption",
          ids(addedOptions, "id"),
        )) {
          mapOf(maps, "CategoryAttributeOption").set(from, to);
        }

        // Suppliers by name; a missing one is added.
        const suppliers = await tx.$queryRaw<
          { id: string; name: string; code: string | null }[]
        >`
          SELECT id, name, code FROM "Supplier"`;
        const supplierByName = new Map(suppliers.map((s) => [s.name, s.id]));
        const supplierIds = new Set(suppliers.map((s) => s.id));
        const supplierCodes = new Set(
          suppliers.flatMap((s) => (s.code === null ? [] : [s.code.trim()])),
        );
        const newSuppliers = masterOf("Supplier").filter(
          (s) => !supplierByName.has(s["name"]!) && !supplierIds.has(s["id"]!),
        );
        const supplierMap = mapOf(maps, "Supplier");
        for (const s of masterOf("Supplier")) {
          const to =
            supplierByName.get(s["name"]!) ??
            (supplierIds.has(s["id"]!) ? s["id"]! : undefined);
          if (to !== undefined) supplierMap.set(s["id"]!, to);
        }
        for (const s of newSuppliers) {
          const code = s["code"]?.trim();
          if (code !== undefined && code !== "" && supplierCodes.has(code)) {
            throw new MoveRefusedError(
              `Pagedangan's supplier ${s["name"]} has the code ${code}, which another supplier already has; nothing was written.`,
            );
          }
        }
        for (const [from, to] of await freeIds(
          tx,
          "Supplier",
          ids(newSuppliers, "id"),
        ))
          supplierMap.set(from, to);
        const addedSuppliers = newSuppliers.map((s) => s["name"]!).sort();

        // --- 4. Every moved row as `pgd_<id>` -------------------------------
        for (const t of MOVED) {
          const m = mapOf(maps, t);
          for (const id of ids(rowsOf(t), "id"))
            m.set(id, `${MOVED_ID_PREFIX}${id}`);
        }

        // Master inserts, then the store's rows, parents first.
        await insert(
          tx,
          "Category",
          cols("Category"),
          newCategories.map((r) => remap("Category", r, maps)),
          null,
        );
        for (const t of CATEGORY_PARTS) {
          await insert(
            tx,
            t,
            cols(t),
            (newParts.get(t) ?? []).map((r) => remap(t, r, maps)),
            null,
          );
        }
        await insert(
          tx,
          "CategoryAttribute",
          cols("CategoryAttribute"),
          addedAttrRows.map((r) => remap("CategoryAttribute", r, maps)),
          null,
        );
        await insert(
          tx,
          "CategoryAttributeOption",
          cols("CategoryAttributeOption"),
          addedOptions.map((r) => remap("CategoryAttributeOption", r, maps)),
          null,
        );
        await insert(
          tx,
          "Supplier",
          cols("Supplier"),
          newSuppliers.map((r) => remap("Supplier", r, maps)),
          null,
        );

        // --- 5. Codes: marked, and their numbering moved past them ----------
        const codes = new Set<string>();
        const coded =
          (t: Model, column: string, required: boolean) =>
          (row: Row): Row => {
            const v = row[column];
            if (v === null || v === undefined) return row;
            const code = markedCode(v);
            if (MARKED_CODE.test(code)) codes.add(code);
            else if (required) {
              throw new MoveRefusedError(
                `${t} ${row["id"]} has the number ${v}, which cannot carry Pagedangan's mark; nothing was written.`,
              );
            }
            return { ...row, [column]: code };
          };
        const recode: Partial<Record<Model, (row: Row) => Row>> = {
          PurchaseOrder: coded("PurchaseOrder", "code", true),
          UnitEvent: coded("UnitEvent", "code", false),
          StockMove: coded("StockMove", "refCode", false),
        };

        for (const t of MOVED) {
          const fix = recode[t] ?? ((r: Row) => r);
          // A child reaches Pagedangan through its parent; the rest carry it.
          const own = OWNERSHIP[t].kind === "store" ? STORE : null;
          await insert(
            tx,
            t,
            cols(t),
            rowsOf(t).map((r) => fix(remap(t, r, maps))),
            own,
          );
        }
        for (const code of [...codes].sort()) {
          await tx.$executeRaw`SELECT doc_code_advance(${code}::text)`;
        }

        // Shop identity and the story, as Pagedangan's own keys.
        await insert(
          tx,
          "AppSetting",
          cols("AppSetting"),
          sel.settings.map((s) => ({
            ...s,
            key: `${STORE}:${s["key"]}`,
            updatedAt: now.toISOString(),
          })),
          null,
        );

        // --- 6. Count before committing -------------------------------------
        const after = await countRowsInStore(tx, STORE);
        const wrong: string[] = [];
        const moved: Record<string, { source: number; moved: number }> = {};
        const added = (m: string) => (after[m] ?? 0) - (store2Before[m] ?? 0);
        for (const model of Object.keys(after)) {
          if (model === "AuditLog") continue; // the move's own line, written last (ruling C6)
          const want = rowsOf(model as Model).length;
          if (added(model) !== want)
            wrong.push(
              `${model}: selected ${want}, Pagedangan gained ${added(model)}`,
            );
        }
        for (const t of MOVED)
          moved[t] = { source: rowsOf(t).length, moved: added(t) };
        const [settingsMoved] = await tx.$queryRaw<{ n: bigint }[]>`
          SELECT count(*) AS n FROM "AppSetting" WHERE key LIKE ${`${STORE}:%`}`;
        moved["AppSetting"] = {
          source: sel.settings.length,
          moved: Number(settingsMoved?.n ?? 0),
        };
        if (moved["AppSetting"].moved !== moved["AppSetting"].source) {
          wrong.push(
            `AppSetting: selected ${moved["AppSetting"].source}, Pagedangan holds ${moved["AppSetting"].moved}`,
          );
        }
        if (wrong.length > 0) {
          throw new MoveRefusedError(
            `the counts do not agree (${wrong.join("; ")}); nothing was written.`,
          );
        }

        const drift = await tx.$queryRaw<{ id: string; serial: string }[]>`
          SELECT u.id, u.serial
            FROM "Unit" u
            LEFT JOIN LATERAL (SELECT e."toStatus" FROM "UnitEvent" e
                                WHERE e."unitId" = u.id ORDER BY e.seq DESC LIMIT 1) last ON true
            LEFT JOIN LATERAL (SELECT e."toLocationId" FROM "UnitEvent" e
                                WHERE e."unitId" = u.id AND e."toLocationId" IS NOT NULL
                                ORDER BY e.seq DESC LIMIT 1) loc ON true
           WHERE u."storeId" = ${STORE}
             AND (last."toStatus" IS DISTINCT FROM u.status
                  OR loc."toLocationId" IS DISTINCT FROM u."locationId")
           ORDER BY u.serial`;
        if (drift.length > 0) {
          throw new MoveRefusedError(
            `units whose status or place disagree with their ledger: ${drift
              .slice(0, 10)
              .map((d) => d.serial)
              .join(
                ", ",
              )}${drift.length > 10 ? ` and ${drift.length - 10} more` : ""}; nothing was written.`,
          );
        }

        // Gading Serpong untouched. AuditLog is left out: a sign-in writes
        // one without the store lock, and the move writes none of GS's.
        const gsAfter = await countRowsInStore(tx, "main");
        const gsChanged = Object.keys({ ...gsBefore, ...gsAfter }).filter(
          (m) => m !== "AuditLog" && (gsBefore[m] ?? 0) !== (gsAfter[m] ?? 0),
        );
        if (gsChanged.length > 0) {
          throw new MoveRefusedError(
            `Gading Serpong's rows changed during the move (${gsChanged
              .map((m) => `${m} ${gsBefore[m] ?? 0} → ${gsAfter[m] ?? 0}`)
              .join(", ")}); nothing was written — run it again.`,
          );
        }

        await input.onBeforeCommit?.();
        const [change] = await input.source.$queryRawUnsafe<{ id: string }[]>(
          `SELECT coalesce(max(id), 0)::text AS id FROM "StoreChange"`,
        );
        if ((change?.id ?? "0") !== sel.lastChange) {
          throw new MoveRefusedError(
            "Pagedangan changed during the move; nothing was written — run it again.",
          );
        }

        const notMoved: Record<string, number> = {};
        for (const [model, n] of sel.sourceCounts) {
          const took =
            model === "AppSetting"
              ? sel.settings.length
              : rowsOf(model as Model).length;
          if (n - took > 0) notMoved[model] = n - took;
        }

        const report: MoveReport = {
          moved,
          addedCategories,
          addedSuppliers,
          addedAttributes: addedAttributes.sort(),
          notMoved,
          committed: input.commit,
        };

        // The one line in Activity, after the counts (pre-flight ruling C6).
        await tx.auditLog.create({
          data: {
            storeId: STORE,
            at: now,
            staffId: input.staffId,
            entity: "Store",
            entityId: STORE,
            action: "CREATE",
            after: `moved: ${moved["Unit"]?.moved ?? 0} units, ${moved["Sku"]?.moved ?? 0} variants, ${moved["PurchaseOrder"]?.moved ?? 0} invoices`,
          },
        });

        if (!input.commit) throw new DryRun(report);
        return report;
      },
      { maxWait: 30_000, timeout: 600_000 },
    );
  } catch (e) {
    if (e instanceof DryRun) return e.report;
    throw e;
  }
}
