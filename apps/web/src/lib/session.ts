/**
 * Who is signed in.
 *
 * Server data, so it lives in TanStack Query (01 §5) keyed by section — not in
 * a bespoke context that a second copy could disagree with.
 *
 * Since 2026-09-18 sign-in is the app's own (Auth0 is gone): a form posts to
 * `/api/auth/login`, and an account still on a password somebody else chose —
 * the shop's initial one, or an owner's reset — comes back with
 * `mustChangePassword`, which `App` answers with the change-password screen
 * and nothing else. The API enforces the same thing per request (403
 * GANTI_SANDI); the screen is the courtesy, never the control.
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import {
  api,
  ApiRequestError,
  onApiRefusal,
  activeStoreKey,
  setActiveStore,
} from "./api.js";

export interface Staff {
  readonly id: string;
  readonly username: string;
  readonly name: string;
  /**
   * The role in the CURRENT store (2026-12-04, one database, two stores): a
   * SUPERADMIN has every store, the Master settings and every account; an
   * ADMIN runs their store. Ask `isSuperadmin`, not the string.
   */
  readonly role: "SUPERADMIN" | "ADMIN";
  /** Per store, per person, like Finance — this store's switch. */
  readonly canApprove: boolean;
  /**
   * May open Financial & Report (owner ask 2026-10-16: "only Ersen and
   * Dina"). The menu and the route read it; the API is what enforces it.
   */
  readonly canViewFinance: boolean;
  /**
   * May open the chatbot audit (/audit, 2026-11-18 — Widatech only). Absent
   * from an older API's answer, which reads as no.
   */
  readonly canViewAudit?: boolean;
  /** On a password somebody else chose: may do nothing but choose a new one. */
  readonly mustChangePassword: boolean;
  /**
   * Whether the CURRENT STORE has a chatbot (2026-12-04): Gading Serpong does,
   * Pagedangan does not, and every chatbot screen, tab, bell and notice is
   * hidden there. Absent from an older API's answer, which reads as on.
   */
  readonly chatbot?: boolean;
  /** The store this session is in — its location, shown under the brand. */
  readonly store?: StoreRef;
  /** Every store this account may open here. More than one: a dropdown. */
  readonly stores?: readonly StoreRef[];
  /** Client-side only: this tab was loaded for another store than the session is on now. */
  readonly storeMoved?: boolean;
}

/**
 * Master settings, account management, the chatbot's settings and clearing
 * Activity are a superadmin's (2026-12-04). The API checks again on every
 * write; this only decides what is drawn.
 */
export function isSuperadmin(
  staff: Pick<Staff, "role"> | null | undefined,
): boolean {
  return staff?.role === "SUPERADMIN";
}

export interface StoreRef {
  readonly key: string;
  readonly name: string;
}

/**
 * Remember which store this tab belongs to; every request then says so. A
 * tab keeps the store it was loaded for: when the session has since moved to
 * another (a switch in another tab), the answer says `storeMoved` and the app
 * asks for a reload instead of quietly carrying on in the other store.
 */
function adopt(staff: Staff | null): Staff | null {
  const mine = activeStoreKey();
  const theirs = staff?.store?.key;
  if (
    staff !== null &&
    mine !== undefined &&
    theirs !== undefined &&
    mine !== theirs
  ) {
    return { ...staff, storeMoved: true };
  }
  setActiveStore(theirs);
  return staff;
}

/**
 * Switch the session to another store, then load the page afresh: the
 * snapshot, open tabs and every cache in memory belong to the old store —
 * the same reason signing out reloads.
 */
export function useSwitchStore() {
  return useMutation({
    mutationFn: (store: string) =>
      api<{ staff: Staff }>("/api/auth/store", {
        method: "POST",
        body: { store },
      }),
    onSuccess: () => {
      window.location.assign("/");
    },
  });
}

/** Whether this install has a chatbot at all. Absent means on. */
export function hasChatbot(staff: { readonly chatbot?: boolean }): boolean {
  return staff.chatbot !== false;
}

