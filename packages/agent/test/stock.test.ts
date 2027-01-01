/**
 * What the bot may say is in stock.
 *
 * Every claim a reply makes about availability or price has to have come back
 * from one of these calls in the same turn. That is the grounding rule, and it
 * is only worth anything if the query underneath it is honest: a filter that
 * quietly widens to "everything" turns "we have three" into "we have four
 * hundred", and a `BigInt` that escapes as a number does not merely look wrong,
 * it throws inside `JSON.stringify` and takes the whole turn down with it.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient, truncateAll } from "@nusantara/db";
import {
  LIVE_CAPABILITIES,
  dispatchTool,
  loadStoreFacts,
  type ToolContext,
} from "../src/index.js";

const URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";

const NOW = new Date("2026-08-20T03:00:00.000Z");
let db: PrismaClient;

beforeAll(async () => {
  db = new PrismaClient({ datasources: { db: { url: URL } } });
  await db.$connect();
});

afterAll(async () => {
  await db.$disconnect();
});

beforeEach(async () => {
  // The whole schema, not a hand-written chain of deleteMany in
  // child-before-parent order: that order is a property of the schema rather
  // than of this file, and it fell over as soon as the seed grew a table it
  // had not listed — a purchase order line holding the Sku being deleted.
  await truncateAll(db);

  await db.location.create({
    data: {
      id: "loc_s",
      code: "S1",
      name: "Toko",
      kind: "TOKO",
      active: true,
      sortOrder: 1,
    },
  });
  await db.category.create({
    data: {
      id: "cat_s",
      name: "MacBook",
      sortOrder: 1,
      marginMode: "PCT",
      marginMin: 5n,
      marginMax: 30n,
      createdAt: NOW,
    },
  });
  await db.catalogModel.create({
    data: {
      id: "mdl_s",
      categoryId: "cat_s",
      name: "MacBook Air M2",
      archived: false,
      createdAt: NOW,
    },
  });
  await db.sku.create({
    data: {
      id: "sku_s",
      modelId: "mdl_s",
      code: "SKU-S1",
      name: "MacBook Air M2 256GB",
      variantLabel: "8/256",
      grade: "A",
      price: 15_500_000n,
      landed: 12_000_000n,
      archived: false,
      createdAt: NOW,
    },
  });
});

/** A unit in a given state. Status is set directly: this suite is about reads. */
async function unit(opts: {
  id: string;
  serial: string;
  status: "QC" | "TERSEDIA" | "DIRESERVASI" | "TERJUAL";
  archivedAt?: Date | null;
  skuId?: string;
  price?: bigint;
}) {
  return db.unit.create({
    data: {
      id: opts.id,
      serial: opts.serial,
      skuId: opts.skuId ?? "sku_s",
      status: opts.status,
      locationId: "loc_s",
      buy: 12_000_000n,
      landed: 12_000_000n,
      grade: "A",
      // Its own sell price, as QC gives it (owner, 2026-11-05: the bot reads
      // this and never the variant's).
      price: opts.price ?? 15_500_000n,
      intakeAt: NOW,
      version: 1,
      archivedAt: opts.archivedAt ?? null,
    },
  });
}

const ctx: ToolContext = {
  from: "628111000321",
  now: NOW,
  capabilities: LIVE_CAPABILITIES,
};
const search = (
  args: Record<string, unknown> = {},
  over: Partial<ToolContext> = {},
) =>
  dispatchTool(db, "search_stock", args, { ...ctx, ...over }) as Promise<
    Record<string, unknown>
  >;

