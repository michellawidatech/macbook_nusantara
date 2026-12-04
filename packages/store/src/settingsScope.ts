/**
 * Which settings are one store's and which both stores share (one database,
 * two stores, 2026-12-04 — docs/superpowers/plans/2026-12-04-one-database-stores.md,
 * "Which `AppSetting` keys are per store").
 *
 * - **Store:** `shop.*` (Shop identity), `story.*` (the price-list story names
 *   a location and contacts) and `finance.*` (opening cash and bank, the
 *   Shopee base — "bank, QRIS/EDC, cash separate per store").
 * - **Master:** everything else — battery bands, marketplace, the DP rule.
 *
 * A store key is stored unprefixed for Gading Serpong, so its rows stay
 * exactly what they were, and as `store2:<key>` for Pagedangan.
 *
 * Pure: no Prisma, no I/O.
 */
import type { z } from "zod";
import type { serverSchemas } from "./schemas.js";

export const STORE_SETTING_PREFIXES = ["shop.", "story.", "finance."] as const;

/** The store that keeps its setting keys as they always were. */
const UNPREFIXED_STORE = "main";

/** The `AppSetting.key` a setting is stored under in `store`. */
export function storedSettingKey(store: string, key: string): string {
  if (store === UNPREFIXED_STORE) return key;
  if (!STORE_SETTING_PREFIXES.some((p) => key.startsWith(p))) return key;
  return `${store}:${key}`;
}

/** The settings singleton, as the server holds it. */
export type SettingsRow = z.output<typeof serverSchemas.singletons.settings>;

/**
 * Each field of the settings singleton: shared by both stores, or one
 * store's. Read by the API's gate (a master field is a superadmin's to
 * change). It says in fields what `STORE_SETTING_PREFIXES` says in keys:
 * a field is "store" exactly when its `AppSetting` key (`SETTING_KEYS` in
 * packages/db/src/store/adapters/singletons.ts) starts with one of them.
 */
export const SETTING_FIELD_SCOPE: {
  readonly [F in keyof SettingsRow]-?: "master" | "store";
} = {
  batteryGoodMin: "master",
  batteryFairMin: "master",
  cycleGoodMax: "master",
  cycleFairMax: "master",
  marketplaceMarkupPct: "master",
  marketplaceFees: "master",
  openingCash: "store",
  openingBank: "store",
  openingBalanceAt: "store",
  booksClosedAt: "store",
  marketplacePotFrom: "store",
  shopeeBalanceBase: "store",
  shopeeBalanceBaseAt: "store",
  shopName: "store",
  shopTagline: "store",
  shopAddress: "store",
  shopContact: "store",
  dpAmount: "master",
  dpDays: "master",
  storyPromo: "store",
  storyTitleTop: "store",
  storyTitleBottom: "store",
  storySubtitle: "store",
  storyChips: "store",
  storyListTitle: "store",
  storyInstagram: "store",
  storyWhatsapp: "store",
  storyLocation: "store",
};
