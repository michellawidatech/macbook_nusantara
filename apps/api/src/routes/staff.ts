/**
 * /api/staff — the Account tab: the session store's people and their role
 * there (owner ask 2026-09-18: "Ersen can manage all the password account";
 * one database, two stores, 2026-12-04: "a role per store").
 *
 * Every answer is about `req.store`. Anybody signed in reads the list — an
 * admin sees its store's Account tab, read-only — and every write is a
 * superadmin's (`requireSuperadmin`, per endpoint: the SPA hiding a button is
 * a courtesy, never a control).
 *
 *  - `POST /`             a new person: ADMIN of this store, or SUPERADMIN of
 *                         every store, on the shop's initial password.
 *  - `PATCH /:id`         name, signed-in on/off.
 *  - `PUT /:id/access`    role, Approve and Finance in this store — adds an
 *                         existing account to it, too.
 *  - `DELETE /:id/access` takes this store away.
 *  - `POST /:id/reset-password` back to the initial password.
 *
 * Role and both switches live in `StaffStore` (packages/db/src/staffAccess.ts),
 * audited per row as `StaffStore` `<staffId>:<store>`; the account itself
 * (name, sign-in, password) stays `Staff`.
 *
 * What this router deliberately cannot do:
 *
 *  - **Delete** an account. A `Staff` row is named by every UnitEvent, sale and
 *    audit row that person ever wrote (CLAUDE.md: nothing is hard-deleted).
 *    Deactivating ends every session at once — `requireAuth` checks `active`
 *    on each request — and keeps the history attributable.
 *  - **See or set anyone's password.** A reset puts the account back on the
 *    shop's initial password with `mustChangePassword`, so the person chooses
 *    their own at the next sign-in. Nothing here ever returns a hash.
 *  - **Touch a service account** (the chat agent, the system row, the B2Soft
 *    import's author). They have no store and are not even listed.
 *  - **Let anybody but `widatech` change who approves** (2026-11-13: "make a
 *    toggle where only I have access to change the access"), in any store, by
 *    any route — a new account, a switch, a promotion that would carry the
 *    switch into the other store, a store taken away (auth/storeAccounts.ts).
 *  - **Lock the shop out of itself.** Nobody demotes, deactivates or removes
 *    themselves; the one asking is a superadmin, so one always remains.
 */

import { Router, type Request, type RequestHandler } from "express";
import { z } from "zod";
import {
  accessOf,
  announcePeople,
  isServiceAccount,
  removeStoreAccess,
  setStoreAccess,
  SERVICE_ACCOUNT_USERNAMES,
  STORES,
  StoreAccessError,
  UNUSABLE_PASSWORD_HASH,
  type PrismaClient,
  type StoreAccess,
  type StoreKey,
  type StoreRole,
} from "@nusantara/db";
import {
  APPROVAL_ADMIN_USERNAME,
  INITIAL_PASSWORD,
  USERNAME_PATTERN,
} from "@nusantara/domain";
import type { Logger } from "@nusantara/logging";
import { ApiError, notFound } from "../errors.js";
import { hashPassword } from "../auth/credentials.js";
import type { AuthenticatedStaff } from "../auth/middleware.js";
import type { LoginLimiter } from "../auth/rateLimit.js";
import { approvalChanged, auditAccess } from "../auth/storeAccounts.js";

export interface StaffRouterDeps {
  /** The one database — accounts are global, their roles per store. */
  readonly db: PrismaClient;
  readonly logger: Logger;
  readonly limiter: LoginLimiter;
  /** Passed in so the mount says who may write here (see routes/kontrol.ts). */
  readonly requireSuperadmin: RequestHandler;
}

const ROLES = ["SUPERADMIN", "ADMIN"] as const;

const createSchema = z
  .object({
    username: z
      .string()
      .trim()
      .toLowerCase()
      .regex(USERNAME_PATTERN, "Nama pengguna tidak valid."),
    name: z.string().trim().min(1).max(80),
    role: z.enum(ROLES),
    canApprove: z.boolean().optional(),
    canViewFinance: z.boolean().optional(),
  })
  .strict();

