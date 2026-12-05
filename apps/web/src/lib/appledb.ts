/**
 * The AppleDB import list — every Mac, iPad and iPhone AppleDB knows about,
 * with the variants Apple itself lists for it.
 *
 * Two sources, each for what it is good at (owner, 2026-12-05: *"AppleDB
 * didn't give the correct RAM / SSD variants, and iPad mini didn't show up at
 * all"* → *"import from AppleDB … but also check it against Apple to see the
 * correct variant. actually should import all and make sure it is correct"*):
 *
 * 1. **AppleDB says which models exist.** `https://api.appledb.dev` (see
 *    littlebyteorg/appledb, API.md) is static JSON on a CDN with
 *    `access-control-allow-origin: *`, so the browser fetches it directly —
 *    no key, no backend hop. It names each model and gives its Apple model
 *    identifier, chip and release date. Its own memory/storage block covers
 *    about 13 of 135 Macs and no iPad, which is why it is no longer read.
 * 2. **Apple's Tech Specs pages say which variants it came in.**
 *    `src/data/appleSpecs.json`, written by `tools/apple-specs/merge.ts` from
 *    pages read one by one, keyed by Apple model identifier. A row takes its
 *    variants from there and nowhere else:
 *    - `specSource: "apple"` — from a verified Apple page.
 *    - `"unverified"` — an entry exists but nobody confirmed it on the page.
 *    - `"missing"` — no entry. The row is listed but cannot be imported until
 *      a person types its variants (Add product) or the data file gains it.
 *      There is no guessed fallback any more: a confident wrong variant list
 *      is how the owner got 8/16GB on machines that never came that way.
 *
 * Variant axes: a Mac is RAM × SSD; an iPad is Storage × Connectivity; an
 * iPhone is Storage. AppleDB lists an iPad's Wi-Fi and Wi-Fi + Cellular
 * models (and an iPhone's GSM/CDMA ones) as separate rows; rows of one Apple
 * model are ONE candidate. RAM is not a variant of an iPad or an iPhone.
 *
 * No prices: an imported model's variants start at Rp 0 and are priced by
 * hand, which is the honest default for second-hand stock anyway.
 */
import bundled from "../data/appleSpecs.json";
import type {
  AppleSpec,
  AppleSpecsData,
} from "../../../../tools/apple-specs/mergeSpecs.js";

/** The subset of an AppleDB device row this app reads. */
export interface AppleDbDevice {
  name: string;
  identifier?: string[];
  type?: string;
  soc?: string;
  released?: string | string[];
  key?: string;
}

export type DeviceKind = "mac" | "ipad" | "iphone";

export interface ImportCandidate {
  /** AppleDB's stable key (of the first row) — the hide/dedupe identity. */
  key: string;
  /** Apple's page title where Apple has a page for it alone. */
  name: string;
  /** The shop's category: the Mac line, or "iPad" / "iPhone". */
  category: string;
  kind: DeviceKind;
  releaseYear: number;
  /** Apple's screen size, e.g. 13.6 — Apple's title often omits it. */
  sizeInch?: number;
  /** The first row's Apple model identifier. */
  identifier: string;
  /** Every AppleDB row folded into this candidate. */
  identifiers: string[];
  chip?: string;
  /** RAM × SSD, Storage × Connectivity or Storage. Empty when missing. */
  axes: { name: string; values: string[] }[];
  specSource: "apple" | "unverified" | "missing";
  /** False for a missing row: nothing to build variants from. */
  importable: boolean;
  /** RAM/SSD differs by chip and is not settled for this row. */
  checkChip: boolean;
  /**
   * Why: `chip` — AppleDB's chip did not pick one of Apple's tiers, so every
   * tier is offered; `inferred` — Apple's page mixes chips and the split was
   * partly inferred when it was read.
   */
  checkWhy?: "chip" | "inferred";
  /** The Apple Tech Specs page the variants came from. */
  sourceUrl?: string;
  note?: string;
}

