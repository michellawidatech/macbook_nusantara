/**
 * /api/kontrol — Activity: a read-only window onto the audit log.
 *
 * Per store (one database, two stores, 2026-12-04): any signed-in account
 * reads the rows of the store its session is in, and only those; clearing is
 * a superadmin's, and clears that store's rows only (`audit_log_clear(store)`).
 * A row of a finance collection (`FINANCE_COLLECTIONS`) carries money in its
 * before/after, so it is shown only to an account with finance in the store —
 * the same rule `auth/financeScope.ts` applies to the store itself.
 *
 * This replaces a stub. The route existed since S6 and answered
 * `{ entries: [] }` unconditionally, which made the owner-only guard provable
 * (a non-owner got a 403) while the body itself was a lie: three call sites
 * have been writing `AuditLog` rows all along — sign-in and password changes
 * (routes/auth.ts), the owner's account screen (routes/staff.ts) and the staff
 * CLIs (cli/) — and none of them could be read back.
 *
 * `AuditLog` is append-only for the app role by privilege, not by convention
 * (invariant 14, migration 20260815060658: INSERT and SELECT, with UPDATE and
 * DELETE revoked). So this router is a reader, with ONE exception the owner
 * asked for on 2026-10-22: `DELETE /audit` clears the WHOLE log through the
 * SECURITY DEFINER function `audit_log_clear()` (migration
 * 20261022150000) and writes one fresh row saying who cleared it and how many
 * rows went. There is still no route that edits a row or takes single rows
 * out — the function has no such form.
 *
 * `entity`/`entityId` are untyped by design — an audit row must outlive the
 * table it points at, so it is the one link in the schema that is not an FK.
 * That means this cannot join the subject in, and does not pretend to: it
 * returns the pair and lets the caller resolve it.
 */

import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { Prisma, type PrismaClient, type StoreKey } from "@nusantara/db";
import { FINANCE_COLLECTIONS } from "@nusantara/store";
import { ApiError } from "../errors.js";

/** Every member of `AuditAction`. Kept as a literal so an unknown value 400s. */
const ACTIONS = [
  "CREATE",
  "UPDATE",
  "DELETE",
  "ARCHIVE",
  "LOGIN",
  "LOGIN_GAGAL",
  "EKSPOR",
] as const;

/** A comma-separated multi-select, as it appears in the URL. */
const csv = <T extends string>(values: readonly [T, ...T[]]) =>
  z
    .string()
    .optional()
    .transform((v) =>
      v === undefined || v === ""
        ? []
        : v
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
    )
    .pipe(z.array(z.enum(values)));

const querySchema = z.object({
  /** Free text over entity, entityId and requestId — the three ids a reader has. */
  q: z.string().trim().max(64).optional(),
  entity: z.string().trim().max(64).optional(),
  entityId: z.string().trim().max(64).optional(),
  action: csv(ACTIONS),
  staffId: z.string().trim().max(64).optional(),
  /** ISO instants. Half-open [from, to) so consecutive days do not overlap. */
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  perPage: z.coerce.number().int().min(1).max(200).default(50),
});

export interface AuditEntry {
  readonly id: string;
  /** ISO. */
  readonly at: string;
  readonly action: string;
  readonly entity: string;
  readonly entityId: string;
  readonly field: string | null;
  readonly before: string | null;
  readonly after: string | null;
  readonly requestId: string | null;
  readonly ip: string | null;
  /** Null for a row written before any staff existed, or by a deleted account. */
  readonly staff: {
    readonly id: string;
    readonly name: string;
    readonly username: string;
  } | null;
}

export interface KontrolDeps {
  readonly db: PrismaClient;
  /**
   * The superadmin guard for clearing, injected rather than built here so
   * app.ts keeps deciding who may reach this — the route's authorization is a
   * property of the mount, and a router that guarded itself would hide that.
   */
  readonly requireSuperadmin: RequestHandler;
}