describe("what counts as sellable", () => {
  it("lists only what can be bought today", async () => {
    await unit({ id: "s1", serial: "AVAIL", status: "TERSEDIA" });
    await unit({ id: "s2", serial: "HELD", status: "DIRESERVASI" });
    await unit({ id: "s3", serial: "SOLD", status: "TERJUAL" });
    await unit({ id: "s4", serial: "QCING", status: "QC" });

    const out = await search();
    expect(out).toMatchObject({ matched: 1 });
    expect(JSON.stringify(out)).toContain("AVAIL");
    expect(JSON.stringify(out)).not.toContain("HELD");
  });

  it("quotes no price for a unit with no sell price of its own, never the variant's (2026-11-05)", async () => {
    await unit({ id: "s5", serial: "PRICED", status: "TERSEDIA" });
    await db.unit.update({ where: { id: "s5" }, data: { price: null } });

    const out = (await search()) as {
      units: Array<{ price?: string | null }>;
    };

    expect(out.units).toHaveLength(1);
    // The variant's Rp 15.500.000 must not reach the model.
    expect(JSON.stringify(out)).not.toMatch(/15\.500\.000/);
    expect(out.units[0]!.price ?? null).toBeNull();
  });

  it("quotes each unit's own price over its variant's (2026-09-08)", async () => {
    // Two units, same spec, different condition: the POS prices them apart,
    // and the bot must quote what the till will charge (audit 2026-09-29).
    await unit({ id: "s7", serial: "MINT", status: "TERSEDIA" });
    await db.unit.create({
      data: {
        id: "s8",
        serial: "SCUFFED",
        skuId: "sku_s",
        status: "TERSEDIA",
        locationId: "loc_s",
        buy: 11_000_000n,
        landed: 11_000_000n,
        grade: "C",
        price: 13_000_000n,
        intakeAt: NOW,
        version: 1,
      },
    });

    const out = (await search()) as {
      units: Array<{ serial: string; price: string }>;
    };
    const bySerial = new Map(out.units.map((u) => [u.serial, u.price]));
    expect(bySerial.get("MINT")).toMatch(/15\.500\.000/);
    expect(bySerial.get("SCUFFED")).toMatch(/13\.000\.000/);
  });

  it("says a unit priced 0 has no price, so the bot hands it over", async () => {
    await db.unit.create({
      data: {
        id: "s9",
        serial: "ZERO",
        skuId: "sku_s",
        status: "TERSEDIA",
        locationId: "loc_s",
        buy: 11_000_000n,
        landed: 11_000_000n,
        grade: "B",
        price: 0n,
        intakeAt: NOW,
        version: 1,
      },
    });
    const out = (await search()) as {
      units: Array<{ price: string | null; priceNote?: string }>;
    };
    expect(out.units[0]!.price).toBeNull();
    expect(out.units[0]!.priceNote).toMatch(/handoff_to_staff/);
  });

  it("shows no price at all with the price switch off", async () => {
    await unit({ id: "s10", serial: "HIDDEN", status: "TERSEDIA" });
    const out = await search(
      { maxPrice: 1 },
      { capabilities: { ...LIVE_CAPABILITIES, price: false } },
    );
    // The budget is ignored too: filtering by it would reveal the price.
    expect(out).toMatchObject({ matched: 1 });
    expect(JSON.stringify(out)).not.toMatch(/Rp|price/);
  });

  it("never lists an archived unit", async () => {
    await unit({
      id: "s6",
      serial: "GONE",
      status: "TERSEDIA",
      archivedAt: NOW,
    });
    expect(await search()).toMatchObject({ matched: 0 });
  });

  it("never lists a unit whose sku staff retired", async () => {
    await unit({ id: "s7", serial: "OLDSKU", status: "TERSEDIA" });
    await db.sku.update({ where: { id: "sku_s" }, data: { archived: true } });
    expect(await search()).toMatchObject({ matched: 0 });
  });
});

describe("matching what a customer typed", () => {
  beforeEach(async () => {
    await unit({ id: "m1", serial: "M1", status: "TERSEDIA" });
  });

  it("matches the words in any order, because nobody types them the same way twice", async () => {
    for (const q of ["macbook air m2", "m2 air", "air 256gb", "MACBOOK"]) {
      expect(await search({ query: q }), q).toMatchObject({ matched: 1 });
    }
  });

  it("requires every word to match, so an unrelated word narrows to nothing", async () => {
    expect(await search({ query: "macbook iphone" })).toMatchObject({
      matched: 0,
    });
  });

  it("narrows to nothing for a wildcard rather than listing the whole shop", async () => {
    // Prisma's `contains` does not escape LIKE wildcards. Before this, "%"
    // matched every row and the bot would report the entire inventory.
    for (const q of ["%", "_", "%%"]) {
      expect(await search({ query: q }), q).toMatchObject({ matched: 0 });
    }
  });

  it("still lists everything when no query is given at all", async () => {
    // "apa aja yang ready" is a real question, and different from a query that
    // narrowed to nothing.
    expect(await search({})).toMatchObject({ matched: 1 });
  });

  it("leaves the database untouched when a query looks like an injection", async () => {
    // Aimed at Sku now, which is where the money moved to.
    const read = () => db.sku.findMany({ select: { code: true, price: true } });
    const before = await read();
    await search({ query: `'; UPDATE "Sku" SET price=1; --` });
    expect(await read()).toEqual(before);
  });
});

