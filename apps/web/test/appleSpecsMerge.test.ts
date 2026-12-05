/**
 * The merge step behind `src/data/appleSpecs.json` (owner ask 2026-12-05:
 * *"import from AppleDB … but also check it against Apple to see the correct
 * variant"*). Each product group is a JSON file read off Apple's Tech Specs
 * pages; `tools/apple-specs/merge.ts` folds them into the one file the import
 * screen reads, keyed by Apple model identifier. Two pages that disagree about
 * one identifier are reported and left out — never silently picked.
 */
import { describe, expect, it } from "vitest";
import { mergeSpecs } from "../../../tools/apple-specs/mergeSpecs.js";

const entry = (over: Record<string, unknown> = {}) => ({
  line: "MacBook Pro",
  name: "MacBook Pro (14-inch, Test)",
  year: 2030,
  size_in: 14,
  identifiers: ["Mac99,1"],
  chips: ["M9"],
  ram: ["16GB", "32GB"],
  storage: ["512GB", "1TB"],
  colors: [],
  source_url: "https://support.apple.com/en-us/000001",
  verified: true,
  note: "",
  ...over,
});

describe("mergeSpecs", () => {
  it("refuses a conflicting duplicate identifier and reports it", () => {
    const { data, report } = mergeSpecs(
      [
        {
          file: "a.json",
          data: [entry({ identifiers: ["Mac99,1", "Mac99,2"] })],
        },
        {
          file: "b.json",
          data: [entry({ name: "Other page", ram: ["8GB"] })],
        },
      ],
      [],
    );
    expect(report.conflicts).toEqual([
      expect.objectContaining({
        identifier: "Mac99,1",
        names: ["MacBook Pro (14-inch, Test)", "Other page"],
      }),
    ]);
    // Neither page wins: the identifier is out, so the row reads "missing".
    expect(data.byIdentifier["Mac99,1"]).toBeUndefined();
    // The page's other identifier is not in dispute.
    expect(data.byIdentifier["Mac99,2"]).toHaveLength(1);
  });

  it("keeps an identical duplicate once and reports it", () => {
    const { data, report } = mergeSpecs(
      [
        { file: "a.json", data: [entry()] },
        { file: "b.json", data: [entry({ name: "MacBook Pro (Rack, Test)" })] },
      ],
      [],
    );
    expect(report.conflicts).toEqual([]);
    expect(report.duplicates.map((d) => d.identifier)).toEqual(["Mac99,1"]);
    expect(data.byIdentifier["Mac99,1"]).toHaveLength(2);
  });

  it("tells apart two models Apple gave one identifier, by year", () => {
    const { data, report } = mergeSpecs(
      [
        {
          file: "a.json",
          data: [
            entry({ name: "Air 2015", year: 2015, ram: ["4GB", "8GB"] }),
            entry({ name: "Air 2017", year: 2017, ram: ["8GB"] }),
          ],
        },
      ],
      [],
    );
    expect(report.conflicts).toEqual([]);
    expect(data.byIdentifier["Mac99,1"]).toHaveLength(2);
  });

  it("reports a malformed entry instead of writing it", () => {
    const { data, report } = mergeSpecs(
      [
        {
          file: "a.json",
          data: [
            entry({ storage: ["lots"] }),
            entry({ identifiers: "Mac99,1" }),
          ],
        },
      ],
      [],
    );
    expect(report.problems).toHaveLength(2);
    expect(Object.keys(data.entries)).toEqual([]);
  });

  it("normalises '256GB SSD' to '256GB' and keeps the per-chip tiers", () => {
    const { data } = mergeSpecs(
      [
        {
          file: "a.json",
          data: [
            entry({
              ram: null,
              ram_by_chip: { "M9 Pro": ["24GB"], "M9 Max": ["48GB"] },
              storage: ["256GB SSD", "1TB Fusion Drive"],
            }),
          ],
        },
      ],
      [],
    );
    const spec = Object.values(data.entries)[0]!;
    expect(spec.storage).toEqual(["256GB", "1TB Fusion Drive"]);
    expect(spec.ramByChip).toEqual({ "M9 Pro": ["24GB"], "M9 Max": ["48GB"] });
  });

  it("applies an override by name, and says when one matched nothing", () => {
    const { data, report } = mergeSpecs(
      [{ file: "a.json", data: [entry()] }],
      [
        {
          name: "MacBook Pro (14-inch, Test)",
          reason: "test",
          storage: ["1TB"],
          check: true,
        },
        { name: "Nothing by this name", reason: "test", exclude: true },
      ],
    );
    const spec = Object.values(data.entries)[0]!;
    expect(spec.storage).toEqual(["1TB"]);
    expect(spec.check).toBe(true);
    expect(report.unusedOverrides).toEqual(["Nothing by this name"]);
  });

  it("excludes an entry by name before checking it, and hides its rows", () => {
    const { data, report } = mergeSpecs(
      [
        {
          file: "a.json",
          data: [
            entry({ name: "DTK", identifiers: ["ADP3,2"], source_url: "" }),
          ],
        },
      ],
      [{ name: "DTK", reason: "not sold", exclude: true }],
    );
    expect(report.problems).toEqual([]);
    expect(data.excludedIdentifiers).toEqual(["ADP3,2"]);
    expect(data.byIdentifier["ADP3,2"]).toBeUndefined();
  });

  it("splits one chip's RAM into two tiers by override", () => {
    const { data } = mergeSpecs(
      [
        {
          file: "a.json",
          data: [
            entry({
              ram: null,
              ram_by_chip: { "M9 Pro": ["18GB"], "M9 Max": ["36GB", "48GB"] },
            }),
          ],
        },
      ],
      [
        {
          name: "MacBook Pro (14-inch, Test)",
          reason: "test",
          removeChips: ["M9 Max"],
          ramByChip: { "14-core M9 Max": ["36GB"], "16-core M9 Max": ["48GB"] },
        },
      ],
    );
    expect(Object.values(data.entries)[0]!.ramByChip).toEqual({
      "M9 Pro": ["18GB"],
      "14-core M9 Max": ["36GB"],
      "16-core M9 Max": ["48GB"],
    });
  });
});
