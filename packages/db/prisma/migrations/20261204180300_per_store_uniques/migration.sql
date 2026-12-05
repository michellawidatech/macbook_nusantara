-- Uniqueness per store (2026-12-04,
-- docs/superpowers/specs/2026-12-04-one-database-stores-design.md): the same
-- serial in both stores is a record per store, each with its own history.
-- Every key a store writes for itself — a serial, a warehouse or variant or
-- discount code, a customer's phone, a model identifier, a product's name and
-- live key, a document number, a reconciled day — is unique within its store,
-- not across the database. The plan's "Every Prisma model" table, column
-- "Per-store unique", is the list.
--
-- Each old unique is replaced by the same columns led by "storeId". Every row
-- today is Gading Serpong's (`main`), and each new key is weaker than the one
-- it replaces, so no existing row can violate it. The two dormant singletons,
-- FinSettings and PettyCash, gain their first unique: one row per store (both
-- hold no rows in production).
--
-- A plain "storeId" index is dropped where the new unique leads with it: the
-- unique serves every query the plain index did.
--
-- Document numbers cannot repeat across stores anyway — the `_code_store_mark`
-- CHECKs keep Pagedangan's marked and Gading Serpong's unmarked — so for the
-- nine coded tables this only makes the key say what it means.
--
-- What stays global, and why, is listed under the plan's model table:
-- UnitEvent/OrderAdjustment/Shipment codes, keys under a parent already in
-- one store, IdempotencyKey, master and chatbot uniques, Staff.username,
-- AppSetting.key.
--
-- The release before this one must not run against a database holding a
-- serial (or code) twice: its `findUnique` would pick one store's row. Task
-- 13's installer refuses that rollback once Pagedangan has rows here.

-- Units: a serial per store.
DROP INDEX "Unit_serial_key";
DROP INDEX "Unit_storeId_idx";
CREATE UNIQUE INDEX "Unit_storeId_serial_key" ON "Unit"("storeId", "serial");

-- Warehouses, variants and discounts: a code per store.
DROP INDEX "Location_code_key";
DROP INDEX "Location_storeId_idx";
CREATE UNIQUE INDEX "Location_storeId_code_key" ON "Location"("storeId", "code");

DROP INDEX "Sku_code_key";
DROP INDEX "Sku_storeId_idx";
CREATE UNIQUE INDEX "Sku_storeId_code_key" ON "Sku"("storeId", "code");

DROP INDEX "Discount_code_key";
DROP INDEX "Discount_storeId_idx";
CREATE UNIQUE INDEX "Discount_storeId_code_key" ON "Discount"("storeId", "code");

-- Customers: a phone per store (NULL phones never collide).
DROP INDEX "Customer_phone_key";
DROP INDEX "Customer_storeId_idx";
CREATE UNIQUE INDEX "Customer_storeId_phone_key" ON "Customer"("storeId", "phone");

-- Model identifiers (A2337, MGN63…): per store, as the catalogue is.
DROP INDEX "ModelIdentifier_identifier_key";
DROP INDEX "ModelIdentifier_storeId_idx";
CREATE UNIQUE INDEX "ModelIdentifier_storeId_identifier_key" ON "ModelIdentifier"("storeId", "identifier");

-- Products: a name and year per category per store, and a live product key
-- per store. `CatalogModel_id_storeId_key` (the composite FK target) stays.
DROP INDEX "CatalogModel_categoryId_name_year_key";
DROP INDEX "CatalogModel_storeId_idx";
CREATE UNIQUE INDEX "CatalogModel_storeId_categoryId_name_year_key" ON "CatalogModel"("storeId", "categoryId", "name", "year");

DROP INDEX "CatalogModel_productKey_live";
CREATE UNIQUE INDEX "CatalogModel_productKey_live"
  ON "CatalogModel"("storeId", "productKey")
  WHERE "archived" = false AND "productKey" IS NOT NULL;

-- Reconciliations: each store reconciles its own day or month.
DROP INDEX "Reconciliation_kind_pot_periodStart_key";
DROP INDEX "Reconciliation_storeId_idx";
CREATE UNIQUE INDEX "Reconciliation_storeId_kind_pot_periodStart_key" ON "Reconciliation"("storeId", "kind", "pot", "periodStart");

-- The dormant singletons: one row per store.
DROP INDEX "FinSettings_storeId_idx";
CREATE UNIQUE INDEX "FinSettings_storeId_key" ON "FinSettings"("storeId");

DROP INDEX "PettyCash_storeId_idx";
CREATE UNIQUE INDEX "PettyCash_storeId_key" ON "PettyCash"("storeId");

-- The nine coded tables: a document number per store.
DROP INDEX "PurchaseOrder_code_key";
DROP INDEX "PurchaseOrder_storeId_idx";
CREATE UNIQUE INDEX "PurchaseOrder_storeId_code_key" ON "PurchaseOrder"("storeId", "code");

DROP INDEX "SupplierReturn_code_key";
DROP INDEX "SupplierReturn_storeId_idx";
CREATE UNIQUE INDEX "SupplierReturn_storeId_code_key" ON "SupplierReturn"("storeId", "code");

DROP INDEX "OpnameSession_code_key";
DROP INDEX "OpnameSession_storeId_idx";
CREATE UNIQUE INDEX "OpnameSession_storeId_code_key" ON "OpnameSession"("storeId", "code");

DROP INDEX "Order_code_key";
DROP INDEX "Order_storeId_idx";
CREATE UNIQUE INDEX "Order_storeId_code_key" ON "Order"("storeId", "code");

DROP INDEX "Reservation_code_key";
DROP INDEX "Reservation_storeId_idx";
CREATE UNIQUE INDEX "Reservation_storeId_code_key" ON "Reservation"("storeId", "code");

DROP INDEX "WarrantyClaim_code_key";
DROP INDEX "WarrantyClaim_storeId_idx";
CREATE UNIQUE INDEX "WarrantyClaim_storeId_code_key" ON "WarrantyClaim"("storeId", "code");

DROP INDEX "UnitReturn_code_key";
DROP INDEX "UnitReturn_storeId_idx";
CREATE UNIQUE INDEX "UnitReturn_storeId_code_key" ON "UnitReturn"("storeId", "code");

DROP INDEX "CustomerPurchase_code_key";
DROP INDEX "CustomerPurchase_storeId_idx";
CREATE UNIQUE INDEX "CustomerPurchase_storeId_code_key" ON "CustomerPurchase"("storeId", "code");

DROP INDEX "ChangeRequest_code_key";
DROP INDEX "ChangeRequest_storeId_idx";
CREATE UNIQUE INDEX "ChangeRequest_storeId_code_key" ON "ChangeRequest"("storeId", "code");
