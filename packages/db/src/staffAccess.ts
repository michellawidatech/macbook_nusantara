/**
 * What an account may do in each store (2026-12-04,
 * docs/superpowers/specs/2026-12-04-one-database-stores-design.md,
 * "Accounts"): `StaffStore`, one row per account per store.
 *
 * - SUPERADMIN has a row in every store; ADMIN in the stores they run.
 * - Finance and Approve are per row — per store, per person.
 * - Home store: an admin's store, else Gading Serpong for a superadmin.
 *
 * The legacy `Staff.role/canApprove/canViewFinance/homeStore/stores/
 * canManageStores` columns are written in step by `syncLegacyColumns` and never
 * read, so the release before this one still finds what it expects; a later
 * release drops them.
 *
 * Who may switch Approve on (only the account named `widatech`) is a rule of
 * whoever calls these — they take no actor — and lives in the routes and CLI.
 *
 * The till's salesperson picker (`salesmen`) is the store's accounts, so every
 * write here tells each store it touched (`announcePeople`): an open till
 * then hears of the person on its next poll instead of at a reload.
 */
import type { PrismaClient, Tx } from "./client.js";
import { recordStoreChanges } from "./store/context.js";
import { MAIN_STORE, STORES, type StoreKey } from "./stores.js";

export type StoreRole = "SUPERADMIN" | "ADMIN";

export interface StoreAccess {
  store: StoreKey;
  role: StoreRole;
  canApprove: boolean;
  canViewFinance: boolean;
  defaultLocationId: string | null;
}

export class StoreAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StoreAccessError";
  }
}

const ORDER = STORES.map((s) => s.key);
const byStoreOrder = (a: { store: string }, b: { store: string }) =>
  ORDER.indexOf(a.store as StoreKey) - ORDER.indexOf(b.store as StoreKey);

/** The account's rows, in `STORES` order. */
export async function accessOf(
  db: PrismaClient | Tx,
  staffId: string,
): Promise<StoreAccess[]> {
  const rows = await db.staffStore.findMany({ where: { staffId } });
  return rows
    .filter((r) => ORDER.includes(r.store as StoreKey))
    .sort(byStoreOrder)
    .map((r) => ({
      store: r.store as StoreKey,
      role: r.role,
      canApprove: r.canApprove,
      canViewFinance: r.canViewFinance,
      defaultLocationId: r.defaultLocationId,
    }));
}

/** First ADMIN row in `STORES` order; else Gading Serpong for a superadmin; else none. */
export function homeStoreOf(
  access: readonly StoreAccess[],
): StoreKey | undefined {
  const admin = ORDER.map((k) =>
    access.find((a) => a.store === k && a.role === "ADMIN"),
  ).find((a) => a !== undefined);
  if (admin !== undefined) return admin.store;
  return access.some((a) => a.role === "SUPERADMIN") ? MAIN_STORE : undefined;
}

/**
 * Make `store` the account's `role` there. SUPERADMIN means a SUPERADMIN row
 * in every store (new rows take the given flags, existing rows keep theirs
 * except `store`'s); ADMIN on an account that was SUPERADMIN leaves only
 * `store`'s row.
 */
export async function setStoreAccess(
  tx: Tx,
  input: {
    staffId: string;
    store: StoreKey;
    role: StoreRole;
    canApprove: boolean;
    canViewFinance: boolean;
  },
): Promise<void> {
  const { staffId, store, role, canApprove, canViewFinance } = input;
  if (!ORDER.includes(store)) {
    throw new StoreAccessError(`Unknown store "${store}".`);
  }
  const before = await accessOf(tx, staffId);
  const flags = { role, canApprove, canViewFinance };
  await tx.staffStore.upsert({
    where: { staffId_store: { staffId, store } },
    create: { staffId, store, ...flags },
    update: flags,
  });
  if (role === "SUPERADMIN") {
    for (const other of ORDER) {
      if (other === store) continue;
      const had = before.find((a) => a.store === other);
      if (had === undefined) {
        await tx.staffStore.create({
          data: { staffId, store: other, ...flags },
        });
      } else if (had.role !== "SUPERADMIN") {
        await tx.staffStore.update({
          where: { staffId_store: { staffId, store: other } },
          data: { role: "SUPERADMIN" },
        });
      }
    }
  } else if (before.some((a) => a.role === "SUPERADMIN")) {
    await tx.staffStore.deleteMany({
      where: { staffId, store: { not: store } },
    });
  }
  await syncLegacyColumns(tx, staffId);
  const after = await accessOf(tx, staffId);
  await announcePeople(
    tx,
    staffId,
    [...before, ...after].map((a) => a.store),
  );
}

/**
 * Tell the open tills of `stores` that this person's place in their
 * salesperson picker may have moved — joined, left, renamed, switched off.
 * The feed re-projects the row, or reports it removed when it no longer
 * projects there.
 */
export async function announcePeople(
  tx: Tx,
  staffId: string,
  stores: Iterable<StoreKey>,
): Promise<void> {
  for (const store of new Set(stores)) {
    await recordStoreChanges(tx, store, [["salesmen", staffId]]);
  }
}

/** Take a store away from an account — never a superadmin, never the last one. */
export async function removeStoreAccess(
  tx: Tx,
  staffId: string,
  store: StoreKey,
): Promise<void> {
  const rows = await accessOf(tx, staffId);
  const row = rows.find((a) => a.store === store);
  if (row === undefined) return;
  if (row.role === "SUPERADMIN") {
    throw new StoreAccessError(
      "A superadmin has every store; demote them first.",
    );
  }
  if (rows.length <= 1) {
    throw new StoreAccessError("An account keeps at least one store.");
  }
  await tx.staffStore.delete({ where: { staffId_store: { staffId, store } } });
  await syncLegacyColumns(tx, staffId);
  await announcePeople(tx, staffId, [store]);
}

/**
 * Write the old `Staff` columns from the rows: `role` OWNER iff SUPERADMIN,
 * `homeStore`, `stores`, `canManageStores` = SUPERADMIN, and the approve /
 * finance flags of the home row. An account with no rows is left alone.
 */
export async function syncLegacyColumns(
  tx: Tx,
  staffId: string,
): Promise<void> {
  const access = await accessOf(tx, staffId);
  const home = homeStoreOf(access);
  if (home === undefined) return;
  const homeRow = access.find((a) => a.store === home);
  const superadmin = access.some((a) => a.role === "SUPERADMIN");
  await tx.staff.update({
    where: { id: staffId },
    data: {
      role: superadmin ? "OWNER" : "STAFF",
      homeStore: home,
      stores: access.map((a) => a.store),
      canManageStores: superadmin,
      canApprove: homeRow?.canApprove ?? false,
      canViewFinance: homeRow?.canViewFinance ?? false,
    },
  });
}

/** The account's default warehouse in one store — which must be that store's. */
export async function setDefaultLocation(
  tx: Tx,
  staffId: string,
  store: StoreKey,
  locationId: string | null,
): Promise<void> {
  if (locationId !== null) {
    const location = await tx.location.findUnique({
      where: { id: locationId },
      select: { storeId: true },
    });
    if (location === null || location.storeId !== store) {
      throw new StoreAccessError("That warehouse belongs to another store.");
    }
  }
  const { count } = await tx.staffStore.updateMany({
    where: { staffId, store },
    data: { defaultLocationId: locationId },
  });
  if (count === 0) {
    throw new StoreAccessError("This account has no access to that store.");
  }
}