/**
 * "M1 2020" (owner, 2026-12-22): an Apple-silicon product is NAMED by its chip
 * (`MacBook Air 13" M1`) and its year lives in `CatalogModel.year`, so the
 * year matched nothing and the bot told customers the M1 2020 was not in
 * stock with eighty on the shelf. And a question naming no line gets one
 * pick per product, so the Air and the Pro are both offered.
 */
describe("a year, and a question naming no line (2026-12-22)", () => {
  beforeEach(async () => {
    for (const [id, name, year] of [
      ["mdl_air_m1", 'MacBook Air 13" M1', "2020"],
      ["mdl_pro_m1", 'MacBook Pro 13" M1', "2020"],
      ["mdl_pro_m1p", 'MacBook Pro 14" M1 Pro', "2021"],
    ] as const) {
      await db.catalogModel.create({
        data: {
          id,
          categoryId: "cat_s",
          name,
          year,
          archived: false,
          createdAt: NOW,
        },
      });
      await db.sku.create({
        data: {
          id: `sku_${id}`,
          modelId: id,
          code: `SKU-${id}`,
          name,
          variantLabel: "8GB · 256GB",
          grade: "A",
          price: 0n,
          landed: 0n,
          archived: false,
          createdAt: NOW,
        },
      });
    }
    await unit({
      id: "a1",
      serial: "AIRM1A",
      status: "TERSEDIA",
      skuId: "sku_mdl_air_m1",
      price: 7_500_000n,
    });
    await unit({
      id: "a2",
      serial: "AIRM1B",
      status: "TERSEDIA",
      skuId: "sku_mdl_air_m1",
      price: 7_900_000n,
    });
    await unit({
      id: "p1",
      serial: "PROM1A",
      status: "TERSEDIA",
      skuId: "sku_mdl_pro_m1",
      price: 9_500_000n,
    });
    await unit({
      id: "q1",
      serial: "PROM1PRO",
      status: "TERSEDIA",
      skuId: "sku_mdl_pro_m1p",
      price: 18_000_000n,
    });
  });

  const serials = (v: unknown) =>
    (Array.isArray(v) ? v : []).map((u) => (u as { serial: string }).serial);

  it("reads several years as either, and 'touch bar' as the Touch Bar models (2026-12-28)", async () => {
    // #96: "ada yang touchbar 2020 or 2021?" was told none.
    for (const q of ["touchbar 2020 or 2021", "touch bar 2020 2021"]) {
      const got = serials((await search({ query: q }))["units"]);
      expect(got, q).toContain("PROM1A");
      expect(got, q).not.toContain("AIRM1A");
      expect(got, q).not.toContain("PROM1PRO");
    }
    const both = serials((await search({ query: "pro 2020 2021" }))["units"]);
    expect(both).toEqual(expect.arrayContaining(["PROM1A", "PROM1PRO"]));
  });

  it("matches a year against the product's year, not only its name", async () => {
    for (const q of [
      "m1 2020",
      "macbook m1 2020",
      "air m1 2020",
      "MacBook Air 13 2020 M1",
    ]) {
      const out = await search({ query: q });
      expect(serials(out["units"]), q).toContain("AIRM1A");
      expect(serials(out["units"]), q).not.toContain("PROM1PRO");
    }
    expect(serials((await search({ query: "m1 2021" }))["units"])).toEqual([
      "PROM1PRO",
    ]);
  });

  it("offers the first pick of each other product when the question names no line", async () => {
    const out = await search({ query: "macbook m1 2020" });
    expect(serials(out["units"])[0]).toBe("AIRM1A");
    expect(serials(out["otherModels"])).toEqual(["PROM1A"]);
    expect(out["otherModelsNote"]).toEqual(expect.any(String));
  });

  it("offers no other product when the question names the line", async () => {
    for (const q of ["air m1 2020", "macbook pro m1 2020", "macbook m1 pro"]) {
      expect((await search({ query: q }))["otherModels"], q).toBeUndefined();
    }
  });

  it("offers no other product for a bare 'macbook', which the per-model list covers", async () => {
    expect((await search({ query: "macbook" }))["otherModels"]).toBeUndefined();
  });
});

