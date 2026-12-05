/**
 * AppleDB import with Apple's own variants (owner, 2026-12-05: *"AppleDB
 * didn't give the correct RAM / SSD variants, and iPad mini didn't show up at
 * all"* → *"import all and make sure it is correct"*).
 *
 * AppleDB still says WHICH models exist; the variants now come from
 * `src/data/appleSpecs.json` (Apple's Tech Specs pages, merged by
 * `tools/apple-specs/merge.ts`), found by Apple model identifier. Nothing is
 * guessed: a model with no entry is listed as "missing" and cannot be
 * imported until a person types its variants.
 */
import { describe, expect, it } from "vitest";
import {
  candidatesFrom,
  type AppleDbDevice,
  type ImportCandidate,
} from "../src/lib/appledb.js";
import { applyAppleImport } from "../src/lib/appleImport.js";
import type { CatalogModel, Sku } from "../src/mock/seed.js";
import type { AppleSpecsData } from "../../../tools/apple-specs/mergeSpecs.js";

const row = (
  name: string,
  identifier: string,
  type: string,
  soc: string | undefined,
  released: string,
): AppleDbDevice => ({
  name,
  identifier: [identifier],
  type,
  ...(soc ? { soc } : {}),
  released,
  key: identifier,
});

const FEED: AppleDbDevice[] = [
  row(
    "iPad mini (6th generation) Wi-Fi",
    "iPad14,1",
    "iPad mini",
    "A15",
    "2021-09-24",
  ),
  row(
    "iPad mini (6th generation) Wi-Fi + Cellular",
    "iPad14,2",
    "iPad mini",
    "A15",
    "2021-09-24",
  ),
  row("MacBook Air (M2, 2022)", "Mac14,2", "MacBook Air", "M2", "2022-07-15"),
  row(
    "MacBook Pro (14-inch, M3 Pro, Nov 2023)",
    "Mac15,6",
    "MacBook Pro",
    "M3 Pro",
    "2023-11-07",
  ),
  row(
    "MacBook Pro (14-inch, 16-core M3 Max, Nov 2023)",
    "Mac15,8",
    "MacBook Pro",
    "M3 Max",
    "2023-11-09",
  ),
  row("iPhone 14", "iPhone14,7", "iPhone", "A15", "2022-09-16"),
  row(
    "MacBook Air (13-inch, Early 2015)",
    "MacBookAir7,2",
    "MacBook Air",
    undefined,
    "2015-03-09",
  ),
  row(
    "MacBook Air (13-inch, 2017)",
    "MacBookAir7,2",
    "MacBook Air",
    undefined,
    "2017-06-05",
  ),
  row(
    "MacBook Pro (Imaginary, 2031)",
    "Mac98,1",
    "MacBook Pro",
    "M9",
    "2031-01-01",
  ),
  row("Unreleased MacBook Air", "Mac15,1", "MacBook Air", "M3", ""),
  row("Developer Transition Kit", "ADP3,2", "Mac mini", "A12Z", "2020-06-22"),
  row(
    "iPad Air 11-inch (M2) Wi-Fi",
    "iPad14,8",
    "iPad Air",
    "M2",
    "2024-05-15",
  ),
  row("AirPods Pro", "AirPods9,9", "AirPods", undefined, "2024-01-01"),
  row(
    "MacBook Pro (14-inch, 14-core M3 Max, Nov 2023)",
    "Mac15,10",
    "MacBook Pro",
    "M3 Max",
    "2023-11-09",
  ),
  row(
    "MacBook Air (15-inch, M2, 2023)",
    "Mac14,15",
    "MacBook Air",
    "M2",
    "2023-06-13",
  ),
  row(
    "iMac (Retina 5K, 27-inch, Late 2014)",
    "iMac15,1",
    "iMac",
    undefined,
    "2014-10-16",
  ),
];

const all = candidatesFrom(FEED);
const byName = (name: string): ImportCandidate => {
  const c = all.find((x) => x.name === name);
  if (!c)
    throw new Error(
      `no candidate "${name}" in ${all.map((x) => x.name).join(", ")}`,
    );
  return c;
};
const axis = (c: ImportCandidate, name: string) =>
  c.axes.find((a) => a.name === name)?.values;

