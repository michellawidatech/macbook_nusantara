/**
 * A role per store for the accounts a test fixture creates (one database,
 * two stores, 2026-12-04). Sign-in reads `StaffStore`, not the legacy
 * `Staff.role/homeStore/stores/canManageStores` columns, so a fixture that
 * writes only those has to turn them into rows — exactly as the migration
 * did for the live accounts.
 *
 * - `backfillAccess`: every person without a row gets one from the legacy
 *   columns (`staff_store_backfill()`): `canManageStores` → SUPERADMIN in
 *   every store, otherwise ADMIN of `homeStore` (default `main`), with the
 *   account's own `canApprove` / `canViewFinance`.
 * - `grantAccess`: one row, exactly as given.
 */
import type { PrismaClient, StoreKey, StoreRole } from "@nusantara/db";

export async function backfillAccess(db: PrismaClient): Promise<void> {
  await db.$queryRaw`SELECT staff_store_backfill()`;
}

export async function grantAccess(
  db: PrismaClient,
  staffId: string,
  store: StoreKey,
  role: StoreRole,
  flags: { canApprove?: boolean; canViewFinance?: boolean } = {},
): Promise<void> {
  const data = {
    role,
    canApprove: flags.canApprove ?? false,
    canViewFinance: flags.canViewFinance ?? false,
  };
  await db.staffStore.upsert({
    where: { staffId_store: { staffId, store } },
    create: { staffId, store, ...data },
    update: data,
  });
}
