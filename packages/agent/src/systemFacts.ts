/**
 * What the shop's own system knows that the bot may repeat — the "system"
 * half of the chatbot's retrieval (docs/chatbot-rag.md).
 *
 * The line is drawn by what production actually holds during the parallel
 * operation with B2Soft (owner, 2026-09-18): "what is going to be migrated to
 * production is only the master product data, store, warehouse, staff". So:
 *
 *  - **The store** — its name, the shop-floor addresses, how to reach it, and
 *    the opening hours. Settings → Shop identity and the TOKO locations.
 *  - **How a customer can pay** — the active payment methods offered at a sale.
 *  - **The catalogue** — which models and which configurations the shop deals
 *    in (`lookup_catalog`). A specification is a fact about the model and is
 *    true whatever is on the shelf.
 *
 * And NOT, however tempting the tables look: a unit, a price, a count, an
 * order, a customer, a reservation. Production's stock is whatever staff have
 * keyed in beside B2Soft, and a bot quoting it would be quoting the wrong
 * shelf. `Sku.price` is never selected here, and neither is a single `Unit`.
 */

import { CHATBOT_STORE, type PrismaClient } from "@nusantara/db";
import {
  DP_SETTING_KEYS,
  SHOP_ADDRESS,
  SHOP_MAPS_URL,
  dpRuleOf,
} from "@nusantara/domain";
import { STORE_HOURS } from "./hours.js";
import type { DpTerms } from "./policy.js";

/** The chatbot's store: its shops and its catalogue only (2026-12-04). */
const GS = { storeId: CHATBOT_STORE } as const;

export interface StoreFacts {
  readonly name: string | null;
  readonly contact: string | null;
  /** Shop-floor locations only (TOKO) — never a warehouse or the service bench. */
  readonly stores: ReadonlyArray<{ name: string; address: string | null }>;
  /** Customer-facing words for the active payment methods, in shop order. */
  readonly paymentMethods: readonly string[];
  /**
   * The DP rule (owner, 2026-10-27) — `sales.dpAmount` / `sales.dpDays`, or
   * Rp500.000 for 7 days. What the bot says when asked to keep a unit.
   */
  readonly dp: DpTerms;
  /**
   * The shop's own Shopee store (2026-12-02): "Lnk shopee" with no product
   * named was answered with a question, because the bot only ever held
   * per-product links. The owner's link, word for word (`SHOP_SHOPEE_URL`).
   */
  readonly shopLinks?: {
    readonly shopee?: string;
  };
}

/** The shop's Shopee store, as the owner gave it (2026-12-02). */
export const SHOP_SHOPEE_URL =
  "https://shopee.co.id/macbooknusantara?categoryId=100644&entryPoint=ShopByPDP&itemId=22636164158";

/**
 * Methods a customer does not choose: credit terms for trade accounts, the
 * marketplace's own escrow, the import's placeholder. Offering "Tempo" to a
 * stranger on WhatsApp would be offering credit.
 */
/**
 * The shop's own name (owner, 2026-10-27: *"ofc it is macbook nusantara"*).
 * A customer asking "benar ini Macbook Nusantara?" was handed to a person
 * because the bot could not vouch for a name it was never given. Settings'
 * `shop.name` wins when it names the shop; empty — or demo text that does not
 * mention Nusantara — falls back to the shop's real name, the way the faktur's
 * address does (`SHOP_ADDRESS`).
 */
export const SHOP_NAME = "Macbook Nusantara";

export function shopName(setting: string | null | undefined): string {
  const v = setting?.trim() ?? "";
  return /nusantara/i.test(v) ? v : SHOP_NAME;
}

const NOT_CUSTOMER_FACING = new Set(["TEMPO", "MARKETPLACE", "B2SOFT"]);

/** The shop's own words for a method, by code. Unknown codes keep their label. */
const PAYMENT_WORDS: Readonly<Record<string, string>> = {
  TUNAI: "tunai (cash)",
  TRANSFER: "transfer bank",
  QRIS: "QRIS",
  DEBIT: "kartu debit",
  KARTU_KREDIT: "kartu kredit",
  CICILAN: "cicilan",
  COD: "COD (bayar di tempat)",
  BAYAR_TOKO: "bayar langsung di toko",
};