const ENDPOINT = "https://api.appledb.dev/device/main.json";

/** AppleDB `type`s listed, and the shop category each becomes. */
export const MAC_TYPES = [
  "MacBook",
  "MacBook Air",
  "MacBook Pro",
  "MacBook Neo",
  "iMac",
  "Mac mini",
  "Mac Studio",
  "Mac Pro",
] as const;
export const IPAD_TYPES = [
  "iPad",
  "iPad mini",
  "iPad Air",
  "iPad Pro",
] as const;
export const IPHONE_TYPES = ["iPhone"] as const;

function kindOf(type: string | undefined): DeviceKind | null {
  if (!type) return null;
  if ((MAC_TYPES as readonly string[]).includes(type)) return "mac";
  if ((IPAD_TYPES as readonly string[]).includes(type)) return "ipad";
  if ((IPHONE_TYPES as readonly string[]).includes(type)) return "iphone";
  return null;
}

const categoryOf = (kind: DeviceKind, type: string) =>
  kind === "ipad" ? "iPad" : kind === "iphone" ? "iPhone" : type;

/** `released` is a string on most rows and an array on refreshed models. */
function releaseYear(released: string | string[] | undefined): number {
  const first = Array.isArray(released) ? released[0] : released;
  const year = Number(String(first ?? "").slice(0, 4));
  return Number.isFinite(year) && year > 1980 ? year : 0;
}

/** "1.5TB" → 1536, "1TB Fusion Drive" → 1024: for ordering only. */
function gigabytes(v: string): number {
  const m = /^(\d+(?:\.\d+)?)\s*(GB|TB)/i.exec(v);
  if (!m) return Number.MAX_SAFE_INTEGER;
  return Number(m[1]) * (m[2]!.toUpperCase() === "TB" ? 1024 : 1);
}

/** Every tier's options, smallest first, each once. */
function union(lists: readonly (readonly string[])[]): string[] {
  const seen = [...new Set(lists.flat())];
  return seen
    .map((v, i) => ({ v, i }))
    .sort((a, b) => gigabytes(a.v) - gigabytes(b.v) || a.i - b.i)
    .map((x) => x.v);
}

