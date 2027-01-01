-- Salespeople become accounts (2026-12-04,
-- docs/superpowers/specs/2026-12-04-one-database-stores-design.md): the
-- salesperson picker lists a store's accounts, and a new sale records the
-- account that made it. Additive: `salespersonId` and the Salesperson rows
-- stay, so every historic sale keeps pointing at its old salesperson, who
-- is now inactive.
ALTER TABLE "Order"
  ADD COLUMN "salesStaffId" TEXT REFERENCES "Staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "Order_salesStaffId_idx" ON "Order"("salesStaffId");

UPDATE "Salesperson" SET "active" = false;
