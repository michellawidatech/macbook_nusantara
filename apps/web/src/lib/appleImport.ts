/**
 * Importing picked AppleDB candidates into the catalogue (moved out of
 * ProductsPage 2026-12-05 so a test can read it).
 *
 * Variants come from the candidate's own axes — RAM × SSD for a Mac, Storage
 * [× Connectivity] for an iPad or iPhone — at price 0: AppleDB has no prices,
 * and a made-up one would be indistinguishable from a real one once it is in
 * the table. A "missing" candidate has no axes and is never imported.
 *
 * One product, one row (2026-10-21): an entry whose machine is already in the
 * catalogue — typed in by hand, from B2Soft, or under another identifier — is
 * LINKED to that product, and only the variants it lacks are added, and only
 * when the product's axes are the candidate's axes.
 */
import type { CatalogModel, Sku } from "../mock/seed.js";
import type { ImportCandidate } from "./appledb.js";
import { matchAppleDb } from "./catalogMerge.js";
import { fullModelName, modelIdentity } from "./modelName.js";
import { freeSkuCode, isLiveSku, sameVariant, skuCodeFor } from "./skuCode.js";

/** One axis's identity, whatever a person called it. */
const axisKey = (name: string): string => {
  const n = name.toUpperCase();
  if (/RAM|MEMORY/.test(n)) return "RAM";
  if (/SSD|STORAGE/.test(n)) return "STORAGE";
  if (/CONNECT|CELLULAR|NETWORK/.test(n)) return "CONNECTIVITY";
  return n;
};

/** Every combination, as axis key → value. */
function combos(
  axes: readonly { name: string; values: readonly string[] }[],
): Record<string, string>[] {
  return axes.reduce<Record<string, string>[]>(
    (acc, a) =>
      acc.flatMap((p) => a.values.map((v) => ({ ...p, [axisKey(a.name)]: v }))),
    [{}],
  );
}

/**
 * A new product's SKU code in the shop's convention, never from Apple's title:
 * `MacBook Air (M2, 2022)` printed `AIR ( M2 8/256` (review 2026-12-05).
 * A Mac goes through `skuCodeFor` with its name in full (`AIR M2 8/256`); an
 * iPad or iPhone is its title without brackets or "generation", then the
 * variant (`IPAD MINI 6 64GB WIFI`, `IPHONE 13 PRO 256GB`).
 */
export function skuCodeOf(
  c: Pick<ImportCandidate, "kind" | "name" | "releaseYear">,
  m: Pick<CatalogModel, "axes">,
  label: string,
): string {
  const axes = m.axes.map((a) => a.name);
  if (c.kind === "mac") {
    const identity = modelIdentity(c.name, c.releaseYear);
    return skuCodeFor(
      identity ? fullModelName(identity) : c.name,
      c.releaseYear,
      label,
      axes,
    );
  }
  const base = c.name
    .replace(/\((\d+)(?:st|nd|rd|th) generation\)/i, "$1")
    .replace(/(\d+(?:\.\d+)?)-inch/gi, '$1"')
    .replace(/[(),]/g, " ");
  const parts = label
    .split(/\s*\/\s*/)
    .map((v) =>
      v === "Wi-Fi + Cellular" ? "WIFI+CELL" : v === "Wi-Fi" ? "WIFI" : v,
    );
  return [base, ...parts].join(" ").replace(/\s+/g, " ").trim().toUpperCase();
}

export interface ImportCounts {
  added: number;
  linked: number;
  skus: number;
  /** Already linked, or a possible match a person must pick by hand. */
  skipped: number;
  /** No Apple specs: listed, never imported. */
  missing: number;
}

export function applyAppleImport(
  d: { models: CatalogModel[]; skus: Sku[] },
  picked: readonly ImportCandidate[],
  nextId: (prefix: string) => string,
): ImportCounts {
  const counts: ImportCounts = {
    added: 0,
    linked: 0,
    skus: 0,
    skipped: 0,
    missing: 0,
  };
  const taken = new Set(d.skus.map((x) => x.code));
  /** `c` for a product this import created: its code is not its title. */
  const addSku = (m: CatalogModel, label: string, c?: ImportCandidate) => {
    const code = freeSkuCode(
      taken,
      c
        ? skuCodeOf(c, m, label)
        : skuCodeFor(
            m.name,
            m.releaseYear,
            label,
            m.axes.map((a) => a.name),
          ),
    );
    taken.add(code);
    d.skus.push({
      id: nextId("sku"),
      modelId: m.id,
      code,
      name: m.name,
      variantLabel: label,
      price: 0,
    });
    counts.skus += 1;
  };

  for (const c of picked) {
    if (!c.importable || c.axes.length === 0) {
      counts.missing += 1;
      continue;
    }
    const match = matchAppleDb(d, c);
    // A possible match is a person's call: it is listed, not imported.
    if (match.status === "LINKED" || match.status === "POSSIBLE") {
      counts.skipped += 1;
      continue;
    }
    const wanted = combos(c.axes);

    if (match.status === "MATCH") {
      const m = d.models.find((x) => x.id === match.model.id)!;
      m.identifiers = [
        ...new Set([...(m.identifiers ?? []), ...c.identifiers]),
      ];
      counts.linked += 1;
      // Only onto a product with the same axes: one with a processor option
      // cannot take a variant that names none.
      const keys = (axes: readonly { name: string }[]) =>
        axes
          .map((a) => axisKey(a.name))
          .sort()
          .join("|");
      if (keys(m.axes) !== keys(c.axes)) continue;
      for (const combo of wanted) {
        const label = m.axes.map((a) => combo[axisKey(a.name)]!).join(" / ");
        if (
          d.skus.some(
            (s) =>
              isLiveSku(s) &&
              s.modelId === m.id &&
              sameVariant(s.variantLabel, label),
          )
        )
          continue;
        for (const a of m.axes) {
          const v = combo[axisKey(a.name)]!;
          if (!a.values.includes(v)) a.values.push(v);
        }
        addSku(m, label);
      }
      continue;
    }

    // Apple's page title is the name; the facts still come from it.
    const identity = modelIdentity(c.name, c.releaseYear);
    const m: CatalogModel = {
      id: nextId("m"),
      name: c.name,
      category: c.category,
      releaseYear: c.releaseYear,
      identifier: c.identifier,
      ...(c.identifiers.length > 1 ? { identifiers: [...c.identifiers] } : {}),
      source: "APPLEDB",
      axes: c.axes.map((a) => ({ name: a.name, values: [...a.values] })),
      ...(identity
        ? {
            family: identity.family,
            ...(/^M\d/.test(identity.era) ? { chip: identity.era } : {}),
            ...(identity.extra ? { extra: identity.extra } : {}),
          }
        : {}),
      // Apple's size (13.6), else the title's: "MacBook Air (M2, 2022)" has
      // none, and without it the 15-inch M2 Air linked onto this product.
      ...((c.sizeInch ?? identity?.sizeInch)
        ? { sizeInch: c.sizeInch ?? identity?.sizeInch }
        : {}),
    };
    d.models.push(m);
    counts.added += 1;
    for (const combo of wanted) {
      addSku(m, m.axes.map((a) => combo[axisKey(a.name)]!).join(" / "), c);
    }
  }
  return counts;
}
