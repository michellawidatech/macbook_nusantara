/**
 * Accounts live in the main store's database; the other stores' databases
 * keep a COPY of every account (2026-12-04), because their ledger, sales and
 * audit rows name staff by foreign key. The copy is never read for sign-in.
 *
 * Every write to an account calls this after it commits. Never copied: the
 * account's default warehouse, which is a row of the main store's own.
 */
import type { PrismaClient, StoreKey } from "@nusantara/db";

const MIRRORED = {
  id: true,
  username: true,
  name: true,
  role: true,
  canApprove: true,
  active: true,
  passwordHash: true,
  mustChangePassword: true,
  canViewFinance: true,
  canViewAudit: true,
  createdAt: true,
  homeStore: true,
  stores: true,
  canManageStores: true,
} as const;

export async function mirrorStaff(
  main: PrismaClient,
  stores: Partial<Record<StoreKey, PrismaClient>> | undefined,
  ids: readonly string[],
): Promise<void> {
  const others = Object.values(stores ?? {}).filter(
    (c): c is PrismaClient => c !== undefined && c !== main,
  );
  if (others.length === 0 || ids.length === 0) return;
  const rows = await main.staff.findMany({
    where: { id: { in: [...ids] } },
    select: MIRRORED,
  });
  for (const other of others) {
    for (const row of rows) {
      const { id, ...rest } = row;
      await other.staff.upsert({
        where: { id },
        create: row,
        update: rest,
      });
    }
  }
}
