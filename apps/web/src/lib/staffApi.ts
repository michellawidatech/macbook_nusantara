/**
 * The Account tab, typed — `/api/staff` (apps/api/src/routes/staff.ts).
 *
 * Every answer is about the session's store (2026-12-04, one database, two
 * stores): its people, and each one's role and switches THERE. Anybody signed
 * in reads the list; every write is a superadmin's, which the API checks on
 * each endpoint whatever this screen draws.
 *
 * Server data in TanStack Query, keyed under `staff`, like the session beside
 * it. Staff logins are NOT in the store (`mock/store.ts`): the store is the
 * shop's data every till shares, and who may sign in is neither the shop's
 * data nor something every till should hold a copy of.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api.js";
import { sessionKey } from "./session.js";

export type StoreRole = "SUPERADMIN" | "ADMIN";

/** One person as this store's Account tab shows them. */
export interface StoreAccount {
  readonly id: string;
  readonly username: string;
  readonly name: string;
  /** May sign in at all — the account, in every store. */
  readonly active: boolean;
  /** False: the account has no password at all and cannot sign in yet. */
  readonly hasPassword: boolean;
  readonly mustChangePassword: boolean;
  /** ISO string, or null if they have never signed in. */
  readonly lastLoginAt: string | null;
  readonly createdAt: string;
  /** The role in this store. */
  readonly role: StoreRole;
  /** May approve edits in this store — only widatech changes it. */
  readonly canApprove: boolean;
  /** May open Financial & Report in this store. */
  readonly canViewFinance: boolean;
  /** Every store the account has, by key. */
  readonly stores: readonly string[];
}

export const storeAccountsKey = ["staff", "accounts"] as const;

export function useStoreAccounts(enabled = true) {
  return useQuery({
    queryKey: storeAccountsKey,
    queryFn: async () =>
      (await api<{ accounts: StoreAccount[] }>("/api/staff")).accounts,
    enabled,
  });
}

/**
 * A write, then the list read again — and the session too, because a change
 * to one's own row (Finance, say) changes one's own menu at once rather than
 * at the next session check.
 */
function useAccountMutation<I, O>(run: (input: I) => Promise<O>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: storeAccountsKey }),
        qc.invalidateQueries({ queryKey: sessionKey }),
      ]),
  });
}

const path = (id: string, rest = "") =>
  `/api/staff/${encodeURIComponent(id)}${rest}`;

/** A new person: ADMIN of this store, or SUPERADMIN of every store. */
export function useCreateAccount() {
  return useAccountMutation(
    (input: {
      username: string;
      name: string;
      role: StoreRole;
      canApprove?: boolean;
      canViewFinance?: boolean;
    }) =>
      api<{ account: StoreAccount }>("/api/staff", {
        method: "POST",
        body: input,
      }),
  );
}

/** The account itself: its name, and whether it may sign in. */
export function useUpdateAccount() {
  return useAccountMutation(
    ({ id, ...patch }: { id: string; name?: string; active?: boolean }) =>
      api<{ account: StoreAccount }>(path(id), {
        method: "PATCH",
        body: patch,
      }),
  );
}

/** Role, Approve and Finance in this store. */
export function useSetAccess() {
  return useAccountMutation(
    ({
      id,
      ...access
    }: {
      id: string;
      role: StoreRole;
      canApprove: boolean;
      canViewFinance: boolean;
    }) =>
      api<{ account: StoreAccount }>(path(id, "/access"), {
        method: "PUT",
        body: access,
      }),
  );
}

/** Take this store away from somebody — never a superadmin's. */
export function useRemoveAccess() {
  return useAccountMutation((id: string) =>
    api<{ id: string; stores: string[] }>(path(id, "/access"), {
      method: "DELETE",
    }),
  );
}

export function useResetPassword() {
  return useAccountMutation((id: string) =>
    api<{ account: StoreAccount }>(path(id, "/reset-password"), {
      method: "POST",
    }),
  );
}