export async function loadStoreFacts(db: PrismaClient): Promise<StoreFacts> {
  const [settings, stores, methods] = await Promise.all([
    db.appSetting.findMany({
      where: {
        key: {
          in: [
            "shop.name",
            "shop.contact",
            DP_SETTING_KEYS.amount,
            DP_SETTING_KEYS.days,
          ],
        },
      },
      select: { key: true, value: true },
    }),
    db.location.findMany({
      where: { ...GS, active: true, kind: "TOKO" },
      select: { name: true, address: true },
      orderBy: { sortOrder: "asc" },
    }),
    db.paymentMethod.findMany({
      where: { active: true, forSale: true },
      select: { code: true, label: true },
      orderBy: { sortOrder: "asc" },
    }),
  ]);
  const setting = (key: string) =>
    settings.find((s) => s.key === key)?.value.trim() || null;
  return {
    name: shopName(setting("shop.name")),
    contact: setting("shop.contact"),
    stores,
    paymentMethods: methods
      .filter((m) => !NOT_CUSTOMER_FACING.has(m.code))
      .map((m) => PAYMENT_WORDS[m.code] ?? m.label),
    dp: dpRuleOf({
      amount: setting(DP_SETTING_KEYS.amount),
      days: setting(DP_SETTING_KEYS.days),
    }),
    shopLinks: { shopee: SHOP_SHOPEE_URL },
  };
}

/**
 * The facts as the prompt carries them — plain sentences, because a small
 * model copies the shape of what it reads, and a bulleted block comes back as
 * a bulleted WhatsApp message.
 *
 * Stable for a whole day and more, so it sits in the cached part of the
 * prompt; whether the shop is open RIGHT NOW is per turn and lives elsewhere.
 */
/**
 * The newest macOS each Mac the shop sells can run — Apple's own support
 * lists (Monterey 12, Ventura 13, Sonoma 14, Sequoia 15, Tahoe 26). MR01
 * re-test, 2026-11-23: asked about a 2016 Pro the bot said "Big Sur"; it is
 * Monterey, and the customer had to correct it. A fact of the product, so a
 * shop fact the bot may cite ("store") rather than its memory.
 */
export const MACOS_SUPPORT =
  "Newest macOS each Mac can run (Apple's support lists): MacBook Air 2015–2017: Monterey (12). " +
  "MacBook Air 2018–2019: Sonoma (14). MacBook Air 2020 Intel: Sequoia (15). " +
  'MacBook Pro 2015–2016: Monterey (12). MacBook Pro 2017: Ventura (13). MacBook Pro 13"/15" 2018–2019: Sequoia (15). ' +
  'MacBook Pro 16" 2019 and MacBook Pro 13" 2020 with four Thunderbolt ports: Tahoe (26); the 2020 13" with two ports: Sequoia (15). ' +
  'MacBook 12" 2016: Monterey (12); 2017: Ventura (13). iMac 2017: Ventura (13). iMac 2019: Sequoia (15). iMac 27" 2020: Tahoe (26). Mac mini 2018: Sequoia (15). ' +
  "Every Mac with Apple silicon (M1 and later) runs Tahoe (26), the current macOS, and keeps getting updates. Tahoe is the last macOS for Intel Macs.";

/**
 * What "inter" and "iBox" mean (MR01 re-test row 101 had them reversed). The
 * shop's own units are inter — the owner's approved answer ("Ini inter ya
 * kakk").
 */
export const INTER_IBOX =
  '"Inter" (international) means a MacBook bought outside Indonesia and brought in; it has no Indonesian official warranty. ' +
  '"iBox" is Apple\'s official reseller in Indonesia; an "ex-iBox" unit was first sold there with the official Indonesian warranty. ' +
  "The shop's units are inter.";

export function renderStoreFacts(facts: StoreFacts): string {
  const lines: string[] = [];
  if (facts.name) lines.push(`The shop is called ${facts.name}.`);
  const withAddress = facts.stores.filter((s) => s.address);
  if (withAddress.length > 0) {
    for (const s of withAddress)
      lines.push(`The shop at ${s.name} is at ${s.address}.`);
  } else {
    // The owner's address, as the faktur and the approval line fall back to.
    lines.push(`The shop is at ${SHOP_ADDRESS}.`);
  }
  lines.push(
    `The shop on Google Maps: ${SHOP_MAPS_URL} — whenever a customer asks where the shop is (the address, the location, a map), send this link with the address.`,
  );
  lines.push(
    `It is open every day from ${String(STORE_HOURS.openHour).padStart(2, "0")}.00 to ${STORE_HOURS.closeHour}.00 WIB (Jakarta time).`,
  );
  if (facts.contact) lines.push(`The shop's contact: ${facts.contact}.`);
  if (facts.paymentMethods.length > 0)
    lines.push(
      `At the shop a customer can pay by ${facts.paymentMethods.join(", ")}.`,
    );
  if (facts.shopLinks?.shopee)
    lines.push(
      `The shop's Shopee store (all its listings): ${facts.shopLinks.shopee}`,
    );
  lines.push(MACOS_SUPPORT);
  lines.push(INTER_IBOX);
  lines.push(
    "Every unit is reset (its data wiped) before it is sold, so it is ready to set up as the customer's own.",
  );
  lines.push(
    `To keep a unit for a customer, the shop asks a DP of Rp ${String(facts.dp.amount).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} and holds the unit ${facts.dp.days} days; the customer sends the transfer proof and a colleague checks it before anything is held. Without a DP nothing is held.`,
  );
  return lines.join("\n");
}