export function kontrolRouter({ db, requireSuperadmin }: KontrolDeps): Router {
  const router = Router();

  // Any signed-in account: its own store's rows, never the other's.
  router.get("/audit", (req, res, next) => {
    void (async () => {
      try {
        const parsed = querySchema.safeParse(req.query);
        if (!parsed.success) {
          next(
            new ApiError(400, "VALIDASI", "Filter tidak valid.", {
              field: String(parsed.error.issues[0]?.path[0] ?? "q"),
            }),
          );
          return;
        }
        const {
          q,
          entity,
          entityId,
          action,
          staffId,
          from,
          to,
          page,
          perPage,
        } = parsed.data;

        if (from !== undefined && to !== undefined && from >= to) {
          next(
            new ApiError(
              400,
              "VALIDASI",
              "Rentang tanggal terbalik: 'from' harus sebelum 'to'.",
              { field: "from" },
            ),
          );
          return;
        }

        const where: Prisma.AuditLogWhereInput = {
          storeId: req.store as StoreKey,
          // Whatever the filter asks for, money stays with those who may see
          // it: `entity=expenses` without finance is an empty page.
          ...(req.staff?.canViewFinance === true
            ? {}
            : { AND: [{ entity: { notIn: [...FINANCE_COLLECTIONS] } }] }),
          ...(entity !== undefined && entity !== "" ? { entity } : {}),
          ...(entityId !== undefined && entityId !== "" ? { entityId } : {}),
          ...(action.length > 0 ? { action: { in: action } } : {}),
          ...(staffId !== undefined && staffId !== "" ? { staffId } : {}),
          // Half-open: `to` is exclusive, so "1st to 2nd" and "2nd to 3rd"
          // cannot both claim a row written at midnight on the 2nd.
          ...(from !== undefined || to !== undefined
            ? {
                at: {
                  ...(from !== undefined ? { gte: from } : {}),
                  ...(to !== undefined ? { lt: to } : {}),
                },
              }
            : {}),
          ...(q !== undefined && q !== ""
            ? {
                OR: [
                  { entity: { contains: q, mode: "insensitive" } },
                  { entityId: { contains: q, mode: "insensitive" } },
                  { requestId: { contains: q, mode: "insensitive" } },
                ],
              }
            : {}),
        };

        const [rows, total] = await Promise.all([
          db.auditLog.findMany({
            where,
            // Newest first, with `id` breaking ties: `at` is set by the writer
            // and two rows in one transaction share it exactly, which would
            // otherwise let a row drift between pages.
            orderBy: [{ at: "desc" }, { id: "desc" }],
            skip: (page - 1) * perPage,
            take: perPage,
            select: {
              id: true,
              at: true,
              action: true,
              entity: true,
              entityId: true,
              field: true,
              before: true,
              after: true,
              requestId: true,
              ip: true,
              staff: { select: { id: true, name: true, username: true } },
            },
          }),
          db.auditLog.count({ where }),
        ]);

        const entries: AuditEntry[] = rows.map((r) => ({
          ...r,
          at: r.at.toISOString(),
        }));

        res.json({ entries, page, perPage, total });
      } catch (error) {
        next(error);
      }
    })();
  });

  /**
   * Clear this store's activity log (owner ask 2026-10-22; per store
   * 2026-12-04). One transaction: the definer function empties the store's
   * rows, then ONE row records the clear — so a cleared log always says who
   * emptied it, when, and how much went, and never reads as a log nothing was
   * ever written to. No network I/O inside it. The other store's rows stay.
   */
  router.delete("/audit", requireSuperadmin, (req, res, next) => {
    void (async () => {
      try {
        const staffId = req.staff?.id ?? null;
        const store = req.store as StoreKey;
        const cleared = await db.$transaction(async (tx) => {
          const rows = await tx.$queryRaw<{ n: number }[]>`
            SELECT audit_log_clear(${store}::text) AS n`;
          const n = Number(rows[0]?.n ?? 0);
          await tx.auditLog.create({
            data: {
              storeId: store,
              at: new Date(),
              staffId,
              entity: "AuditLog",
              entityId: "all",
              action: "DELETE",
              before: JSON.stringify({ rows: n }),
              requestId: req.get("x-request-id") ?? null,
              ip: req.ip ?? null,
            },
          });
          return n;
        });
        res.json({ cleared });
      } catch (error) {
        next(error);
      }
    })();
  });

  return router;
}
