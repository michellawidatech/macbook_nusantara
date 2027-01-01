-- Two stores in one POS (2026-12-04,
-- docs/superpowers/specs/2026-12-04-store-switcher-design.md). Additive: every
-- existing account stays a Gading Serpong (`main`) account, and every session
-- stays on it. Runs on BOTH stores' databases; only the main one's accounts
-- and sessions are ever read.
ALTER TABLE "Staff"
  ADD COLUMN "homeStore" TEXT NOT NULL DEFAULT 'main',
  ADD COLUMN "stores" TEXT[] NOT NULL DEFAULT ARRAY['main']::TEXT[],
  ADD COLUMN "canManageStores" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Staff"
  ADD CONSTRAINT "Staff_homeStore_in_stores" CHECK ("homeStore" = ANY ("stores")),
  ADD CONSTRAINT "Staff_stores_known" CHECK ("stores" <@ ARRAY['main', 'store2']::TEXT[] AND cardinality("stores") > 0);

ALTER TABLE "StaffSession"
  ADD COLUMN "store" TEXT NOT NULL DEFAULT 'main';

ALTER TABLE "StaffSession"
  ADD CONSTRAINT "StaffSession_store_known" CHECK ("store" IN ('main', 'store2'));
