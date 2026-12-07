-- ===========================================================================
-- A warehouse nothing has ever used can be deleted (owner ask 2026-12-05, on
-- Settings → Warehouses & locations: "should be able to remove it, like
-- CRUD").
--
-- Same footing as an unused discount (20261002090000): a warehouse no unit has
-- been in, no rack hangs off, and no invoice, sale, stock move, stock-in,
-- stock count, service visit, shift or staff default names is a row typed by
-- mistake, and removing it loses no history. A used one stays and is switched
-- off. Every one of the fifteen foreign keys into "Location" is ON DELETE
-- RESTRICT, which is what refuses it here even if the application's check
-- were bypassed or raced.
--
-- Scope: this one table, `nusantara_app` alone. A racked warehouse is refused,
-- so "Rack" needs no DELETE. The agent never manages warehouses; TRUNCATE
-- stays revoked everywhere.
-- ===========================================================================

DO $grants$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nusantara_app') THEN
    RAISE EXCEPTION
      'missing database role nusantara_app. Run packages/db/prisma/roles.sql as a superuser first.';
  END IF;
END
$grants$;

GRANT DELETE ON "Location" TO nusantara_app;