/** The account itself. Role and the switches are `PUT /:id/access`. */
const patchSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Tidak ada yang diubah.");

const accessSchema = z
  .object({
    role: z.enum(ROLES),
    canApprove: z.boolean(),
    canViewFinance: z.boolean(),
  })
  .strict();

const idParams = z.object({ id: z.string().min(1).max(64) });

/** What the table shows. Never the hash — only whether one is usable. */
const ACCOUNT_SELECT = {
  id: true,
  username: true,
  name: true,
  active: true,
  mustChangePassword: true,
  lastLoginAt: true,
  createdAt: true,
  passwordHash: true,
} as const;

type AccountRow = {
  id: string;
  username: string;
  name: string;
  active: boolean;
  mustChangePassword: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
  passwordHash: string;
};

/** One person as the Account tab of `store` shows them. */
export interface StoreAccount {
  id: string;
  username: string;
  name: string;
  active: boolean;
  /**
   * False for an account that has never been given a password (the seed's
   * placeholder, or a leftover Auth0-only account): it cannot sign in until
   * a superadmin resets it.
   */
  hasPassword: boolean;
  mustChangePassword: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
  role: StoreRole;
  canApprove: boolean;
  canViewFinance: boolean;
  /** Every store the account has a row in, in `STORES` order. */
  stores: StoreKey[];
}

function present(
  row: AccountRow,
  access: readonly StoreAccess[],
  store: StoreKey,
): StoreAccount {
  const here = access.find((a) => a.store === store);
  if (here === undefined) {
    throw new Error(`Account ${row.id} has no row for store ${store}.`);
  }
  const { passwordHash, ...rest } = row;
  return {
    ...rest,
    hasPassword:
      passwordHash !== UNUSABLE_PASSWORD_HASH &&
      passwordHash.startsWith("$argon2"),
    role: here.role,
    canApprove: here.canApprove,
    canViewFinance: here.canViewFinance,
    stores: access.map((a) => a.store),
  };
}

const ORDER = STORES.map((s) => s.key);

const reject = (message: string, field?: string) =>
  new ApiError(400, "VALIDASI", message, field ? { field } : {});

const approvalAdminOnly = () =>
  new ApiError(
    403,
    "AKSES_DITOLAK",
    "Hanya akun widatech yang bisa mengubah siapa yang boleh menyetujui.",
    { field: "canApprove" },
  );

/** The field a zod failure names — an unknown key included. */
function fieldOf(error: z.ZodError): string | undefined {
  const issue = error.issues[0];
  if (issue === undefined) return undefined;
  if (issue.path[0] !== undefined) return String(issue.path[0]);
  if (issue.code === "unrecognized_keys") return issue.keys[0];
  return undefined;
}