const chipKey = (s: string) =>
  s
    .toLowerCase()
    .replace(/^apple\s+/, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * One chip's options from a per-chip table. AppleDB's `soc` ("M3 Pro") must
 * name a tier exactly; "M2" does not pick between "M2 8-core GPU" and "M2
 * 10-core GPU", so every tier is offered and the row is marked to check.
 */
function tierFor(
  table: Readonly<Record<string, string[]>>,
  soc: string | undefined,
  rowName: string,
): { values: string[]; matched: boolean } {
  const keys = Object.keys(table);
  if (keys.length === 1)
    return { values: [...table[keys[0]!]!], matched: true };
  const hit = soc ? keys.find((k) => chipKey(k) === chipKey(soc)) : undefined;
  if (hit) return { values: [...table[hit]!], matched: true };
  // A tier AppleDB's chip alone does not name — "14-core M3 Max" — is picked
  // when exactly one tier is spelled out in the row's own name.
  const named = keys.filter((k) => chipKey(rowName).includes(chipKey(k)));
  if (named.length === 1)
    return { values: [...table[named[0]!]!], matched: true };
  return { values: union(Object.values(table)), matched: false };
}

const variantsKey = (s: AppleSpec) =>
  JSON.stringify([s.ram, s.ramByChip, s.storage, s.storageByChip]);
const nameKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

/**
 * The Apple entry for one AppleDB row. Apple reuses an identifier across
 * years (`MacBookAir7,2` is the Early 2015 AND the 2017 Air), so the year
 * decides between entries; when it cannot — no entry within a year, or
 * entries that disagree — there is no entry, not a guess.
 */
function specFor(
  data: AppleSpecsData,
  identifiers: readonly string[],
  year: number,
  rowName: string,
): AppleSpec | null {
  for (const identifier of identifiers) {
    const found = (data.byIdentifier[identifier] ?? [])
      .map((id) => data.entries[id])
      .filter((s): s is AppleSpec => s !== undefined);
    if (found.length === 0) continue;
    // A year in AppleDB's name ("Late 2014") that is not the page's year is
    // a different model sharing the identifier — never its neighbour's page.
    const named = /\b(19|20)\d{2}\b/.exec(rowName);
    const eligible = named
      ? found.filter((s) => s.year === Number(named[0]))
      : found;
    let pool = eligible.filter((s) => s.year === year);
    if (pool.length === 0)
      pool = eligible.filter((s) => year === 0 || Math.abs(s.year - year) <= 1);
    if (pool.length === 0) return null;
    if (new Set(pool.map(variantsKey)).size > 1) return null;
    return pool.find((s) => nameKey(s.name) === nameKey(rowName)) ?? pool[0]!;
  }
  return null;
}

/** "iPad mini 2 Wi-Fi + Cellular (TD-LTE)" → "iPad mini 2". */
function baseName(name: string): string {
  return name
    .replace(/\s*Wi-Fi \+ Cellular/, "")
    .replace(/\s*Wi-Fi/, "")
    .replace(
      /\s*\((?:TD-LTE|MM|1TB|1 or 2 TB|GSM|CDMA|Global|US|China mainland)\)/g,
      "",
    )
    .replace(/\s+/g, " ")
    .trim();
}

const connectivityOf = (name: string) =>
  /Wi-Fi \+ Cellular/.test(name)
    ? "Wi-Fi + Cellular"
    : /Wi-Fi/.test(name)
      ? "Wi-Fi"
      : null;

const SPECS = bundled as unknown as AppleSpecsData;

/**
 * The import list from AppleDB's rows, newest first. Pure: `fetchAppleModels`
 * is this plus the fetch.
 */
export function candidatesFrom(
  devices: readonly AppleDbDevice[],
  data: AppleSpecsData = SPECS,
): ImportCandidate[] {
  const excluded = new Set(data.excludedIdentifiers);
  const out: ImportCandidate[] = [];
  /** iPad / iPhone rows of one Apple model, in feed order. */
  const groups = new Map<
    string,
    { rows: AppleDbDevice[]; spec: AppleSpec | null; kind: DeviceKind }
  >();

  for (const d of devices) {
    const kind = kindOf(d.type);
    if (!kind) continue;
    // Prototypes AppleDB knows of but Apple never sold.
    if (/^Unreleased\b/i.test(d.name)) continue;
    const ids = d.identifier?.length ? d.identifier : [d.key ?? d.name];
    if (ids.some((i) => excluded.has(i))) continue;
    const year = releaseYear(d.released);
    const spec = specFor(data, ids, year, d.name);

    if (kind === "mac") {
      out.push(macCandidate(d, ids, year, spec));
      continue;
    }
    const k = spec ? `spec:${spec.id}` : `name:${baseName(d.name)}|${year}`;
    const g = groups.get(k) ?? { rows: [], spec, kind };
    g.rows.push(d);
    groups.set(k, g);
  }

  for (const { rows, spec, kind } of groups.values()) {
    out.push(groupCandidate(rows, spec, kind));
  }

  // Newest first: a shop importing a catalogue wants this year's models at the
  // top, not a 2007 iPhone.
  return out.sort(
    (a, b) => b.releaseYear - a.releaseYear || a.name.localeCompare(b.name),
  );
}

function sourceOf(spec: AppleSpec | null) {
  if (!spec) {
    return {
      specSource: "missing" as const,
      importable: false,
    };
  }
  return {
    specSource: spec.verified ? ("apple" as const) : ("unverified" as const),
    importable: true,
    sourceUrl: spec.sourceUrl,
    ...(spec.note ? { note: spec.note } : {}),
  };
}

function macCandidate(
  d: AppleDbDevice,
  ids: readonly string[],
  year: number,
  spec: AppleSpec | null,
): ImportCandidate {
  const base = {
    key: d.key ?? ids[0]!,
    category: categoryOf("mac", d.type!),
    kind: "mac" as const,
    releaseYear: year,
    identifier: ids[0]!,
    identifiers: [...ids],
    ...(d.soc ? { chip: d.soc } : {}),
  };
  if (!spec) {
    return {
      ...base,
      name: d.name,
      axes: [],
      checkChip: false,
      ...sourceOf(null),
    };
  }
  const ram = spec.ram
    ? { values: [...spec.ram], matched: true }
    : tierFor(spec.ramByChip ?? {}, d.soc, d.name);
  const ssd = spec.storage
    ? { values: [...spec.storage], matched: true }
    : tierFor(spec.storageByChip ?? {}, d.soc, d.name);
  // One Apple page for several chips (a 14-inch M3 Pro AND M3 Max) is several
  // products for the shop: each keeps AppleDB's own, chip-specific name.
  const splitByChip =
    Object.keys(spec.ramByChip ?? {}).length > 1 ||
    Object.keys(spec.storageByChip ?? {}).length > 1;
  const name = splitByChip && spec.identifiers.length > 1 ? d.name : spec.name;
  const unmatched = !ram.matched || !ssd.matched;
  return {
    ...base,
    name,
    ...(spec.sizeInch ? { sizeInch: spec.sizeInch } : {}),
    axes: [
      { name: "RAM", values: ram.values },
      { name: "SSD", values: ssd.values },
    ],
    checkChip: unmatched || spec.check === true,
    ...(unmatched
      ? { checkWhy: "chip" as const }
      : spec.check
        ? { checkWhy: "inferred" as const }
        : {}),
    ...sourceOf(spec),
  };
}

function groupCandidate(
  rows: readonly AppleDbDevice[],
  spec: AppleSpec | null,
  kind: DeviceKind,
): ImportCandidate {
  const first = rows[0]!;
  const identifiers = [
    ...new Set(rows.flatMap((r) => r.identifier ?? [r.key ?? r.name])),
  ];
  const base = {
    key: first.key ?? identifiers[0]!,
    category: categoryOf(kind, first.type!),
    kind,
    releaseYear: releaseYear(first.released),
    identifier: identifiers[0]!,
    identifiers,
    ...(first.soc ? { chip: first.soc } : {}),
    checkChip: false,
  };
  if (!spec) {
    return { ...base, name: baseName(first.name), axes: [], ...sourceOf(null) };
  }
  const axes = [
    {
      name: "Storage",
      values: spec.storage
        ? [...spec.storage]
        : union(Object.values(spec.storageByChip ?? {})),
    },
  ];
  if (kind === "ipad") {
    const fromRows = [
      ...new Set(
        rows.map((r) => connectivityOf(r.name)).filter((c) => c !== null),
      ),
    ].sort();
    const connectivity = spec.connectivity?.length
      ? [...spec.connectivity]
      : fromRows;
    if (connectivity.length > 0)
      axes.push({ name: "Connectivity", values: connectivity });
  }
  return {
    ...base,
    name: spec.name,
    ...(spec.sizeInch ? { sizeInch: spec.sizeInch } : {}),
    axes,
    ...sourceOf(spec),
  };
}

/**
 * Fetch every Mac, iPad and iPhone AppleDB knows about, newest first, with
 * Apple's variants.
 *
 * Throws on a network or HTTP failure so the caller can show the real reason —
 * an import that silently yields an empty list is indistinguishable from an
 * import that found nothing, and the fix for the two is different.
 */
export async function fetchAppleModels(
  signal?: AbortSignal,
): Promise<ImportCandidate[]> {
  const res = await fetch(ENDPOINT, { signal });
  if (!res.ok) {
    throw new Error(`AppleDB responded ${res.status} ${res.statusText}`);
  }
  return candidatesFrom((await res.json()) as AppleDbDevice[]);
}
