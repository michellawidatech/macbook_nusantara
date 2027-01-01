/**
 * Document numbers per store (docs/superpowers/specs/2026-12-04-one-database-stores-design.md):
 * Gading Serpong's stay exactly as they were — `PI-2026/12-000006` — and
 * Pagedangan's carry its mark on their own monthly sequence —
 * `PI-PGD-2026/12-000001`. The counting is the database's
 * (`next_doc_code(prefix, store)`, migration 20261204180000_store_columns);
 * the application never counts.
 */
import { Prisma, type Tx } from "./client.js";
import type { StoreKey } from "./stores.js";

export async function nextDocCode(
  tx: Tx,
  prefix: string,
  store: StoreKey,
): Promise<string> {
  const rows = await tx.$queryRaw<{ code: string }[]>(
    Prisma.sql`SELECT next_doc_code(${prefix}::text, ${store}::text) AS code`,
  );
  const code = rows[0]?.code;
  if (code === undefined) throw new Error("next_doc_code returned no row");
  return code;
}
