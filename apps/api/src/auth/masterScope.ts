/**
 * Master settings are a superadmin's (one database, two stores, 2026-12-04 —
 * docs/superpowers/specs/2026-12-04-one-database-stores-design.md, "Settings:
 * Master vs Store"). Both stores share them, so an admin of one store
 * changing them would change the other store's too.
 *
 * What the door refuses, for an account that is not SUPERADMIN in the
 * session's store:
 *
 *  - an EDIT or a REMOVAL — a row with a `base` — in a guarded master list;
 *  - a change to a `settings` field whose `SETTING_FIELD_SCOPE` is `master`
 *    (battery bands, marketplace, the DP rule).
 *
 * Inserts into the master lists stay open: Inbound and Inventory add a
 * category or a reason inline while working. Suppliers are not guarded — they
 * have their own page and are added at Inbound. A Store setting (shop
 * identity, the price-list story, opening balances) is the store admin's.
 *
 * The body is not validated here — `commitStore` does that — so anything not
 * shaped like a changeset passes through to be refused there in its usual
 * words.
 */
import type { CollectionName } from "@nusantara/store";
import { SETTING_FIELD_SCOPE, comparable } from "@nusantara/store";
import { ApiError } from "../errors.js";
import type { AuthenticatedStaff } from "./middleware.js";

export const MASTER_GUARDED: ReadonlySet<CollectionName> =
  new Set<CollectionName>([
    "categories",
    "gradingCriteria",
    "gradingRules",
    "reasons",
    "reservationSources",
    "referralSources",
    "paymentMethods",
    "qcDescriptions",
  ]);

const refused = (field: string): ApiError =>
  new ApiError(
    403,
    "AKSES_DITOLAK",
    "Pengaturan master hanya bisa diubah superadmin.",
    { field },
  );

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;

/** Refuse, for anybody but a superadmin, a change to master data. */
export function assertMasterWritable(
  viewer: AuthenticatedStaff,
  changes: unknown,
): void {
  if (viewer.role === "SUPERADMIN") return;
  if (!isObject(changes)) return;

  const collections = changes["collections"];
  if (isObject(collections)) {
    for (const name of MASTER_GUARDED) {
      const change = collections[name];
      if (!isObject(change)) continue;
      const rows = change["rows"];
      if (
        Array.isArray(rows) &&
        rows.some((r) => isObject(r) && r["base"] !== undefined)
      ) {
        throw refused(name);
      }
    }
  }

  const singletons = changes["singletons"];
  const settings = isObject(singletons) ? singletons["settings"] : undefined;
  if (isObject(settings)) {
    const base = isObject(settings["base"]) ? settings["base"] : {};
    const next = isObject(settings["next"]) ? settings["next"] : {};
    for (const [field, scope] of Object.entries(SETTING_FIELD_SCOPE)) {
      if (scope !== "master") continue;
      if (comparable(base[field]) !== comparable(next[field])) {
        throw refused("settings");
      }
    }
  }
}
