-- One database, two stores (2026-12-04,
-- docs/superpowers/specs/2026-12-04-one-database-stores-design.md). Gading
-- Serpong (`main`) and Pagedangan (`store2`) share one database: every
-- store-owned table gains the store its rows belong to, and Pagedangan's
-- documents are numbered with its mark on their own sequences.
--
-- Which tables: `kind: "store"` in packages/db/src/storeOwnership.ts, the
-- executable form of the plan's "Every Prisma model" table. Their children
-- (an OrderItem through its Order) reach their store through the parent and
-- get no column. Three children are denormalised — Sku, ModelIdentifier,
-- BankStatementLine carry their own `storeId` — and a composite foreign key
-- holds each to its parent's store, so a variant can never sit under another
-- store's product.
--
-- Every column:  "storeId" TEXT NOT NULL DEFAULT 'main'  — metadata-only on
--                PostgreSQL 16, every existing row is Gading Serpong's;
--                CHECK ("storeId" IN ('main','store2'));
--                an index;
--                a trigger refusing any UPDATE that changes it (moving rows
--                between stores is a non-goal).
--
-- Additive and safe for the release before this one: it never names the
-- column, every row it writes takes the default `main`, the one-argument
-- `next_doc_code(text)` it uses as column defaults still returns Gading
-- Serpong's numbers from the same sequences, and `audit_log_clear()` still
-- clears everything that release ever wrote (all of it `main`).

-- ---------------------------------------------------------------------------
-- The trigger: a row never changes store.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION store_id_immutable() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  IF NEW."storeId" IS DISTINCT FROM OLD."storeId" THEN
    RAISE EXCEPTION 'store_id_immutable: a "%" row cannot move from store % to %',
      TG_TABLE_NAME, OLD."storeId", NEW."storeId"
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$fn$;

-- ---------------------------------------------------------------------------
-- The column, its CHECK, its index and the trigger, on every store table.
-- The list of store tables appears here once.
-- ---------------------------------------------------------------------------

DO $store$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'Location', 'PurchaseOrder', 'SupplierReturn', 'CatalogModel',
    'ModelIdentifier', 'Sku', 'Unit', 'OpnameSession', 'StockMove',
    'Customer', 'Order', 'Payment', 'Discount', 'Shift', 'Reservation',
    'WarrantyClaim', 'AuditLog', 'IdempotencyKey', 'FinSettings', 'OpexItem',
    'PettyCash', 'PettyCashEntry', 'Salesperson', 'StockIn',
    'StockAdjustment', 'UnitReturn', 'Expense', 'CustomerPurchase',
    'ManualIncome', 'Settlement', 'ServiceVisit', 'SupplierDeposit',
    'StoreChange', 'Reconciliation', 'BankStatementLine', 'ChangeRequest'
  ] LOOP
    EXECUTE format(
      'ALTER TABLE %I ADD COLUMN "storeId" TEXT NOT NULL DEFAULT ''main''', t);
    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I CHECK ("storeId" IN (''main'', ''store2''))',
      t, t || '_storeId_known');
    -- AuditLog and StoreChange are read newest-first / after-a-cursor within
    -- a store; their composite indexes below lead with "storeId" instead.
    IF t NOT IN ('AuditLog', 'StoreChange') THEN
      EXECUTE format('CREATE INDEX %I ON %I ("storeId")', t || '_storeId_idx', t);
    END IF;
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE OF "storeId" ON %I '
      'FOR EACH ROW EXECUTE FUNCTION store_id_immutable()',
      t || '_storeId_immutable', t);
  END LOOP;
END
$store$;

-- CreateIndex
CREATE INDEX "AuditLog_storeId_at_idx" ON "AuditLog"("storeId", "at" DESC);

-- CreateIndex
CREATE INDEX "StoreChange_storeId_id_idx" ON "StoreChange"("storeId", "id");

-- ---------------------------------------------------------------------------
-- The denormalised children stay in their parent's store.
-- ---------------------------------------------------------------------------

-- CreateIndex
CREATE UNIQUE INDEX "CatalogModel_id_storeId_key" ON "CatalogModel"("id", "storeId");

