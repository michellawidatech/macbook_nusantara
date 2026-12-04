/**
 * Inert since one database (2026-12-04,
 * docs/superpowers/specs/2026-12-04-one-database-stores-design.md): accounts
 * and both stores' rows live in the same database, so there is no second
 * copy of an account to keep in step. The API no longer calls this; the
 * account CLIs still do until they are rewritten for one database, which
 * deletes this file.
 */
import type { PrismaClient, StoreKey } from "@nusantara/db";

export async function mirrorStaff(
  _main: PrismaClient,
  _stores: Partial<Record<StoreKey, PrismaClient>> | undefined,
  _ids: readonly string[],
): Promise<void> {
  // Nothing to copy: one database.
}
