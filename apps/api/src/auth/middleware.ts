/**
 * Authentication and authorisation — docs/rebuild/08-data-integrity.md §9.
 *
 * "Checked **server-side, per endpoint**, from `Role` + `canApprove`. The SPA
 * hiding a button is a UX affordance, never a control."
 */

import type { Request, RequestHandler } from "express";
import {
  accessOf,
  homeStoreOf,
  isStoreKey,
  type PrismaClient,
  type StoreAccess,
  type StoreKey,
  type StoreRole,
} from "@nusantara/db";
import { type Logger, setStaffId } from "@nusantara/logging";
import type { ApiConfig } from "../config.js";
import { ApiError, forbidden, unauthenticated } from "../errors.js";
import { hashSessionToken } from "./credentials.js";

/**
 * Who is asking, in the store the session is in (one database, two stores,
 * 2026-12-04). `role` and both switches are the account's `StaffStore` row
 * for `req.store` — Finance and Approve are per store, per person.
 */
export interface AuthenticatedStaff {
  readonly id: string;
  readonly username: string;
  readonly name: string;
  /** SUPERADMIN: every store, Master settings, accounts. ADMIN: this store. */
  readonly role: StoreRole;
  readonly canApprove: boolean;
  /** May read this store's money — Financial & Report (owner ask 2026-10-16). */
  readonly canViewFinance: boolean;
  /**
   * May open the chatbot audit (/audit, 2026-11-18 — Widatech only). Never
   * in /api/staff: the owner can neither see nor change it. Not per store:
   * the chatbot is Gading Serpong's alone.
   */
  readonly canViewAudit: boolean;
  /**
   * Still on a password somebody else chose. `requirePasswordChanged` turns
   * every business route away until it is false.
   */
  readonly mustChangePassword: boolean;
  /** Every store this account has a row in, in `STORES` order. */
  readonly stores: readonly StoreKey[];
}

declare module "express-serve-static-core" {
  interface Request {
    staff?: AuthenticatedStaff;
    sessionId?: string;
    /** The store this session is working in. Always set by `requireAuth`. */
    store?: StoreKey;
  }
}

/**
 * The store a signed-in request works in. `requireAuth` always sets it; a
 * route reached without it was mounted wrong, and answers as unauthenticated
 * rather than guessing a store.
 */
export function storeOfRequest(req: Request): StoreKey {
  if (req.store === undefined) throw unauthenticated();
  return req.store;
}

/**
 * The account as it is in `store`, from its row there. `store` must be one
 * of `access` — the callers have checked.
 */
export function staffIn(
  account: {
    readonly id: string;
    readonly username: string;
    readonly name: string;
    readonly canViewAudit: boolean;
    readonly mustChangePassword: boolean;
  },
  access: readonly StoreAccess[],
  store: StoreKey,
): AuthenticatedStaff {
  const row = access.find((a) => a.store === store);
  if (row === undefined) {
    throw new Error(`Account ${account.id} has no row for store ${store}.`);
  }
  return {
    id: account.id,
    username: account.username,
    name: account.name,
    role: row.role,
    canApprove: row.canApprove,
    canViewFinance: row.canViewFinance,
    canViewAudit: account.canViewAudit,
    mustChangePassword: account.mustChangePassword,
    stores: access.map((a) => a.store),
  };
}

export interface AuthDeps {
  readonly db: PrismaClient;
  readonly config: ApiConfig;
}

const storeMoved = (): ApiError =>
  new ApiError(
    409,
    "TOKO_BERUBAH",
    "Akses toko akun ini berubah. Muat ulang halaman.",
  );

/**
 * Resolve the cookie to a live session, or reject.
 *
 * A session is live only if it has not been revoked, has not passed its
 * absolute expiry, and belongs to a staff row that is still active — a
 * deactivated account loses its existing sessions immediately, not at expiry.
 *
 * And only in a store the account still has (2026-12-04). Read per request
 * from `StaffStore`, so a store taken away while somebody is signed in to it
 * serves them nothing more: the session is moved to the account's home store
 * and the request answers 409 `TOKO_BERUBAH` (the web app reloads); an
 * account left with no store at all is signed out.
 */
