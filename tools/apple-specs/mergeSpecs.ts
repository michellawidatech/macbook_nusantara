/**
 * Apple's own variants, folded into one file the import screen reads (owner
 * ask 2026-12-05: *"AppleDB didn't give the correct RAM / SSD variants"* →
 * *"import from AppleDB … but also check it against Apple to see the correct
 * variant"*).
 *
 * Input: one JSON array per product group, each entry read off Apple's Tech
 * Specs page for one model (`line, name, year, identifiers[], ram |
 * ram_by_chip | ram_by_storage, storage | storage_by_chip, connectivity,
 * source_url, verified, note`). Output: `apps/web/src/data/appleSpecs.json` —
 * the entries by id, and an index from Apple model identifier to the entries
 * that carry it.
 *
 * Pure, so a test can read it (`apps/web/test/appleSpecsMerge.test.ts`); the
 * CLI around it is `merge.ts`.
 *
 * Rules, all reported rather than silently applied:
 * - A malformed entry is a **problem** and is left out.
 * - One identifier on two entries of the same year with different variants is
 *   a **conflict**: the identifier is left out of the index altogether, so the
 *   import screen lists those rows as "missing" and a person decides. Neither
 *   page is picked.
 * - The same identifier on two entries of the same year with IDENTICAL
 *   variants (a tower and a rack Mac Pro) is a **duplicate**: both are kept,
 *   and the import screen picks by name — either is right about the variants.
 * - The same identifier in different years is how Apple names things
 *   (`MacBookAir7,2` is both the Early 2015 and the 2017 Air): both are kept
 *   and the import screen tells them apart by AppleDB's release year.
 */

export const MAC_LINES = [
  "MacBook",
  "MacBook Air",
  "MacBook Pro",
  "MacBook Neo",
  "iMac",
  "Mac mini",
  "Mac Studio",
  "Mac Pro",
] as const;
export const IPAD_LINES = [
  "iPad",
  "iPad mini",
  "iPad Air",
  "iPad Pro",
] as const;
export const IPHONE_LINES = ["iPhone"] as const;

export interface AppleSpec {
  /** Stable slug of name and year — what the index points at. */
  readonly id: string;
  readonly line: string;
  /** Apple's page title, e.g. "iPad mini (6th generation)". */
  readonly name: string;
  readonly year: number;
  readonly sizeInch?: number;
  readonly identifiers: string[];
  readonly chips: string[];
  readonly ram?: string[];
  /** Where RAM differs by chip, keyed by the chip as Apple names it. */
  readonly ramByChip?: Record<string, string[]>;
  /** iPad Pro: RAM follows storage. Informational — never a variant axis. */
  readonly ramByStorage?: Record<string, string>;
  readonly storage?: string[];
  readonly storageByChip?: Record<string, string[]>;
  readonly connectivity?: string[];
  readonly sourceUrl: string;
  readonly verified: boolean;
  /** A person should check the per-chip memory (controller override). */
  readonly check?: boolean;
  readonly note?: string;
}

export interface AppleSpecsData {
  readonly generatedFrom: string[];
  readonly entries: Record<string, AppleSpec>;
  /** Apple model identifier → ids of the entries carrying it. */
  readonly byIdentifier: Record<string, string[]>;
  /** AppleDB rows the shop never lists (an override's `exclude`). */
  readonly excludedIdentifiers: string[];
}

/**
 * A correction from a person, applied to the entry with this exact `name`.
 * Kept as a list in code (`merge.ts`) — never as a hand edit to the JSON a
 * group was read into — so every one is visible, has a reason, and survives
 * the group being re-read.
 */
export interface Override {
  readonly name: string;
  readonly reason: string;
  /** Leave the entry out, and hide its identifiers from the import list. */
  readonly exclude?: true;
  readonly storage?: string[];
  readonly ram?: string[];
  /** Replaces only the chips named. */
  readonly ramByChip?: Record<string, string[]>;
  /** Chips taken out of `ramByChip` first — to split one into two tiers. */
  readonly removeChips?: string[];
  readonly check?: true;
}

export interface MergeReport {
  readonly groups: {
    file: string;
    entries: number;
    identifiers: number;
    skipped: number;
  }[];
  readonly problems: string[];
  readonly conflicts: { identifier: string; year: number; names: string[] }[];
  readonly duplicates: { identifier: string; year: number; names: string[] }[];
  /** One identifier, several years — told apart by year at import. */
  readonly sharedAcrossYears: { identifier: string; names: string[] }[];
  /** Entries with no identifier: nothing in AppleDB can find them. */
  readonly unkeyed: string[];
  readonly overridesApplied: string[];
  readonly unusedOverrides: string[];
}