describe("what crosses to the model", () => {
  beforeEach(async () => {
    await unit({ id: "p1", serial: "P1", status: "TERSEDIA" });
  });

  it("writes money as a string, never as a number", async () => {
    const out = await search();
    const json = JSON.stringify(out);
    expect(json).toContain("Rp");
    expect(json).not.toMatch(/\b15500000\b/);
  });

  it("never leaks what the shop paid", async () => {
    // `buy` and `landed` are the shop's own margin and are not selected
    // anywhere in this package.
    const json = JSON.stringify(await search());
    expect(json).not.toContain("12000000");
    expect(json).not.toMatch(/\bbuy\b|\blanded\b/);
  });

  it("honours a budget ceiling in whole rupiah", async () => {
    expect(await search({ maxPrice: 15_000_000 })).toMatchObject({
      matched: 0,
    });
    expect(await search({ maxPrice: 16_000_000 })).toMatchObject({
      matched: 1,
    });
  });

  it("ignores a nonsense budget rather than returning nothing", async () => {
    for (const bad of [0, -5, Number.NaN, "banyak"]) {
      expect(await search({ maxPrice: bad }), String(bad)).toMatchObject({
        matched: 1,
      });
    }
  });

  it("caps a broad result and says how many more matched, so the bot narrows down", async () => {
    for (let i = 0; i < 15; i += 1) {
      await unit({ id: `c${i}`, serial: `C${i}`, status: "TERSEDIA" });
    }
    const out = await search();
    expect(out["showing"]).toBe(12);
    expect(Number(out["matched"])).toBeGreaterThan(12);
    // The note used to end "Ask the customer what they need so you can narrow
    // it down", and a tool result reads as an instruction: a customer who had
    // already given a budget and a use was asked to narrow it themselves,
    // because the tool had just said to ask. The narrowing wanted is of the
    // SEARCH, and it is the model holding the query.
    expect(String(out["note"])).toMatch(/narrow the search/i);
    expect(String(out["note"])).not.toMatch(/ask the customer/i);
  });

  it("says nothing about narrowing when everything that matched fits", async () => {
    expect((await search())["note"]).toBeUndefined();
  });
});

describe("the day's price list (2026-11-10)", () => {
  const list = (
    args: Record<string, unknown>,
    over: Partial<ToolContext> = {},
  ) =>
    dispatchTool(db, "price_list", args, { ...ctx, ...over }) as Promise<{
      lines: { product: string; variant: string; min: string; max: string }[];
      categories: string[];
      priceOff?: boolean;
    }>;

  it("lists the variant once with the lowest and highest of its units' own prices", async () => {
    await unit({ id: "p1", serial: "PL1", status: "TERSEDIA" });
    await unit({ id: "p2", serial: "PL2", status: "TERSEDIA" });
    await unit({ id: "p3", serial: "PL3", status: "TERSEDIA" });
    await unit({ id: "p4", serial: "PL4", status: "TERJUAL" });
    await db.unit.update({ where: { id: "p2" }, data: { price: 14_000_000n } });
    await db.unit.update({ where: { id: "p3" }, data: { price: null } });
    await db.unit.update({ where: { id: "p4" }, data: { price: 1n } });

    const out = await list({ query: "macbook air" });
    // A line per variant AND grade, with its category and count (2026-11-18).
    expect(out.lines).toEqual([
      {
        category: "MacBook",
        product: "MacBook Air M2 256GB",
        variant: "8/256",
        grade: expect.any(String),
        min: "14000000",
        max: "15500000",
        count: 2,
      },
    ]);
    expect((await list({ query: "ipad" })).lines).toEqual([]);
    expect(
      (await list({ query: "air", maxPrice: "14500000" })).lines[0],
    ).toMatchObject({
      min: "14000000",
      max: "14000000",
    });
  });

  it("lists the whole shop, with its categories, when nothing was asked for (2026-11-18)", async () => {
    await unit({ id: "p5", serial: "PL5", status: "TERSEDIA" });
    const out = await list({});
    expect(out.lines).toHaveLength(1);
    expect(out.lines[0]).toMatchObject({ category: "MacBook", count: 1 });
    expect(out.categories).toEqual(["MacBook"]);
  });

  it("quotes nothing with the price switch off", async () => {
    await unit({ id: "p6", serial: "PL6", status: "TERSEDIA" });
    const out = await list(
      { query: "air" },
      { capabilities: { ...LIVE_CAPABILITIES, price: false } },
    );
    expect(out).toMatchObject({ priceOff: true, lines: [] });
  });
});

