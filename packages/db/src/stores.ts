/**
 * The stores this POS serves (2026-12-04,
 * docs/superpowers/specs/2026-12-04-store-switcher-design.md).
 *
 * Two shops of one owner, each with its OWN database: Gading Serpong — the
 * shop this app was built for, on `DATABASE_URL` — and Pagedangan, on
 * `STORE2_DATABASE_URL`. A fixed list in code rather than a table: there are
 * two, and adding a third is a deploy anyway. Accounts, sign-in and sessions
 * always live in the main store's database; everything a store sells, buys
 * and counts lives in its own.
 */
import {
  DatabaseEnvironmentError,
  ENVIRONMENT_DATABASE,
  RETIRED_DATABASE,
  STORE2_DATABASE,
  databaseNameOf,
  resolveAppEnvironment,
  resolveDatabaseUrl,
  type AppEnvironment,
  type ResolvedDatabase,
} from "./environment.js";

export type StoreKey = "main" | "store2";

export interface StoreDef {
  readonly key: StoreKey;
  /** Its location — the line under "Macbook Nusantara" in the header. */
  readonly name: string;
  /** Short name, as the owner writes it: GS, PGD. */
  readonly short: "GS" | "PGD";
  /** Only Gading Serpong has a chatbot (owner, 2026-12-04). */
  readonly chatbot: boolean;
  /**
   * The mark in this store's document numbers — `PI-PGD-2026/12-000001` —
   * or null for Gading Serpong, whose numbers stay as they always were
   * (`PI-2026/12-000006`). The database holds the same rule: `next_doc_code`
   * and the `*_code_store_mark` CHECKs (migration 20261204180000_store_columns).
   */
  readonly docMark: string | null;
  /** The process environment variable that names its database. */
  readonly urlEnv: "DATABASE_URL" | "STORE2_DATABASE_URL";
}

export const STORES: readonly StoreDef[] = [
  {
    key: "main",
    name: "Gading Serpong",
    short: "GS",
    chatbot: true,
    docMark: null,
    urlEnv: "DATABASE_URL",
  },
  {
    key: "store2",
    name: "Pagedangan",
    short: "PGD",
    chatbot: false,
    docMark: "PGD",
    urlEnv: "STORE2_DATABASE_URL",
  },
];

export const MAIN_STORE: StoreKey = "main";

/**
 * The store the chatbot serves — the only one it may see (owner,
 * 2026-12-04). Every chatbot read of a store-owned table filters on it.
 */
export const CHATBOT_STORE: StoreKey = "main";

export function isStoreKey(key: string): key is StoreKey {
  return STORES.some((s) => s.key === key);
}

export function storeOf(key: string): StoreDef | undefined {
  return STORES.find((s) => s.key === key);
}

/** Which stores this process serves: the main one always, the second when configured. */
export function configuredStores(
  env: Record<string, string | undefined>,
): StoreKey[] {
  return STORES.filter(
    (s) => s.key === MAIN_STORE || (env[s.urlEnv]?.trim() ?? "") !== "",
  ).map((s) => s.key);
}

/**
 * The connection a store may open, or an exception. The main store is
 * `resolveDatabaseUrl` unchanged. The second refuses: nothing configured,
 * the retired database, and any database that belongs to the main store of
 * any environment — Pagedangan writing into Gading Serpong's books is the
 * mistake this exists to stop.
 */
export function resolveStoreDatabaseUrl(
  env: Record<string, string | undefined>,
  key: StoreKey,
): ResolvedDatabase {
  if (key === MAIN_STORE) return resolveDatabaseUrl(env);
  const environment = resolveAppEnvironment(env);
  const url = env["STORE2_DATABASE_URL"]?.trim();
  if (url === undefined || url === "") {
    throw new DatabaseEnvironmentError(
      `STORE2_DATABASE_URL is not set — Pagedangan wants ${STORE2_DATABASE[environment]}.`,
    );
  }
  const database = databaseNameOf(url);
  if (database === undefined) {
    throw new DatabaseEnvironmentError(
      "STORE2_DATABASE_URL is not a connection string this can read.",
    );
  }
  if (database === RETIRED_DATABASE) {
    throw new DatabaseEnvironmentError(
      `STORE2_DATABASE_URL points at ${RETIRED_DATABASE}, the previous build's database.`,
    );
  }
  if (Object.values(ENVIRONMENT_DATABASE).includes(database)) {
    throw new DatabaseEnvironmentError(
      `STORE2_DATABASE_URL names ${database}, which is a main store's database. ` +
        `Pagedangan wants ${STORE2_DATABASE[environment]}.`,
    );
  }
  const owner = (Object.keys(STORE2_DATABASE) as AppEnvironment[]).find(
    (e) => STORE2_DATABASE[e] === database,
  );
  if (owner !== undefined && owner !== environment) {
    throw new DatabaseEnvironmentError(
      `APP_ENV is ${environment} but STORE2_DATABASE_URL names ${database}, which belongs to ${owner}.`,
    );
  }
  return { environment, url, database };
}
