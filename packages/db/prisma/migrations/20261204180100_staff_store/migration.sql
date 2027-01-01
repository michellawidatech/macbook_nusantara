-- A role per store (2026-12-04,
-- docs/superpowers/specs/2026-12-04-one-database-stores-design.md, "Accounts").
-- `StaffStore (staffId, store, role, canApprove, canViewFinance)` says what an
-- account may do in each store: SUPERADMIN in every store, or ADMIN in one.
-- Finance and Approve are per store, per person.
--
-- Additive: the legacy Staff.role / canApprove / canViewFinance / homeStore /
-- stores / canManageStores columns stay, written in step by the application
-- (packages/db/src/staffAccess.ts `syncLegacyColumns`) so the release before
-- this one still reads what it expects. They are dropped in a later release.

CREATE TYPE "StoreRole" AS ENUM ('SUPERADMIN', 'ADMIN');

CREATE TABLE "StaffStore" (
  "staffId"           TEXT        NOT NULL,
  "store"             TEXT        NOT NULL,
  "role"              "StoreRole" NOT NULL,
  "canApprove"        BOOLEAN     NOT NULL DEFAULT false,
  "canViewFinance"    BOOLEAN     NOT NULL DEFAULT false,
  "defaultLocationId" TEXT,

  CONSTRAINT "StaffStore_pkey" PRIMARY KEY ("staffId", "store"),
  CONSTRAINT "StaffStore_store_known" CHECK ("store" IN ('main', 'store2'))
);

CREATE INDEX "StaffStore_store_idx" ON "StaffStore"("store");

ALTER TABLE "StaffStore"
  ADD CONSTRAINT "StaffStore_staffId_fkey" FOREIGN KEY ("staffId")
    REFERENCES "Staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "StaffStore_defaultLocationId_fkey" FOREIGN KEY ("defaultLocationId")
    REFERENCES "Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- The backfill: today's accounts become rows. An account that has no row yet
-- (and is a person, not a principal) gets
--   canManageStores  -> SUPERADMIN in every store, its approve/finance flags;
--   otherwise        -> ADMIN in its homeStore, its approve/finance flags.
-- Its default warehouse goes onto its home store's row when that warehouse
-- belongs to that store. Returns the rows inserted; safe to call again.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION staff_store_backfill() RETURNS integer
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  inserted integer;
BEGIN
  INSERT INTO "StaffStore" ("staffId", "store", "role", "canApprove", "canViewFinance", "defaultLocationId")
  SELECT s."id",
         st.store,
         CASE WHEN s."canManageStores" THEN 'SUPERADMIN'::"StoreRole" ELSE 'ADMIN'::"StoreRole" END,
         s."canApprove",
         s."canViewFinance",
         CASE WHEN st.store = s."homeStore" AND l."storeId" = st.store THEN s."defaultLocationId" END
    FROM "Staff" s
    CROSS JOIN (VALUES ('main'), ('store2')) AS st(store)
    LEFT JOIN "Location" l ON l."id" = s."defaultLocationId"
   WHERE s."username" NOT IN ('agent', 'system', 'admin', 'migrasi-b2soft')
     AND NOT EXISTS (SELECT 1 FROM "StaffStore" x WHERE x."staffId" = s."id")
     AND (s."canManageStores" OR st.store = s."homeStore")
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  RETURN inserted;
END
$fn$;

SELECT staff_store_backfill();

GRANT SELECT, INSERT, UPDATE, DELETE ON "StaffStore" TO nusantara_app;
GRANT EXECUTE ON FUNCTION staff_store_backfill() TO nusantara_app;
