/**
 * Accounts per store (2026-12-04, one database, two stores): the two rules
 * every door that writes `StaffStore` shares — the account screen
 * (routes/staff.ts), `staff` and `accounts` (cli/).
 *
 * - **Who may approve is widatech's to change** (2026-11-13: "make a toggle
 *   where only I have access to change the access (widatech)"). The access
 *   functions in `@nusantara/db` take no actor, so the callers compare the
 *   rows before and after a write and refuse — rolling the write back — when
 *   `canApprove` moved in any store. A promotion to superadmin counts: it
 *   creates rows in the other stores carrying the flags it was given.
 * - **Every write is audited per row**, as `StaffStore` `<staffId>:<store>`
 *   in that store's Activity.
 */
import type { StoreAccess, StoreKey, Tx } from "@nusantara/db";

const approves = (access: readonly StoreAccess[], store: StoreKey): boolean =>
  access.find((a) => a.store === store)?.canApprove ?? false;

const storesOf = (...lists: ReadonlyArray<readonly StoreAccess[]>) => [
  ...new Set(lists.flatMap((l) => l.map((a) => a.store))),
];

/** Approve differs in some store — switched on or off, a row added or gone. */
export function approvalChanged(
  before: readonly StoreAccess[],
  after: readonly StoreAccess[],
): boolean {
  return storesOf(before, after).some(
    (s) => approves(before, s) !== approves(after, s),
  );
}

/** Approve is on in some store where it was not. */
export function approvalGranted(
  before: readonly StoreAccess[],
  after: readonly StoreAccess[],
): boolean {
  return storesOf(after).some(
    (s) => approves(after, s) && !approves(before, s),
  );
}

const describe = (a: StoreAccess): string =>
  `${a.role} canApprove=${String(a.canApprove)} canViewFinance=${String(a.canViewFinance)}`;

/**
 * One AuditLog row per store row created or removed, and per field that
 * moved on a row that stayed — each in that store's Activity. `actorId` is
 * null from a terminal: inventing an actor would be a lie in the one table
 * that exists to be believed.
 */
export async function auditAccess(
  tx: Tx,
  input: {
    staffId: string;
    before: readonly StoreAccess[];
    after: readonly StoreAccess[];
    actorId: string | null;
    at: Date;
    requestId?: string | null;
    ip?: string | null;
  },
): Promise<void> {
  const { staffId, before, after, actorId, at } = input;
  const common = (store: StoreKey) => ({
    storeId: store,
    at,
    staffId: actorId,
    entity: "StaffStore",
    entityId: `${staffId}:${store}`,
    requestId: input.requestId ?? null,
    ip: input.ip ?? null,
  });
  for (const store of storesOf(before, after)) {
    const was = before.find((a) => a.store === store);
    const now = after.find((a) => a.store === store);
    if (was === undefined && now !== undefined) {
      await tx.auditLog.create({
        data: { ...common(store), action: "CREATE", after: describe(now) },
      });
    } else if (was !== undefined && now === undefined) {
      await tx.auditLog.create({
        data: { ...common(store), action: "DELETE", before: describe(was) },
      });
    } else if (was !== undefined && now !== undefined) {
      const moved = (
        [
          ["role", was.role, now.role],
          ["canApprove", String(was.canApprove), String(now.canApprove)],
          [
            "canViewFinance",
            String(was.canViewFinance),
            String(now.canViewFinance),
          ],
        ] as const
      ).filter(([, b, a]) => b !== a);
      for (const [field, b, a] of moved) {
        await tx.auditLog.create({
          data: {
            ...common(store),
            action: "UPDATE",
            field,
            before: b,
            after: a,
          },
        });
      }
    }
  }
}