export function staffRouter(deps: StaffRouterDeps): Router {
  const { db, logger, limiter, requireSuperadmin } = deps;
  const router = Router();

  const meta = (req: Request) => ({
    requestId: req.get("x-request-id") ?? null,
    ip: req.ip ?? null,
  });

  /**
   * A person of this store: a non-service account with a row for `store`.
   * Anyone else — the other store's people included — is "not found".
   */
  async function personHere(id: string, store: StoreKey) {
    const row = await db.staff.findUnique({
      where: { id },
      select: ACCOUNT_SELECT,
    });
    if (row === null || isServiceAccount(row.username)) return null;
    const access = await accessOf(db, id);
    if (!access.some((a) => a.store === store)) return null;
    return { row, access };
  }

  router.get("/", (req, res, next) => {
    void (async () => {
      try {
        const store = req.store as StoreKey;
        const rows = await db.staff.findMany({
          where: {
            username: { notIn: [...SERVICE_ACCOUNT_USERNAMES] },
            storeAccess: { some: { store } },
          },
          select: { ...ACCOUNT_SELECT, storeAccess: true },
          orderBy: [{ active: "desc" }, { name: "asc" }],
        });
        const accounts = rows.map(({ storeAccess, ...row }) => {
          const access = storeAccess
            .filter((a) => ORDER.includes(a.store as StoreKey))
            .sort(
              (a, b) =>
                ORDER.indexOf(a.store as StoreKey) -
                ORDER.indexOf(b.store as StoreKey),
            )
            .map((a) => ({ ...a, store: a.store as StoreKey }));
          return present(row, access, store);
        });
        res.json({ accounts });
      } catch (error) {
        next(error);
      }
    })();
  });

  router.post("/", requireSuperadmin, (req, res, next) => {
    void (async () => {
      try {
        const parsed = createSchema.safeParse(req.body);
        if (!parsed.success) {
          const field = fieldOf(parsed.error) ?? "username";
          next(
            reject(
              field === "username"
                ? "Nama pengguna 2–32 karakter: huruf kecil, angka, titik, garis bawah atau tanda hubung, diawali huruf atau angka."
                : "Data akun tidak valid.",
              field,
            ),
          );
          return;
        }
        const { username, name, role } = parsed.data;
        const canApprove = parsed.data.canApprove ?? false;
        const canViewFinance = parsed.data.canViewFinance ?? false;
        if (isServiceAccount(username)) {
          next(reject("Nama pengguna ini dipakai sistem.", "username"));
          return;
        }
        const taken = await db.staff.findUnique({
          where: { username },
          select: { id: true },
        });
        if (taken !== null) {
          next(
            new ApiError(409, "KONFLIK", "Nama pengguna sudah dipakai.", {
              field: "username",
            }),
          );
          return;
        }
        const me = req.staff as AuthenticatedStaff;
        if (canApprove && me.username !== APPROVAL_ADMIN_USERNAME) {
          next(approvalAdminOnly());
          return;
        }

        const store = req.store as StoreKey;
        const passwordHash = await hashPassword(INITIAL_PASSWORD);
        const now = new Date();
        const created = await db.$transaction(async (tx) => {
          const row = await tx.staff.create({
            data: {
              username,
              name,
              // The legacy columns: written in step by setStoreAccess.
              role: "STAFF",
              canApprove: false,
              active: true,
              passwordHash,
              mustChangePassword: true,
              createdAt: now,
            },
            select: { id: true },
          });
          await setStoreAccess(tx, {
            staffId: row.id,
            store,
            role,
            canApprove,
            canViewFinance,
          });
          const access = await accessOf(tx, row.id);
          await tx.auditLog.create({
            data: {
              storeId: store,
              at: now,
              staffId: me.id,
              entity: "Staff",
              entityId: row.id,
              action: "CREATE",
              after: `${username} ${role}`,
              ...meta(req),
            },
          });
          await auditAccess(tx, {
            staffId: row.id,
            before: [],
            after: access,
            actorId: me.id,
            at: now,
            ...meta(req),
          });
          const account = await tx.staff.findUniqueOrThrow({
            where: { id: row.id },
            select: ACCOUNT_SELECT,
          });
          return present(account, access, store);
        });
        logger.info(
          {
            evt: "staff.created",
            ctx: { staffId: created.id, by: me.id, store },
          },
          "akun staf dibuat",
        );
        res.status(201).json({ account: created });
      } catch (error) {
        next(error);
      }
    })();
  });

  router.patch("/:id", requireSuperadmin, (req, res, next) => {
    void (async () => {
      try {
        const params = idParams.safeParse(req.params);
        const parsed = patchSchema.safeParse(req.body);
        if (!params.success || !parsed.success) {
          next(
            reject(
              "Data akun tidak valid.",
              parsed.success ? undefined : fieldOf(parsed.error),
            ),
          );
          return;
        }
        const me = req.staff as AuthenticatedStaff;
        const store = req.store as StoreKey;
        const id = params.data.id;
        const patch = parsed.data;

        const found = await personHere(id, store);
        if (found === null) {
          next(notFound("Akun"));
          return;
        }
        const target = found.row;
        const deactivates = patch.active === false && target.active;
        if (id === me.id && deactivates) {
          next(
            reject(
              "Anda tidak bisa menonaktifkan akun Anda sendiri.",
              "active",
            ),
          );
          return;
        }

        const now = new Date();
        const updated = await db.$transaction(async (tx) => {
          const row = await tx.staff.update({
            where: { id },
            data: {
              ...(patch.name !== undefined ? { name: patch.name } : {}),
              ...(patch.active !== undefined ? { active: patch.active } : {}),
            },
            select: ACCOUNT_SELECT,
          });
          // Deactivated means out now, not at the session's expiry. requireAuth
          // already refuses an inactive account per request; revoking as well
          // keeps the sessions list honest.
          if (deactivates) {
            await tx.staffSession.updateMany({
              where: { staffId: id, revokedAt: null },
              data: { revokedAt: now },
            });
          }
          // A rename or a switch-off moves the till's salesperson picker in
          // every store the person is in (setStoreAccess announces the rest).
          await announcePeople(
            tx,
            id,
            found.access.map((a) => a.store),
          );
          // One audit row per field that actually moved, with both values —
          // neither is a secret.
          const moved = (
            [
              ["name", target.name, row.name],
              ["active", String(target.active), String(row.active)],
            ] as const
          ).filter(([, before, after]) => before !== after);
          for (const [field, before, after] of moved) {
            await tx.auditLog.create({
              data: {
                storeId: store,
                at: now,
                staffId: me.id,
                entity: "Staff",
                entityId: id,
                action:
                  field === "active" && after === "false"
                    ? "ARCHIVE"
                    : "UPDATE",
                field,
                before,
                after,
                ...meta(req),
              },
            });
          }
          return row;
        });
        res.json({ account: present(updated, found.access, store) });
      } catch (error) {
        next(error);
      }
    })();
  });

  /**
   * Role, Approve and Finance in this store. An account without a row here
   * gets one — how a person joins a second store. SUPERADMIN means every
   * store (`setStoreAccess`); ADMIN on a superadmin leaves only this store.
   */
  router.put("/:id/access", requireSuperadmin, (req, res, next) => {
    void (async () => {
      try {
        const params = idParams.safeParse(req.params);
        const parsed = accessSchema.safeParse(req.body);
        if (!params.success || !parsed.success) {
          next(
            reject(
              "Data akses tidak valid.",
              parsed.success ? undefined : fieldOf(parsed.error),
            ),
          );
          return;
        }
        const me = req.staff as AuthenticatedStaff;
        const store = req.store as StoreKey;
        const id = params.data.id;
        const target = await db.staff.findUnique({
          where: { id },
          select: ACCOUNT_SELECT,
        });
        if (target === null || isServiceAccount(target.username)) {
          next(notFound("Akun"));
          return;
        }
        if (id === me.id && parsed.data.role !== "SUPERADMIN") {
          next(reject("Anda tidak bisa menurunkan akun Anda sendiri.", "role"));
          return;
        }

        const now = new Date();
        const access = await db.$transaction(async (tx) => {
          const before = await accessOf(tx, id);
          await setStoreAccess(tx, { staffId: id, store, ...parsed.data });
          const after = await accessOf(tx, id);
          // Thrown inside the transaction: nothing of the write survives.
          if (
            me.username !== APPROVAL_ADMIN_USERNAME &&
            approvalChanged(before, after)
          ) {
            throw approvalAdminOnly();
          }
          await auditAccess(tx, {
            staffId: id,
            before,
            after,
            actorId: me.id,
            at: now,
            ...meta(req),
          });
          return after;
        });
        logger.info(
          {
            evt: "staff.access",
            ctx: { staffId: id, by: me.id, store, role: parsed.data.role },
          },
          "akses toko akun diubah",
        );
        res.json({ account: present(target, access, store) });
      } catch (error) {
        next(error);
      }
    })();
  });

  /**
   * Take this store away from an account. Never a superadmin's (they have
   * every store — demote first), never an account's last store, never one's
   * own. A session of theirs still in this store is moved on its next request
   * (`requireAuth`).
   */
  router.delete("/:id/access", requireSuperadmin, (req, res, next) => {
    void (async () => {
      try {
        const params = idParams.safeParse(req.params);
        if (!params.success) {
          next(reject("Id akun tidak valid."));
          return;
        }
        const me = req.staff as AuthenticatedStaff;
        const store = req.store as StoreKey;
        const id = params.data.id;
        const found = await personHere(id, store);
        if (found === null) {
          next(notFound("Akun"));
          return;
        }
        if (id === me.id) {
          next(reject("Anda tidak bisa mengeluarkan akun Anda sendiri.", "id"));
          return;
        }

        const now = new Date();
        const after = await db.$transaction(async (tx) => {
          const before = await accessOf(tx, id);
          try {
            await removeStoreAccess(tx, id, store);
          } catch (error) {
            if (error instanceof StoreAccessError) {
              throw reject(
                before.find((a) => a.store === store)?.role === "SUPERADMIN"
                  ? "Superadmin ada di setiap toko. Turunkan dulu perannya."
                  : "Ini satu-satunya toko akun ini.",
                "id",
              );
            }
            throw error;
          }
          const rows = await accessOf(tx, id);
          if (
            me.username !== APPROVAL_ADMIN_USERNAME &&
            approvalChanged(before, rows)
          ) {
            throw approvalAdminOnly();
          }
          await auditAccess(tx, {
            staffId: id,
            before,
            after: rows,
            actorId: me.id,
            at: now,
            ...meta(req),
          });
          return rows;
        });
        logger.info(
          {
            evt: "staff.access.removed",
            ctx: { staffId: id, by: me.id, store },
          },
          "akun dikeluarkan dari toko",
        );
        res.json({ id, stores: after.map((a) => a.store) });
      } catch (error) {
        next(error);
      }
    })();
  });

  /**
   * Put an account back on the shop's initial password.
   *
   * Every session of it ends in the same transaction, so whoever was signed in
   * as it — the forgetful owner of the account or somebody else — is out, and
   * the next sign-in has to choose a new password. The login throttle on that
   * username is forgotten too: a person locked out by their own typos should
   * not wait five minutes after a superadmin has already vouched for them.
   *
   * Not for your own account — that is Change password, which asks for the
   * current one. A superadmin who has forgotten their own uses the staff CLI
   * on the server, which is the one door that does not need a session.
   */
  router.post("/:id/reset-password", requireSuperadmin, (req, res, next) => {
    void (async () => {
      try {
        const params = idParams.safeParse(req.params);
        if (!params.success) {
          next(reject("Id akun tidak valid."));
          return;
        }
        const me = req.staff as AuthenticatedStaff;
        const store = req.store as StoreKey;
        const id = params.data.id;
        if (id === me.id) {
          next(
            reject("Untuk akun Anda sendiri, pakai Ganti kata sandi.", "id"),
          );
          return;
        }
        const found = await personHere(id, store);
        if (found === null) {
          next(notFound("Akun"));
          return;
        }

        const passwordHash = await hashPassword(INITIAL_PASSWORD);
        const now = new Date();
        const updated = await db.$transaction(async (tx) => {
          const row = await tx.staff.update({
            where: { id },
            data: { passwordHash, mustChangePassword: true },
            select: ACCOUNT_SELECT,
          });
          await tx.staffSession.updateMany({
            where: { staffId: id, revokedAt: null },
            data: { revokedAt: now },
          });
          await tx.auditLog.create({
            data: {
              storeId: store,
              at: now,
              staffId: me.id,
              entity: "Staff",
              entityId: id,
              action: "UPDATE",
              field: "passwordHash",
              after: "RESET",
              ...meta(req),
            },
          });
          return row;
        });
        limiter.clearUser(found.row.username);
        logger.info(
          { evt: "staff.password.reset", ctx: { staffId: id, by: me.id } },
          "kata sandi akun direset",
        );
        res.json({ account: present(updated, found.access, store) });
      } catch (error) {
        next(error);
      }
    })();
  });

  return router;
}