export function requireAuth({ db, config }: AuthDeps): RequestHandler {
  return (req, _res, next) => {
    void (async () => {
      try {
        const raw = (req.cookies as Record<string, unknown> | undefined)?.[
          config.cookieName
        ];
        if (typeof raw !== "string" || raw === "") {
          next(unauthenticated());
          return;
        }

        const session = await db.staffSession.findUnique({
          where: { tokenHash: hashSessionToken(raw) },
          select: {
            id: true,
            expiresAt: true,
            revokedAt: true,
            store: true,
            staff: {
              select: {
                id: true,
                username: true,
                name: true,
                canViewAudit: true,
                active: true,
                mustChangePassword: true,
              },
            },
          },
        });

        if (
          session === null ||
          session.revokedAt !== null ||
          session.expiresAt <= new Date() ||
          !session.staff.active
        ) {
          next(unauthenticated());
          return;
        }

        const access = await accessOf(db, session.staff.id);
        const home = homeStoreOf(access);
        if (home === undefined) {
          // No store left anywhere: the session is over, not merely refused.
          await db.staffSession.updateMany({
            where: { id: session.id, revokedAt: null },
            data: { revokedAt: new Date() },
          });
          next(unauthenticated());
          return;
        }
        const here = session.store;
        if (!isStoreKey(here) || !access.some((a) => a.store === here)) {
          await db.staffSession.update({
            where: { id: session.id },
            data: { store: home },
          });
          next(storeMoved());
          return;
        }

        req.staff = staffIn(session.staff, access, here);
        req.sessionId = session.id;
        req.store = here;

        // From here every log line in this request carries sid (05 §2).
        setStaffId(session.staff.id);
        next();
      } catch (error) {
        next(error);
      }
    })();
  };
}

/**
 * The first sign-in gate (owner ask 2026-09-18).
 *
 * An account on the shop's initial password — or on one an owner set while
 * resetting it — is known to more people than its owner. Such a session may
 * read who it is and choose a new password (both live on the auth router,
 * mounted before this) and nothing else: every other route answers
 * 403 GANTI_SANDI, which the SPA reads as "show the change-password screen".
 *
 * Server-side, per request, from the row `requireAuth` just read — the SPA
 * showing that screen is a courtesy, never the control (08 §9).
 */
export function requirePasswordChanged(): RequestHandler {
  return (req, _res, next) => {
    if (req.staff?.mustChangePassword === true) {
      next(
        new ApiError(
          403,
          "GANTI_SANDI",
          "Ganti kata sandi Anda dulu sebelum melanjutkan.",
        ),
      );
      return;
    }
    next();
  };
}

/**
 * Superadmin-only (2026-12-04): Master settings, every account, the chatbot,
 * WhatsApp and Instagram settings, clearing Activity. Replaces the old
 * owner-only guard; the role is the session's store's row, so an admin of
 * this store is refused whatever they may be elsewhere.
 *
 * Every denial is logged with the staff id and the target, because "repeated
 * denials are the earliest signal of a compromised or curious account" (08 §9).
 */
export function requireSuperadmin(logger: Logger): RequestHandler {
  return (req, _res, next) => {
    if (req.staff === undefined) {
      next(unauthenticated());
      return;
    }
    if (req.staff.role !== "SUPERADMIN") {
      logger.warn(
        {
          evt: "authz.denied",
          ctx: {
            staffId: req.staff.id,
            role: req.staff.role,
            store: req.store,
            target: req.originalUrl,
          },
        },
        "akses ditolak",
      );
      next(forbidden());
      return;
    }
    next();
  };
}

/**
 * The chatbot audit's door (2026-11-18): 403 unless the signed-in account has
 * `Staff.canViewAudit`. Checked per request from the row `requireAuth` read —
 * the menu link is a courtesy, never the control.
 */
export function requireAuditor(logger: Logger): RequestHandler {
  return (req, _res, next) => {
    if (req.staff === undefined) {
      next(unauthenticated());
      return;
    }
    if (!req.staff.canViewAudit) {
      logger.warn(
        {
          evt: "authz.denied",
          ctx: {
            staffId: req.staff.id,
            target: req.originalUrl,
            need: "audit",
          },
        },
        "akses ditolak",
      );
      next(forbidden());
      return;
    }
    next();
  };
}
