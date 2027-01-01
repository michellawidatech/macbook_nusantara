/**
 * The stores this POS serves (2026-12-04, docs/stores.md,
 * docs/superpowers/specs/2026-12-04-one-database-stores-design.md).
 *
 * Two shops of one owner in ONE database: Gading Serpong — the shop this app
 * was built for — and Pagedangan. Every store-owned row says whose it is
 * (`storeId`, `storeOwnership.ts`); master data and accounts are shared, and
 * a person has a role per store (`StaffStore`). A fixed list in code rather
 * than a table: there are two, and adding a third is a deploy anyway.
 */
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
}

export const STORES: readonly StoreDef[] = [
  {
    key: "main",
    name: "Gading Serpong",
    short: "GS",
    chatbot: true,
    docMark: null,
  },
  {
    key: "store2",
    name: "Pagedangan",
    short: "PGD",
    chatbot: false,
    docMark: "PGD",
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
