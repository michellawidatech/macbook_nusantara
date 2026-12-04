/**
 * The parts of the store that are not lists, and the collections carried
 * read-only.
 *
 * - `settings` is key/value rows in `AppSetting` — the table was made for
 *   exactly this (schema.prisma), so the keys are dotted and namespaced and
 *   the values are text the reader parses. The marketplace fees are one key
 *   per channel rather than one key holding a map: a JSON document in a text
 *   column would be a JSON column by another name. Shop identity, the story
 *   words and the finance figures are each store's own (`storedSettingKey`:
 *   Pagedangan's under `store2:`); the rest both stores share.
 * - `appleDbHidden` is `AppleDbHiddenModel`. Unhiding keeps the row.
 * - `myWarehouseId` belongs to the signed-in person, in the session's store:
 *   `StaffStore.defaultLocationId`.
 * - `personas`, `activePersonaId` and `corrections` are read from the chatbot's
 *   own tables; `/chat` edits them through `/api/chat`. `chats` is always
 *   empty — the inbox reads `/api/inbox`.
 */
import { DP_SETTING_KEYS } from "@nusantara/domain";
import { storedSettingKey } from "@nusantara/store";
import type { Tx } from "../../client.js";
import { StoreAccessError, setDefaultLocation } from "../../staffAccess.js";
import { MAIN_STORE, type StoreKey } from "../../stores.js";
import { StoreValidationError } from "../errors.js";
import {
  type Adapter,
  type ProjectContext,
  type SingletonOf,
  type WriteContext,
  isoOf,
} from "../context.js";

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

const SETTING_KEYS = {
  batteryGoodMin: "battery.goodMin",
  batteryFairMin: "battery.fairMin",
  cycleGoodMax: "battery.cycleGoodMax",
  cycleFairMax: "battery.cycleFairMax",
  marketplaceMarkupPct: "marketplace.markupPct",
  openingCash: "finance.openingCash",
  openingBank: "finance.openingBank",
  openingBalanceAt: "finance.openingBalanceAt",
  // Ignored since 2026-10-27 (the book close is retired); still carried so an
  // existing row loads. `booksClosedUntil` in ../context.ts has why.
  booksClosedAt: "finance.booksClosedAt",
  // From when a released marketplace payment is in the seller balance, not
  // the bank (2026-11-13). Written once, by migration 20261113090000.
  marketplacePotFrom: "finance.marketplacePotFrom",
  // Shopee's own seller balance at an instant, the starting point of the
  // Shopee balance card (2026-11-15). Written once, by migration 20261115090000.
  shopeeBalanceBase: "finance.shopeeBalanceBase",
  shopeeBalanceBaseAt: "finance.shopeeBalanceBaseAt",
  shopName: "shop.name",
  shopTagline: "shop.tagline",
  shopAddress: "shop.address",
  shopContact: "shop.contact",
  // The DP rule (2026-10-27) — `DP_SETTING_KEYS` in packages/domain.
  dpAmount: DP_SETTING_KEYS.amount,
  dpDays: DP_SETTING_KEYS.days,
  // The story image's default words (2026-11-18), one key per field.
  storyPromo: "story.promo",
  storyTitleTop: "story.titleTop",
  storyTitleBottom: "story.titleBottom",
  storySubtitle: "story.subtitle",
  storyChips: "story.chips",
  storyListTitle: "story.listTitle",
  storyInstagram: "story.instagram",
  storyWhatsapp: "story.whatsapp",
  storyLocation: "story.location",
} as const;

const FEE_PREFIX = "marketplace.fee.";

type Settings = SingletonOf<"settings">;