describe("candidatesFrom — which models, with Apple's variants", () => {
  it("lists the iPad mini (6th generation) once, with its storage and both connectivity options", () => {
    const minis = all.filter((c) => c.identifiers.includes("iPad14,1"));
    expect(minis).toHaveLength(1);
    const mini = minis[0]!;
    expect(mini.name).toBe("iPad mini (6th generation)");
    expect(mini.category).toBe("iPad");
    expect(mini.identifiers).toEqual(["iPad14,1", "iPad14,2"]);
    expect(mini.axes).toEqual([
      { name: "Storage", values: ["64GB", "256GB"] },
      { name: "Connectivity", values: ["Wi-Fi", "Wi-Fi + Cellular"] },
    ]);
    expect(mini.specSource).toBe("apple");
    expect(mini.importable).toBe(true);
    expect(mini.sourceUrl).toMatch(/^https:\/\/support\.apple\.com\//);
  });

  it("gives the MacBook Air (M2, 2022) Apple's RAM and SSD, not a guess", () => {
    const air = byName("MacBook Air (M2, 2022)");
    expect(axis(air, "RAM")).toEqual(["8GB", "16GB", "24GB"]);
    expect(axis(air, "SSD")).toEqual(["256GB", "512GB", "1TB", "2TB"]);
    expect(air.specSource).toBe("apple");
    // AppleDB says only "M2"; Apple splits RAM by GPU. Both tiers are offered,
    // and the row says to check which one the machine is.
    expect(air.checkChip).toBe(true);
  });

  it("gives an M3 Pro and an M3 Max MacBook Pro each its own chip's RAM", () => {
    const pro = all.find((c) => c.identifier === "Mac15,6")!;
    const max = all.find((c) => c.identifier === "Mac15,8")!;
    expect(axis(pro, "RAM")).toEqual(["18GB", "36GB"]);
    expect(axis(pro, "SSD")).toEqual(["512GB", "1TB", "2TB", "4TB"]);
    // Mac15,8 is the 16-core M3 Max; the 14-core one is Mac15,10.
    expect(axis(max, "RAM")).toEqual(["48GB", "64GB", "128GB"]);
    expect(axis(max, "SSD")).toEqual(["1TB", "2TB", "4TB", "8TB"]);
    expect(pro.checkChip).toBe(false);
    // One Apple page covers both, so each keeps AppleDB's own name.
    expect(pro.name).not.toBe(max.name);
  });

  it("tells apart two Airs Apple gave one identifier, by year", () => {
    const y2015 = all.find(
      (c) => c.identifier === "MacBookAir7,2" && c.releaseYear === 2015,
    )!;
    const y2017 = all.find(
      (c) => c.identifier === "MacBookAir7,2" && c.releaseYear === 2017,
    )!;
    expect(axis(y2015, "RAM")).toEqual(["4GB", "8GB"]);
    expect(axis(y2017, "RAM")).toEqual(["8GB"]);
  });

  it("puts iPhone rows in the iPhone category, with storage as the only axis", () => {
    const phone = byName("iPhone 14");
    expect(phone.category).toBe("iPhone");
    expect(phone.axes).toEqual([
      { name: "Storage", values: ["128GB", "256GB", "512GB"] },
    ]);
  });

  it("files every iPad line under iPad", () => {
    expect(byName("iPad Air 11-inch (M2)").category).toBe("iPad");
  });

  it("offers a 14-core M3 Max only Apple's 36GB and 96GB", () => {
    const max14 = all.find((c) => c.identifier === "Mac15,10")!;
    expect(axis(max14, "RAM")).toEqual(["36GB", "96GB"]);
    expect(max14.checkChip).toBe(false);
  });

  it("does not hand a Late 2014 iMac the Mid 2015 entry that shares its identifier", () => {
    const late2014 = all.find(
      (c) => c.identifier === "iMac15,1" && c.releaseYear === 2014,
    )!;
    expect(late2014.specSource).toBe("missing");
  });

  it("lists a model with no Apple data as missing, and not importable", () => {
    const ghost = byName("MacBook Pro (Imaginary, 2031)");
    expect(ghost.specSource).toBe("missing");
    expect(ghost.importable).toBe(false);
    expect(ghost.axes).toEqual([]);
  });

  it("leaves out unreleased prototypes, the DTK and non-Apple-computer types", () => {
    const names = all.map((c) => c.name);
    expect(names).not.toContain("Unreleased MacBook Air");
    expect(names).not.toContain("Developer Transition Kit");
    expect(names).not.toContain("AirPods Pro");
    expect(names).toContain("iPhone 14");
  });

  it("marks an entry Apple's page was not verified for as unverified", () => {
    const data: AppleSpecsData = {
      generatedFrom: [],
      excludedIdentifiers: [],
      byIdentifier: { "Mac98,1": ["x"] },
      entries: {
        x: {
          id: "x",
          line: "MacBook Pro",
          name: "MacBook Pro (Imaginary)",
          year: 2031,
          identifiers: ["Mac98,1"],
          chips: ["M9"],
          ram: ["16GB"],
          storage: ["1TB"],
          sourceUrl: "https://support.apple.com/x",
          verified: false,
        },
      },
    };
    const [c] = candidatesFrom([FEED[8]!], data);
    expect(c!.specSource).toBe("unverified");
    expect(c!.importable).toBe(true);
  });
});

describe("applyAppleImport — variants from the candidate's axes", () => {
  const shop = (): { models: CatalogModel[]; skus: Sku[] } => ({
    models: [],
    skus: [],
  });
  let n = 0;
  const nextId = (p: string) => `${p}-${++n}`;

  it("creates Storage × Connectivity variants for an iPad", () => {
    const d = shop();
    const mini = all.find((c) => c.identifiers.includes("iPad14,1"))!;
    const counts = applyAppleImport(d, [mini], nextId);
    expect(counts.added).toBe(1);
    const m = d.models[0]!;
    expect(m.name).toBe("iPad mini (6th generation)");
    expect(m.category).toBe("iPad");
    expect(m.axes.map((a) => a.name)).toEqual(["Storage", "Connectivity"]);
    expect(m.identifiers).toEqual(["iPad14,1", "iPad14,2"]);
    expect(d.skus.map((s) => s.variantLabel)).toEqual([
      "64GB / Wi-Fi",
      "64GB / Wi-Fi + Cellular",
      "256GB / Wi-Fi",
      "256GB / Wi-Fi + Cellular",
    ]);
    expect(new Set(d.skus.map((s) => s.code)).size).toBe(4);
  });

  it("codes variants in the shop's convention, not from Apple's title", () => {
    const d = shop();
    applyAppleImport(
      d,
      [
        byName("MacBook Air (M2, 2022)"),
        all.find((c) => c.identifiers.includes("iPad14,1"))!,
      ],
      nextId,
    );
    const code = (label: string) =>
      d.skus.find((s) => s.variantLabel === label)?.code;
    // Apple's title stays the product's name.
    expect(d.models.map((m) => m.name)).toEqual([
      "MacBook Air (M2, 2022)",
      "iPad mini (6th generation)",
    ]);
    expect(code("8GB / 256GB")).toBe("AIR M2 8/256");
    expect(code("64GB / Wi-Fi")).toBe("IPAD MINI 6 64GB WIFI");
    expect(code("256GB / Wi-Fi + Cellular")).toBe(
      "IPAD MINI 6 256GB WIFI+CELL",
    );
  });

  it("keeps the 13-inch and the 15-inch M2 Air as two products", () => {
    const d = shop();
    applyAppleImport(d, [byName("MacBook Air (M2, 2022)")], nextId);
    const counts = applyAppleImport(
      d,
      [byName("MacBook Air (15-inch, M2, 2023)")],
      nextId,
    );
    expect(counts.added).toBe(1);
    expect(d.models).toHaveLength(2);
    expect(d.models[0]!.sizeInch).toBe(13.6);
    expect(d.models[1]!.sizeInch).toBe(15.3);
  });

  it("never imports a missing row", () => {
    const d = shop();
    const counts = applyAppleImport(
      d,
      [byName("MacBook Pro (Imaginary, 2031)")],
      nextId,
    );
    expect(d.models).toEqual([]);
    expect(counts.missing).toBe(1);
  });

  it("links onto the product already here and adds only the variants it lacks", () => {
    const d = shop();
    d.models.push({
      id: "m-air",
      name: "MacBook Air M2",
      category: "MacBook Air",
      releaseYear: 2022,
      source: "MANUAL",
      axes: [
        { name: "RAM", values: ["8GB"] },
        { name: "SSD", values: ["256GB"] },
      ],
    });
    d.skus.push({
      id: "s1",
      modelId: "m-air",
      code: "AIR M2 8/256",
      name: "MacBook Air M2",
      variantLabel: "8GB / 256GB",
      price: 0,
    });
    const counts = applyAppleImport(
      d,
      [byName("MacBook Air (M2, 2022)")],
      nextId,
    );
    expect(counts.linked).toBe(1);
    expect(d.models).toHaveLength(1);
    expect(d.models[0]!.identifiers).toEqual(["Mac14,2"]);
    // 3 RAM × 4 SSD, one of which was already here.
    expect(d.skus).toHaveLength(12);
    expect(counts.skus).toBe(11);
  });

  it("does not add Storage variants to a product with RAM × SSD axes", () => {
    const d = shop();
    d.models.push({
      id: "m-mini",
      name: "iPad mini 6 2021",
      category: "iPad",
      releaseYear: 2021,
      source: "MANUAL",
      family: "iPad mini",
      extra: "6TH GENERATION",
      axes: [
        { name: "RAM", values: ["4GB"] },
        { name: "SSD", values: ["64GB"] },
      ],
    });
    const mini = all.find((c) => c.identifiers.includes("iPad14,1"))!;
    const counts = applyAppleImport(d, [mini], nextId);
    expect(counts.linked).toBe(1);
    expect(d.skus).toEqual([]);
  });
});