export const sessionKey = ["auth", "me"] as const;

/**
 * What the gate shows when the session check is the request that hears the
 * store moved and nothing is known about the account yet: enough of a `Staff`
 * for the other-store screen, which needs none of it.
 */
const MOVED_UNKNOWN: Staff = {
  id: "",
  username: "",
  name: "",
  role: "ADMIN",
  canApprove: false,
  canViewFinance: false,
  mustChangePassword: false,
  storeMoved: true,
};

export function useSession() {
  const qc = useQueryClient();
  return useQuery({
    queryKey: sessionKey,
    queryFn: async () => {
      try {
        const { staff } = await api<{ staff: Staff }>("/api/auth/me");
        return adopt(staff);
      } catch (e) {
        // Not signed in is an answer, not a failure: it must not retry or
        // surface as an error screen.
        if (e instanceof ApiRequestError && e.status === 401) return null;
        // The store this session was in is gone or another tab moved it
        // (409 TOKO_BERUBAH, 2026-12-04): the other-store screen, which
        // reloads — not an error, and not the sign-in form.
        if (
          e instanceof ApiRequestError &&
          e.status === 409 &&
          e.code === "TOKO_BERUBAH"
        ) {
          const known = qc.getQueryData<Staff | null>(sessionKey);
          return { ...(known ?? MOVED_UNKNOWN), storeMoved: true };
        }
        throw e;
      }
    },
    staleTime: 30_000,
    retry: false,
  });
}

/**
 * Keep the session answer honest when some OTHER request finds out first.
 *
 * A session can end under a page that is open — it expired after twelve hours,
 * an owner reset the password, somebody pressed "sign out everywhere" on
 * another device — and the store's next poll is what hears about it. Without
 * this the page just stops saving; with it, a 401 anywhere drops the person on
 * the sign-in screen and a 403 GANTI_SANDI on the change-password one.
 * Registered once, by `App`.
 */
export function watchSession(qc: QueryClient): () => void {
  return onApiRefusal((status, code) => {
    if (status === 401) qc.setQueryData(sessionKey, null);
    else if (code === "TOKO_BERUBAH")
      qc.setQueryData<Staff | null>(sessionKey, (s) =>
        s ? { ...s, storeMoved: true } : s,
      );
    else if (code === "GANTI_SANDI")
      qc.setQueryData<Staff | null>(sessionKey, (s) =>
        s ? { ...s, mustChangePassword: true } : s,
      );
  });
}

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { username: string; password: string }) =>
      api<{ staff: Staff }>("/api/auth/login", { method: "POST", body: input }),
    onSuccess: ({ staff }) => {
      // Seed the cache so the shell renders without a second round trip.
      qc.setQueryData(sessionKey, adopt(staff));
    },
  });
}

/**
 * Choose a new password. The API rotates the session cookie on the way, so
 * the page carries on signed in; the cache just learns the flag is down.
 */
export function useChangePassword() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { currentPassword: string; newPassword: string }) =>
      api<{ staff: Staff }>("/api/auth/password", {
        method: "POST",
        body: input,
      }),
    onSuccess: ({ staff }) => {
      qc.setQueryData(sessionKey, adopt(staff));
    },
  });
}

/**
 * Sign out, then reload onto the sign-in screen.
 *
 * A full navigation rather than a cache reset: the store, every open tab and
 * half a sale live in this document's memory, and the next person to sign in
 * at this till must not inherit any of it. The session is revoked server-side
 * first; if that call fails (the server is unreachable) the reload still
 * happens, and the cookie dies at its own expiry.
 */
export function useLogout() {
  return useMutation({
    mutationFn: async () => {
      await api<void>("/api/auth/logout", { method: "POST" }).catch(
        () => undefined,
      );
      window.location.replace("/login");
      // Never settles; the page is on its way out. Keeps the button in its
      // loading state instead of flashing back to idle mid-navigation.
      return new Promise<void>(() => undefined);
    },
  });
}