export async function projectSettings(
  tx: Tx,
  store: StoreKey,
): Promise<Settings> {
  const rows = await tx.appSetting.findMany();
  const stored = new Map(rows.map((r) => [r.key, r.value]));
  // Read by the setting's own key; the store's copy where it has one.
  const values = {
    get: (key: string) => stored.get(storedSettingKey(store, key)),
  };
  const num = (key: string): number | undefined => {
    const v = values.get(key)?.trim();
    if (v === undefined || v === "") return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  const money = (key: string): bigint | undefined => {
    const v = values.get(key)?.trim();
    return v === undefined || !/^-?\d+$/.test(v) ? undefined : BigInt(v);
  };
  const text = (key: string): string | undefined => {
    const v = values.get(key);
    return v === undefined || v === "" ? undefined : v;
  };
  const fees: Record<string, number> = {};
  // Marketplace fees are master: one set, under their own keys.
  for (const r of rows) {
    if (!r.key.startsWith(FEE_PREFIX) || r.value.trim() === "") continue;
    const n = Number(r.value);
    if (Number.isFinite(n)) fees[r.key.slice(FEE_PREFIX.length)] = n;
  }
  return {
    batteryGoodMin: num(SETTING_KEYS.batteryGoodMin) ?? 80,
    batteryFairMin: num(SETTING_KEYS.batteryFairMin) ?? 76,
    cycleGoodMax: num(SETTING_KEYS.cycleGoodMax),
    cycleFairMax: num(SETTING_KEYS.cycleFairMax),
    marketplaceMarkupPct: num(SETTING_KEYS.marketplaceMarkupPct),
    marketplaceFees: Object.keys(fees).length === 0 ? undefined : fees,
    openingCash: money(SETTING_KEYS.openingCash),
    openingBank: money(SETTING_KEYS.openingBank),
    openingBalanceAt: text(SETTING_KEYS.openingBalanceAt),
    booksClosedAt: text(SETTING_KEYS.booksClosedAt),
    marketplacePotFrom: text(SETTING_KEYS.marketplacePotFrom),
    shopeeBalanceBase: money(SETTING_KEYS.shopeeBalanceBase),
    shopeeBalanceBaseAt: text(SETTING_KEYS.shopeeBalanceBaseAt),
    shopName: text(SETTING_KEYS.shopName),
    shopTagline: text(SETTING_KEYS.shopTagline),
    shopAddress: text(SETTING_KEYS.shopAddress),
    shopContact: text(SETTING_KEYS.shopContact),
    // A stored zero or a fraction is no rule; absent reads as the default.
    dpAmount: ((v) => (v !== undefined && v > 0n ? v : undefined))(
      money(SETTING_KEYS.dpAmount),
    ),
    dpDays: ((v) =>
      v !== undefined && Number.isInteger(v) && v > 0 ? v : undefined)(
      num(SETTING_KEYS.dpDays),
    ),
    storyPromo: text(SETTING_KEYS.storyPromo),
    storyTitleTop: text(SETTING_KEYS.storyTitleTop),
    storyTitleBottom: text(SETTING_KEYS.storyTitleBottom),
    storySubtitle: text(SETTING_KEYS.storySubtitle),
    storyChips: text(SETTING_KEYS.storyChips),
    storyListTitle: text(SETTING_KEYS.storyListTitle),
    storyInstagram: text(SETTING_KEYS.storyInstagram),
    storyWhatsapp: text(SETTING_KEYS.storyWhatsapp),
    storyLocation: text(SETTING_KEYS.storyLocation),
  };
}

export async function writeSettings(
  ctx: WriteContext,
  base: Settings | undefined,
  next: Settings,
): Promise<void> {
  const { tx } = ctx;
  const wanted = new Map<string, string>();
  const put = (key: string, value: string | number | bigint | undefined) =>
    wanted.set(
      storedSettingKey(ctx.store, key),
      value === undefined ? "" : String(value),
    );
  for (const [field, key] of Object.entries(SETTING_KEYS) as [
    keyof typeof SETTING_KEYS,
    string,
  ][]) {
    put(key, next[field]);
  }
  const channels = new Set([
    ...Object.keys(base?.marketplaceFees ?? {}),
    ...Object.keys(next.marketplaceFees ?? {}),
  ]);
  for (const channel of channels) {
    put(`${FEE_PREFIX}${channel}`, next.marketplaceFees?.[channel]);
  }
  const existing = new Map(
    (await tx.appSetting.findMany()).map((r) => [r.key, r.value]),
  );
  for (const [key, value] of wanted) {
    const had = existing.get(key);
    if (had === value || (had === undefined && value === "")) continue;
    await tx.appSetting.upsert({
      where: { key },
      create: { key, value, updatedAt: ctx.now },
      update: { value, updatedAt: ctx.now },
    });
  }
  ctx.touchSingleton("settings");
}

// ---------------------------------------------------------------------------
// Hidden AppleDB models
// ---------------------------------------------------------------------------

export async function projectAppleDbHidden(tx: Tx): Promise<string[]> {
  const rows = await tx.appleDbHiddenModel.findMany({
    where: { hidden: true },
    orderBy: [{ updatedAt: "asc" }, { key: "asc" }],
    select: { key: true },
  });
  return rows.map((r) => r.key);
}

export async function writeAppleDbHidden(
  ctx: WriteContext,
  next: readonly string[],
): Promise<void> {
  const { tx } = ctx;
  const hiddenNow = new Set(await projectAppleDbHidden(tx));
  const wanted = new Set(next);
  for (const key of wanted) {
    if (hiddenNow.has(key)) continue;
    await tx.appleDbHiddenModel.upsert({
      where: { key },
      create: { key, hidden: true, updatedAt: ctx.now },
      update: { hidden: true, updatedAt: ctx.now },
    });
  }
  for (const key of hiddenNow) {
    if (wanted.has(key)) continue;
    await tx.appleDbHiddenModel.update({
      where: { key },
      data: { hidden: false, updatedAt: ctx.now },
    });
  }
  ctx.touchSingleton("appleDbHidden");
}

// ---------------------------------------------------------------------------
// The signed-in person's warehouse
// ---------------------------------------------------------------------------

/**
 * The person's warehouse in the session's store: their pick there, else the
 * store's first active shop, else its first location of any kind.
 */
export async function projectMyWarehouse(
  tx: Tx,
  ctx: ProjectContext,
): Promise<string> {
  const access = await tx.staffStore.findUnique({
    where: { staffId_store: { staffId: ctx.staffId, store: ctx.store } },
    select: { defaultLocationId: true },
  });
  if (access?.defaultLocationId) return access.defaultLocationId;
  const shop =
    (await tx.location.findFirst({
      where: { storeId: ctx.store, active: true, kind: "TOKO" },
      orderBy: { sortOrder: "asc" },
      select: { id: true },
    })) ??
    (await tx.location.findFirst({
      where: { storeId: ctx.store },
      orderBy: { sortOrder: "asc" },
      select: { id: true },
    }));
  return shop?.id ?? "";
}

export async function writeMyWarehouse(
  ctx: WriteContext,
  next: string,
): Promise<void> {
  const { tx } = ctx;
  if (next !== "") {
    // Another store's warehouse is one this store does not have.
    const exists = await tx.location.findFirst({
      where: { id: next, storeId: ctx.store },
      select: { id: true },
    });
    if (exists === null) {
      throw new StoreValidationError(
        `Gudang ${next} tidak ditemukan.`,
        "warehouses",
        next,
      );
    }
  }
  const locationId = next === "" ? null : next;
  try {
    await setDefaultLocation(tx, ctx.staffId, ctx.store, locationId);
  } catch (e) {
    if (e instanceof StoreAccessError) {
      throw new StoreValidationError("Akun ini tidak punya akses ke toko ini.");
    }
    throw e;
  }
  if (ctx.store === MAIN_STORE) {
    // The column the release before this one reads, kept in step for
    // Gading Serpong until the legacy columns are dropped.
    await tx.staff.update({
      where: { id: ctx.staffId },
      data: { defaultLocationId: locationId },
    });
  }
  ctx.touchSingleton("myWarehouseId");
}

// ---------------------------------------------------------------------------
// The chatbot's rows, read-only here
// ---------------------------------------------------------------------------

export async function projectActivePersona(tx: Tx): Promise<string> {
  const row = await tx.persona.findFirst({
    where: { active: true },
    select: { id: true },
  });
  return row?.id ?? "";
}

const readOnly = (name: string) => async () => {
  throw new StoreValidationError(
    `${name} diubah lewat halaman Chatbot, bukan di sini.`,
  );
};

export const personas: Adapter<"personas"> = {
  collection: "personas",
  async project(tx, _ctx, keys) {
    const rows = await tx.persona.findMany({
      where: keys === undefined ? {} : { id: { in: [...keys] } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return rows.map((p) => ({
      id: p.id,
      name: p.name,
      blurb: p.blurb ?? "",
      prompt: p.prompt,
      builtIn: p.builtIn,
    }));
  },
  lock: async () => undefined,
  write: readOnly("Persona"),
};

export const corrections: Adapter<"corrections"> = {
  collection: "corrections",
  async project(tx, _ctx, keys) {
    const rows = await tx.agentCorrection.findMany({
      where: keys === undefined ? {} : { id: { in: [...keys] } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      include: {
        message: { select: { from: true } },
        createdBy: { select: { name: true } },
      },
    });
    return rows.map((c) => ({
      id: c.id,
      threadPhone: c.message?.from ?? "",
      messageId: c.messageId ?? "",
      original: c.original,
      corrected: c.corrected,
      note: c.note ?? undefined,
      at: isoOf(c.createdAt),
      staff: c.createdBy.name,
    }));
  },
  lock: async () => undefined,
  write: readOnly("Koreksi"),
};

export const chats: Adapter<"chats"> = {
  collection: "chats",
  project: async () => [],
  lock: async () => undefined,
  write: readOnly("Percakapan"),
};