/**
 * One database, two stores (2026-12-04): the chatbot is Gading Serpong's
 * alone. Pagedangan's shelf is in the same tables, and a customer on
 * WhatsApp must never be offered — or told about — a machine that is in the
 * other shop.
 */
describe("Gading Serpong only (2026-12-04)", () => {
  /** Pagedangan's own copy of the same model, one unit of it on sale. */
  async function pagedangan() {
    await db.location.create({
      data: {
        id: "loc_pgd",
        storeId: "store2",
        code: "PGD1",
        name: "Toko Pagedangan",
        address: "Jl. Pagedangan 1",
        kind: "TOKO",
        active: true,
        sortOrder: 0,
      },
    });
    await db.catalogModel.create({
      data: {
        id: "mdl_pgd",
        storeId: "store2",
        categoryId: "cat_s",
        name: "MacBook Air M2",
        year: "2022",
        archived: false,
        createdAt: NOW,
      },
    });
    await db.sku.create({
      data: {
        id: "sku_pgd",
        storeId: "store2",
        modelId: "mdl_pgd",
        code: "SKU-PGD1",
        name: "MacBook Air M2 256GB",
        variantLabel: "8/256",
        grade: "A",
        price: 15_000_000n,
        landed: 12_000_000n,
        archived: false,
        createdAt: NOW,
      },
    });
    await db.unit.create({
      data: {
        id: "u_pgd",
        storeId: "store2",
        serial: "PGDSERIAL1",
        skuId: "sku_pgd",
        status: "TERSEDIA",
        locationId: "loc_pgd",
        buy: 12_000_000n,
        landed: 12_000_000n,
        grade: "A",
        price: 15_000_000n,
        intakeAt: NOW,
        version: 1,
      },
    });
  }

  it("never offers a Pagedangan unit", async () => {
    await pagedangan();
    // Gading Serpong's own unit of the model is sold: nothing here is on sale.
    await unit({ id: "gs_sold", serial: "GSSOLD", status: "TERJUAL" });

    const out = await search({ query: "air m2" });
    expect(out).toMatchObject({ matched: 0 });
    expect(JSON.stringify(out)).not.toContain("PGDSERIAL1");

    const browse = (await dispatchTool(db, "browse_catalog", {}, ctx)) as {
      categories: unknown[];
    };
    expect(browse.categories).toEqual([]);
    const list = (await dispatchTool(db, "price_list", {}, ctx)) as {
      lines: unknown[];
    };
    expect(list.lines).toEqual([]);

    const serial = (await dispatchTool(
      db,
      "check_serial",
      { serial: "PGDSERIAL1" },
      ctx,
    )) as Record<string, unknown>;
    expect(serial).toMatchObject({ found: false });
    const photos = (await dispatchTool(
      db,
      "unit_photos",
      { serial: "PGDSERIAL1" },
      ctx,
    )) as Record<string, unknown>;
    expect(photos).toMatchObject({ found: false });

    // The catalogue too: Pagedangan's 2022 model is not Gading Serpong's.
    const catalog = await dispatchTool(
      db,
      "lookup_catalog",
      { query: "air m2 2022" },
      ctx,
    );
    expect(JSON.stringify(catalog)).not.toContain("2022");
  });

  it("leaves Pagedangan out of the shop facts", async () => {
    await pagedangan();
    const facts = await loadStoreFacts(db);
    expect(facts.stores.map((s) => s.name)).toEqual(["Toko"]);
    const info = (await dispatchTool(
      db,
      "store_info",
      { topic: "address" },
      ctx,
    )) as { shops: { name: string }[] };
    expect(info.shops.map((s) => s.name)).toEqual(["Toko"]);
  });
});