const CAPACITY = /^\d+(?:\.\d+)?(?:GB|TB)\b/;
const IDENTIFIER = /^[A-Za-z]+\d+,\d+$/;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** "256GB SSD" is a 256GB SSD — the axis is already called SSD. */
const capacity = (v: string) => v.trim().replace(/\s+SSD$/i, "");

function slug(name: string, year: number): string {
  return `${name}-${year}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

type Parsed = { ok: true; spec: AppleSpec } | { ok: false; why: string };

function capacityList(v: unknown, field: string): string[] | string {
  if (!Array.isArray(v) || v.length === 0)
    return `${field} is not a non-empty list`;
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== "string" || !CAPACITY.test(capacity(x)))
      return `${field} has "${String(x)}", not a capacity`;
    out.push(capacity(x));
  }
  return out;
}

function capacityMap(
  v: unknown,
  field: string,
): Record<string, string[]> | string {
  if (!isRecord(v) || Object.keys(v).length === 0)
    return `${field} is not a non-empty object`;
  const out: Record<string, string[]> = {};
  for (const [k, list] of Object.entries(v)) {
    const parsed = capacityList(list, `${field}["${k}"]`);
    if (typeof parsed === "string") return parsed;
    out[k] = parsed;
  }
  return out;
}

function parseEntry(raw: unknown): Parsed {
  if (!isRecord(raw)) return { ok: false, why: "not an object" };
  const { line, name, year } = raw;
  if (typeof name !== "string" || name.trim() === "")
    return { ok: false, why: "no name" };
  const bad = (why: string): Parsed => ({ ok: false, why: `${name}: ${why}` });
  if (typeof line !== "string") return bad("no line");
  const isMac = (MAC_LINES as readonly string[]).includes(line);
  const isIpad = (IPAD_LINES as readonly string[]).includes(line);
  const isIphone = (IPHONE_LINES as readonly string[]).includes(line);
  if (!isMac && !isIpad && !isIphone) return bad(`unknown line "${line}"`);
  if (typeof year !== "number" || !Number.isInteger(year) || year < 1990)
    return bad("year is not a year");
  if (
    !Array.isArray(raw.identifiers) ||
    raw.identifiers.some((i) => typeof i !== "string" || !IDENTIFIER.test(i))
  )
    return bad("identifiers is not a list of Apple model identifiers");
  if (typeof raw.source_url !== "string" || !/^https:\/\//.test(raw.source_url))
    return bad("source_url is not an https link");
  if (typeof raw.verified !== "boolean")
    return bad("verified is not a boolean");

  const spec: {
    -readonly [K in keyof AppleSpec]: AppleSpec[K];
  } = {
    id: slug(name, year),
    line,
    name: name.trim(),
    year,
    identifiers: [...(raw.identifiers as string[])],
    chips: Array.isArray(raw.chips)
      ? raw.chips.map(String)
      : typeof raw.chip === "string"
        ? [raw.chip]
        : [],
    sourceUrl: raw.source_url,
    verified: raw.verified,
  };
  if (typeof raw.size_in === "number") spec.sizeInch = raw.size_in;
  if (typeof raw.note === "string" && raw.note.trim() !== "")
    spec.note = raw.note.trim();

  if (raw.ram != null) {
    const ram = capacityList(raw.ram, "ram");
    if (typeof ram === "string") return bad(ram);
    spec.ram = ram;
  }
  if (raw.ram_by_chip != null) {
    const m = capacityMap(raw.ram_by_chip, "ram_by_chip");
    if (typeof m === "string") return bad(m);
    spec.ramByChip = m;
  }
  if (raw.ram_by_storage != null) {
    if (!isRecord(raw.ram_by_storage)) return bad("ram_by_storage");
    spec.ramByStorage = Object.fromEntries(
      Object.entries(raw.ram_by_storage).map(([k, v]) => [
        capacity(k),
        String(v),
      ]),
    );
  }
  if (raw.storage != null) {
    const s = capacityList(raw.storage, "storage");
    if (typeof s === "string") return bad(s);
    spec.storage = s;
  }
  if (raw.storage_by_chip != null) {
    const m = capacityMap(raw.storage_by_chip, "storage_by_chip");
    if (typeof m === "string") return bad(m);
    spec.storageByChip = m;
  }
  if (raw.connectivity != null) {
    if (
      !Array.isArray(raw.connectivity) ||
      raw.connectivity.some((c) => typeof c !== "string")
    )
      return bad("connectivity is not a list");
    spec.connectivity = raw.connectivity as string[];
  }

  if (!spec.storage && !spec.storageByChip) return bad("no storage options");
  if (isMac && !spec.ram && !spec.ramByChip) return bad("a Mac with no RAM");
  return { ok: true, spec };
}

/** What two entries must agree on to be the same model for the shop. */
const variantsOf = (s: AppleSpec) =>
  JSON.stringify([
    s.ram ?? null,
    s.ramByChip ?? null,
    s.storage ?? null,
    s.storageByChip ?? null,
    s.connectivity ?? null,
  ]);

function applyOverride(s: AppleSpec, o: Override): AppleSpec {
  return {
    ...s,
    ...(o.storage ? { storage: [...o.storage] } : {}),
    ...(o.ram ? { ram: [...o.ram] } : {}),
    ...(o.ramByChip || o.removeChips
      ? {
          ramByChip: {
            ...Object.fromEntries(
              Object.entries(s.ramByChip ?? {}).filter(
                ([chip]) => !(o.removeChips ?? []).includes(chip),
              ),
            ),
            ...(o.ramByChip ?? {}),
          },
        }
      : {}),
    ...(o.check ? { check: true } : {}),
  };
}

export function mergeSpecs(
  groups: readonly { file: string; data: unknown }[],
  overrides: readonly Override[],
): { data: AppleSpecsData; report: MergeReport } {
  const problems: string[] = [];
  const unkeyed: string[] = [];
  const applied: string[] = [];
  const used = new Set<string>();
  const excludedIdentifiers = new Set<string>();
  const entries: Record<string, AppleSpec> = {};
  const groupSummary: MergeReport["groups"][number][] = [];

  for (const { file, data } of groups) {
    const summary = { file, entries: 0, identifiers: 0, skipped: 0 };
    groupSummary.push(summary);
    if (!Array.isArray(data)) {
      problems.push(`${file}: not a JSON array`);
      continue;
    }
    for (const raw of data) {
      // An excluded entry is out before it is checked: the DTK has no Apple
      // page to be valid against.
      const rawName = isRecord(raw) ? raw.name : undefined;
      const exclude = overrides.find((o) => o.exclude && o.name === rawName);
      if (exclude && isRecord(raw)) {
        used.add(exclude.name);
        applied.push(`${exclude.name} — ${exclude.reason}`);
        if (Array.isArray(raw.identifiers))
          raw.identifiers.forEach((i) => excludedIdentifiers.add(String(i)));
        summary.skipped += 1;
        continue;
      }
      const parsed = parseEntry(raw);
      if (!parsed.ok) {
        problems.push(`${file}: ${parsed.why}`);
        summary.skipped += 1;
        continue;
      }
      let spec = parsed.spec;
      for (const o of overrides.filter((x) => x.name === spec.name)) {
        used.add(o.name);
        applied.push(`${spec.name} — ${o.reason}`);
        spec = applyOverride(spec, o);
      }
      if (entries[spec.id]) {
        problems.push(`${file}: ${spec.name} (${spec.year}) appears twice`);
        summary.skipped += 1;
        continue;
      }
      if (spec.identifiers.length === 0) unkeyed.push(`${file}: ${spec.name}`);
      entries[spec.id] = spec;
      summary.entries += 1;
      summary.identifiers += spec.identifiers.length;
    }
  }

  const holders = new Map<string, AppleSpec[]>();
  for (const s of Object.values(entries)) {
    for (const i of s.identifiers)
      holders.set(i, [...(holders.get(i) ?? []), s]);
  }

  const conflicts: MergeReport["conflicts"] = [];
  const duplicates: MergeReport["duplicates"] = [];
  const sharedAcrossYears: MergeReport["sharedAcrossYears"] = [];
  const byIdentifier: Record<string, string[]> = {};
  for (const [identifier, specs] of [...holders].sort(([a], [b]) =>
    a.localeCompare(b, "en", { numeric: true }),
  )) {
    let refused = false;
    const years = [...new Set(specs.map((s) => s.year))];
    for (const year of years) {
      const same = specs.filter((s) => s.year === year);
      if (same.length < 2) continue;
      const names = same.map((s) => s.name);
      if (new Set(same.map(variantsOf)).size > 1) {
        conflicts.push({ identifier, year, names });
        refused = true;
      } else {
        duplicates.push({ identifier, year, names });
      }
    }
    if (refused) continue;
    if (years.length > 1)
      sharedAcrossYears.push({ identifier, names: specs.map((s) => s.name) });
    byIdentifier[identifier] = specs.map((s) => s.id);
  }

  return {
    data: {
      generatedFrom: groups.map((g) => g.file),
      entries,
      byIdentifier,
      excludedIdentifiers: [...excludedIdentifiers].sort(),
    },
    report: {
      groups: groupSummary,
      problems,
      conflicts,
      duplicates,
      sharedAcrossYears,
      unkeyed,
      overridesApplied: applied,
      unusedOverrides: overrides.map((o) => o.name).filter((n) => !used.has(n)),
    },
  };
}
