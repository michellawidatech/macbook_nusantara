#!/usr/bin/env node
/**
 * Writes `apps/web/src/data/appleSpecs.json` from the per-group JSON files read
 * off Apple's Tech Specs pages (owner ask 2026-12-05). The rules live in
 * `mergeSpecs.ts`; this is the file handling and the summary.
 *
 *     pnpm exec tsx tools/apple-specs/merge.ts <dir-with-group-json> [--out <file>]
 *
 * Reads every `*.json` directly in the directory — whichever groups exist —
 * so it is simply re-run when another group lands. The file is written even
 * when something was refused (a refused identifier is just absent, which the
 * import screen shows as "No specs — fill in"), but the run exits 1 so a
 * problem or a conflict cannot pass unread.
 */
import console from "node:console";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { mergeSpecs, type Override } from "./mergeSpecs.js";

/**
 * Corrections from the person checking the pages (controller, 2026-12-05).
 * Each one names the entry by its exact Apple page title and says why.
 */
const OVERRIDES: Override[] = [
  // 1. Loan hardware, never a product the shop sells; no Apple spec page
  //    exists, so its entry was unverified anyway. Its AppleDB row is hidden.
  {
    name: "Developer Transition Kit",
    reason: "excluded: not a product the shop sells, no Apple spec page",
    exclude: true,
  },
  // 2. The M1 Air shipped from 256GB; a 128GB option was read in by mistake.
  {
    name: "MacBook Air (M1, 2020)",
    reason: "storage is 256GB, 512GB, 1TB, 2TB (no 128GB)",
    storage: ["256GB", "512GB", "1TB", "2TB"],
  },
  // 3. The fetched page text dropped the 512GB tier of the M3 Ultra.
  {
    name: "Mac Studio (2025)",
    reason: "M3 Ultra RAM is 96GB, 256GB, 512GB",
    ramByChip: { "M3 Ultra": ["96GB", "256GB", "512GB"] },
  },
  // 3b. Apple sells the M3 Max as two chips with different memory: the
  //     14-core (36GB, 96GB) and the 16-core (48GB, 64GB, 128GB). One "M3
  //     Max" list offered combinations Apple never sold. AppleDB names each
  //     row "14-core M3 Max" / "16-core M3 Max", which picks the tier.
  ...[
    "MacBook Pro (14-inch, M3 Pro or M3 Max, Nov 2023)",
    "MacBook Pro (16-inch, Nov 2023)",
  ].map((name): Override => ({
    name,
    reason: "M3 Max split: 14-core 36/96GB, 16-core 48/64/128GB",
    removeChips: ["M3 Max"],
    ramByChip: {
      "14-core M3 Max": ["36GB", "96GB"],
      "16-core M3 Max": ["48GB", "64GB", "128GB"],
    },
  })),
  // 4. Per-chip memory mapping partly inferred from Apple's page: verified,
  //    but the import screen says "check chip RAM".
  ...[
    "MacBook Pro (14-inch, M4 Pro or M4 Max, 2024)",
    "MacBook Pro (16-inch, 2024)",
    "MacBook Pro (14-inch, M5 Pro or M5 Max)",
    "MacBook Pro (16-inch, M5 Pro or M5 Max)",
    "MacBook Air (M2, 2022)",
    "MacBook Air (13-inch, M3, 2024)",
    "MacBook Air (13-inch, M4, 2025)",
    "iMac (24-inch, 2023, Four ports)",
    // One "M4 Max" list for the 14-core (36GB) and 16-core (48–128GB) chips.
    "Mac Studio (2025)",
    // One "M2 Max" list: 96GB only with the 38-core GPU.
    "MacBook Pro (14-inch, 2023)",
    "MacBook Pro (16-inch, 2023)",
  ].map((name): Override => ({
    name,
    reason: "per-chip mapping partly inferred — check chip RAM",
    check: true,
  })),
];

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const outAt = args.indexOf("--out");
const out =
  outAt >= 0
    ? resolve(args[outAt + 1]!)
    : join(HERE, "..", "..", "apps", "web", "src", "data", "appleSpecs.json");
const dir = args.find(
  (a, i) => !a.startsWith("--") && (outAt < 0 || i !== outAt + 1),
);
if (!dir) {
  console.error("usage: merge.ts <dir-with-group-json> [--out <file>]");
  process.exit(2);
}

const files = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .sort();
const groups = files.map((f) => {
  try {
    return {
      file: basename(f),
      data: JSON.parse(readFileSync(join(dir, f), "utf8")) as unknown,
    };
  } catch (err) {
    return { file: basename(f), data: `unreadable: ${String(err)}` };
  }
});

const { data, report } = mergeSpecs(groups, OVERRIDES);
writeFileSync(out, `${JSON.stringify(data, null, 2)}\n`);

const lines: string[] = [];
lines.push(`Wrote ${out}`);
lines.push(
  `${Object.keys(data.entries).length} entries, ${Object.keys(data.byIdentifier).length} identifiers`,
);
for (const g of report.groups) {
  lines.push(
    `  ${g.file}: ${g.entries} models, ${g.identifiers} identifiers, ${g.skipped} skipped`,
  );
}
const section = (title: string, items: string[]) => {
  lines.push(`${title}: ${items.length}`);
  items.forEach((i) => lines.push(`  - ${i}`));
};
section("Problems (left out)", report.problems);
section(
  "Conflicts (identifier refused)",
  report.conflicts.map(
    (c) => `${c.identifier} (${c.year}): ${c.names.join(" vs ")}`,
  ),
);
section(
  "Identical duplicates (kept, picked by name)",
  report.duplicates.map(
    (c) => `${c.identifier} (${c.year}): ${c.names.join(" = ")}`,
  ),
);
section(
  "Shared across years (told apart by year)",
  report.sharedAcrossYears.map((c) => `${c.identifier}: ${c.names.join(", ")}`),
);
section("No identifier (unreachable from AppleDB)", report.unkeyed);
section("Overrides applied", report.overridesApplied);
section("Overrides that matched nothing", report.unusedOverrides);
console.log(lines.join("\n"));

if (
  report.problems.length > 0 ||
  report.conflicts.length > 0 ||
  report.unusedOverrides.length > 0
) {
  process.exit(1);
}