// --- the catalogue -------------------------------------------------------------

/** How many models one lookup may return. Past this the customer should narrow. */
const CATALOG_LIMIT = 5;

/** Words that are in every model name and so pick nothing out. */
const CATALOG_NOISE = new Set([
  "macbook",
  "apple",
  "laptop",
  "yang",
  "kak",
  "ka",
  "ada",
  "ga",
  "gak",
  "ya",
  "berapa",
  "brp",
  "apa",
  "aja",
  "saja",
  "spek",
  "spec",
  "varian",
  "tipe",
  "type",
  "nya",
  "yg",
  "dan",
  "atau",
  "ram",
  "ssd",
  "storage",
]);

function catalogWords(query: string): string[] {
  return query
    .toLowerCase()
    .replace(/[%_\\]/g, " ")
    .split(/[^\p{L}\p{N}.]+/u)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !CATALOG_NOISE.has(w))
    .slice(0, 6);
}

/**
 * Which models and configurations match a customer's words — specifications
 * only.
 *
 * Every word must match the model's name, line, year, size, identifier or
 * category, or one of its variant labels, so "air m2" does not return every
 * Air. No price is selected, no unit is read, and the result says so, because
 * a model that sees a list of machines will otherwise assume they are for sale.
 */
export async function lookupCatalog(
  db: PrismaClient,
  args: Record<string, unknown>,
): Promise<unknown> {
  const words = catalogWords(String(args["query"] ?? ""));
  if (words.length === 0)
    return {
      found: false,
      guidance: "Say which model you mean, e.g. 'air m2' or 'pro 14 m3'.",
    };

  const models = await db.catalogModel.findMany({
    where: {
      ...GS,
      archived: false,
      AND: words.map((w) => ({
        OR: [
          { name: { contains: w, mode: "insensitive" as const } },
          { line: { contains: w, mode: "insensitive" as const } },
          { year: { contains: w, mode: "insensitive" as const } },
          { identifier: { contains: w, mode: "insensitive" as const } },
          { category: { name: { contains: w, mode: "insensitive" as const } } },
          {
            skus: {
              some: {
                archived: false,
                OR: [
                  { name: { contains: w, mode: "insensitive" as const } },
                  {
                    variantLabel: { contains: w, mode: "insensitive" as const },
                  },
                ],
              },
            },
          },
        ],
      })),
    },
    select: {
      name: true,
      year: true,
      sizeInch: true,
      category: { select: { name: true } },
      axes: {
        where: { removedAt: null },
        orderBy: { sortOrder: "asc" },
        select: {
          name: true,
          values: {
            where: { removedAt: null },
            orderBy: { sortOrder: "asc" },
            select: { value: true },
          },
        },
      },
      skus: {
        where: { archived: false },
        orderBy: { name: "asc" },
        // Never `price`, never `landed`, never a unit: see the file's docblock.
        select: { variantLabel: true, name: true },
        take: 12,
      },
    },
    orderBy: [{ year: "desc" }, { name: "asc" }],
    take: CATALOG_LIMIT,
  });

  if (models.length === 0) {
    return {
      found: false,
      guidance:
        "No model in the shop's catalogue matches. Do not describe one from memory; hand over.",
    };
  }

  return {
    found: true,
    models: models.map((m) => ({
      model: m.name,
      category: m.category.name,
      ...(m.year ? { year: m.year } : {}),
      ...(m.sizeInch !== null ? { sizeInch: m.sizeInch.toString() } : {}),
      ...(m.axes.length > 0
        ? {
            options: Object.fromEntries(
              m.axes.map((a) => [a.name, a.values.map((v) => v.value)]),
            ),
          }
        : {}),
      configurations: [
        ...new Set(m.skus.map((s) => s.variantLabel ?? s.name).filter(Boolean)),
      ],
    })),
    guidance:
      "These are the configurations the shop deals in, NOT what is in stock today and NOT a price. " +
      "You may say which configurations a model comes in. Never say one is available, and hand " +
      "over for stock, price or condition.",
  };
}