-- CreateIndex
CREATE UNIQUE INDEX "Reconciliation_id_storeId_key" ON "Reconciliation"("id", "storeId");

-- DropForeignKey
ALTER TABLE "Sku" DROP CONSTRAINT "Sku_modelId_fkey";

-- DropForeignKey
ALTER TABLE "ModelIdentifier" DROP CONSTRAINT "ModelIdentifier_modelId_fkey";

-- DropForeignKey
ALTER TABLE "BankStatementLine" DROP CONSTRAINT "BankStatementLine_reconciliationId_fkey";

-- AddForeignKey
ALTER TABLE "Sku" ADD CONSTRAINT "Sku_modelId_storeId_fkey" FOREIGN KEY ("modelId", "storeId") REFERENCES "CatalogModel"("id", "storeId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModelIdentifier" ADD CONSTRAINT "ModelIdentifier_modelId_storeId_fkey" FOREIGN KEY ("modelId", "storeId") REFERENCES "CatalogModel"("id", "storeId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankStatementLine" ADD CONSTRAINT "BankStatementLine_reconciliationId_storeId_fkey" FOREIGN KEY ("reconciliationId", "storeId") REFERENCES "Reconciliation"("id", "storeId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Document numbers per store.
--
-- Gading Serpong: unchanged — `PI-2026/12-000006`, sequences
--   doccode_<prefix>_<yyyy>_<mm>.
-- Pagedangan: `PI-PGD-2026/12-000001`, its own monthly sequences
--   doccode_pgd_<prefix>_<yyyy>_<mm>.
-- The one-argument form, every column default today, is Gading Serpong's.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION next_doc_code(p_prefix text, p_store text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_local timestamp := (now() AT TIME ZONE 'Asia/Jakarta');
  v_mark  text;
  v_seq   text;
  v_n     bigint;
BEGIN
  -- The prefix reaches a dynamic statement, so it is validated, not trusted.
  IF p_prefix IS NULL OR p_prefix !~ '^[A-Z]{2,4}$' THEN
    RAISE EXCEPTION 'invalid document prefix: %', p_prefix
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_mark := CASE p_store WHEN 'main' THEN NULL WHEN 'store2' THEN 'PGD' END;
  IF p_store IS NULL OR (v_mark IS NULL AND p_store <> 'main') THEN
    RAISE EXCEPTION 'unknown store: %', p_store
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_seq := CASE WHEN v_mark IS NULL
    THEN format('doccode_%s_%s', lower(p_prefix), to_char(v_local, 'YYYY_MM'))
    ELSE format('doccode_%s_%s_%s', lower(v_mark), lower(p_prefix), to_char(v_local, 'YYYY_MM'))
  END;

  BEGIN
    EXECUTE format('SELECT nextval(%L)', v_seq) INTO v_n;
  EXCEPTION WHEN undefined_table THEN
    -- First document of this type this month. Two sessions can race here;
    -- IF NOT EXISTS plus the retry below makes either order correct.
    BEGIN
      EXECUTE format('CREATE SEQUENCE IF NOT EXISTS %I', v_seq);
    EXCEPTION WHEN duplicate_table OR unique_violation THEN
      NULL;
    END;
    EXECUTE format('SELECT nextval(%L)', v_seq) INTO v_n;
  END;

  RETURN CASE WHEN v_mark IS NULL
    THEN format('%s-%s-%s', p_prefix, to_char(v_local, 'YYYY"/"MM'), lpad(v_n::text, 6, '0'))
    ELSE format('%s-%s-%s-%s', p_prefix, v_mark, to_char(v_local, 'YYYY"/"MM'), lpad(v_n::text, 6, '0'))
  END;
END
$fn$;

COMMENT ON FUNCTION next_doc_code(text, text) IS
  'Monthly-reset document numbering per store: main SI-2026/07-000094, store2 SI-PGD-2026/07-000001.';

CREATE OR REPLACE FUNCTION next_doc_code(p_prefix text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  RETURN next_doc_code(p_prefix, 'main');
END
$fn$;

COMMENT ON FUNCTION next_doc_code(text) IS
  'Invariant 10 (08 §2): Gading Serpong''s numbering, e.g. SI-2026/07-000094 — next_doc_code(p_prefix, ''main'').';

-- A code moved in from elsewhere (Pagedangan's own database) keeps its
-- number; this makes sure the sequence it belongs to never hands it out
-- again. Either form: PI-2026/12-000006 or PI-PGD-2026/12-000001. Only ever
-- forward: a code below the sequence leaves it where it is.
CREATE OR REPLACE FUNCTION doc_code_advance(p_code text) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_parts text[];
  v_seq   text;
  v_n     bigint;
  v_last  bigint;
  v_used  boolean;
BEGIN
  v_parts := regexp_match(p_code, '^([A-Z]{2,4})-(?:(PGD)-)?(\d{4})/(\d{2})-(\d{6,18})$');
  IF v_parts IS NULL THEN
    RAISE EXCEPTION 'not a document code: %', p_code
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_n := v_parts[5]::bigint;
  IF v_n < 1 THEN
    RAISE EXCEPTION 'not a document code: %', p_code
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_seq := CASE WHEN v_parts[2] IS NULL
    THEN format('doccode_%s_%s_%s', lower(v_parts[1]), v_parts[3], v_parts[4])
    ELSE format('doccode_%s_%s_%s_%s', lower(v_parts[2]), lower(v_parts[1]), v_parts[3], v_parts[4])
  END;

  BEGIN
    EXECUTE format('CREATE SEQUENCE IF NOT EXISTS %I', v_seq);
  EXCEPTION WHEN duplicate_table OR unique_violation THEN
    NULL;
  END;

  -- What the sequence has handed out so far: last_value once called,
  -- nothing on a fresh one.
  EXECUTE format('SELECT last_value, is_called FROM %I', v_seq) INTO v_last, v_used;
  IF NOT v_used THEN
    v_last := 0;
  END IF;
  -- Never setval backwards: only move when the code is past it.
  IF v_n > v_last THEN
    PERFORM setval(v_seq::regclass, v_n, true);
  END IF;
END
$fn$;

COMMENT ON FUNCTION doc_code_advance(text) IS
  'Moves a document code''s monthly sequence (either store''s) forward to at least its number.';

-- Clearing Activity clears one store's. The 0-argument form, called by the
-- release before this one, now clears Gading Serpong's only — before this
-- migration every row was Gading Serpong's.
CREATE OR REPLACE FUNCTION audit_log_clear(p_store text) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  removed integer;
BEGIN
  IF p_store IS NULL OR p_store NOT IN ('main', 'store2') THEN
    RAISE EXCEPTION 'unknown store: %', p_store
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  DELETE FROM "AuditLog" WHERE "storeId" = p_store;
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END
$fn$;

CREATE OR REPLACE FUNCTION audit_log_clear() RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  RETURN audit_log_clear('main');
END
$fn$;

-- ---------------------------------------------------------------------------
-- A document carries its store's mark, and only its store's.
-- ---------------------------------------------------------------------------

ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_code_store_mark"
  CHECK (("code" LIKE '%-PGD-%') = ("storeId" = 'store2'));
ALTER TABLE "SupplierReturn" ADD CONSTRAINT "SupplierReturn_code_store_mark"
  CHECK (("code" LIKE '%-PGD-%') = ("storeId" = 'store2'));
ALTER TABLE "OpnameSession" ADD CONSTRAINT "OpnameSession_code_store_mark"
  CHECK (("code" LIKE '%-PGD-%') = ("storeId" = 'store2'));
ALTER TABLE "Order" ADD CONSTRAINT "Order_code_store_mark"
  CHECK (("code" LIKE '%-PGD-%') = ("storeId" = 'store2'));
ALTER TABLE "Reservation" ADD CONSTRAINT "Reservation_code_store_mark"
  CHECK (("code" LIKE '%-PGD-%') = ("storeId" = 'store2'));
ALTER TABLE "WarrantyClaim" ADD CONSTRAINT "WarrantyClaim_code_store_mark"
  CHECK (("code" LIKE '%-PGD-%') = ("storeId" = 'store2'));
ALTER TABLE "CustomerPurchase" ADD CONSTRAINT "CustomerPurchase_code_store_mark"
  CHECK (("code" LIKE '%-PGD-%') = ("storeId" = 'store2'));
ALTER TABLE "ChangeRequest" ADD CONSTRAINT "ChangeRequest_code_store_mark"
  CHECK (("code" LIKE '%-PGD-%') = ("storeId" = 'store2'));
ALTER TABLE "UnitReturn" ADD CONSTRAINT "UnitReturn_code_store_mark"
  CHECK (("code" LIKE '%-PGD-%') = ("storeId" = 'store2'));

-- ---------------------------------------------------------------------------
-- Grants.
-- ---------------------------------------------------------------------------

DO $grants$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nusantara_app')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nusantara_agent') THEN
    RAISE EXCEPTION
      'missing database role nusantara_app or nusantara_agent. Run packages/db/prisma/roles.sql as a superuser first.';
  END IF;
END
$grants$;

REVOKE ALL ON FUNCTION next_doc_code(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION next_doc_code(text, text) TO nusantara_app, nusantara_agent;

REVOKE ALL ON FUNCTION doc_code_advance(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION doc_code_advance(text) TO nusantara_app;

REVOKE ALL ON FUNCTION audit_log_clear(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit_log_clear(text) TO nusantara_app;

-- ---------------------------------------------------------------------------
-- Refuse to finish unless every store table holds its store, the way this
-- migration says, and the doors are where they should be.
-- ---------------------------------------------------------------------------

DO $check$
DECLARE
  v_tables integer;
  v_bad    text;
BEGIN
  SELECT count(*) INTO v_tables
    FROM information_schema.columns
   WHERE table_schema = 'public' AND column_name = 'storeId';
  IF v_tables <> 36 THEN
    RAISE EXCEPTION 'store columns: % tables have "storeId", expected 36', v_tables;
  END IF;

  SELECT string_agg(c.table_name, ', ') INTO v_bad
    FROM information_schema.columns c
   WHERE c.table_schema = 'public' AND c.column_name = 'storeId'
     AND (c.is_nullable <> 'NO'
          OR c.data_type <> 'text'
          OR c.column_default IS DISTINCT FROM '''main''::text'
          OR NOT EXISTS (SELECT 1 FROM pg_constraint k
                          WHERE k.conrelid = format('%I', c.table_name)::regclass
                            AND k.conname = c.table_name || '_storeId_known')
          OR NOT EXISTS (SELECT 1 FROM pg_trigger g
                          WHERE g.tgrelid = format('%I', c.table_name)::regclass
                            AND g.tgname = c.table_name || '_storeId_immutable')
          OR NOT EXISTS (SELECT 1 FROM pg_index i
                           JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
                          WHERE i.indrelid = format('%I', c.table_name)::regclass
                            AND a.attname = 'storeId'));
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'store columns: incomplete on %', v_bad;
  END IF;

  IF (SELECT count(*) FROM pg_constraint WHERE conname LIKE '%\_code\_store\_mark') <> 9 THEN
    RAISE EXCEPTION 'store columns: expected 9 document code mark CHECKs';
  END IF;

  IF NOT has_function_privilege('nusantara_app', 'next_doc_code(text, text)', 'EXECUTE')
     OR NOT has_function_privilege('nusantara_agent', 'next_doc_code(text, text)', 'EXECUTE')
     OR NOT has_function_privilege('nusantara_app', 'doc_code_advance(text)', 'EXECUTE')
     OR has_function_privilege('nusantara_agent', 'doc_code_advance(text)', 'EXECUTE')
     OR NOT has_function_privilege('nusantara_app', 'audit_log_clear(text)', 'EXECUTE')
     OR has_function_privilege('nusantara_agent', 'audit_log_clear(text)', 'EXECUTE')
     OR has_table_privilege('nusantara_app', '"AuditLog"', 'DELETE') THEN
    RAISE EXCEPTION 'store columns: a document-number or Activity function is granted to the wrong role';
  END IF;
END
$check$;
