/**
 * `ops/run move-pagedangan` — move Pagedangan's opening stock from its own
 * database into the one database, as store `store2`
 * (docs/superpowers/specs/2026-12-04-one-database-stores-design.md,
 * `packages/db/src/movePagedangan.ts`).
 *
 *   move-pagedangan [--from-database nusantara_pos_store2]
 *                   [--to-database nusantara_pos_prod|nusantara_pos_rehearsal]
 *                   [--by ersen] [--commit]
 *
 * Without `--commit` it is a dry run: the whole move, every check, then a
 * ROLLBACK — the report is what a committed run would say. Both connections
 * are `DATABASE_URL` with the database renamed, so the role and password are
 * the app's and nothing is typed. They are built here, never through `db()`:
 * that guard refuses Pagedangan's database as a main database, which is
 * right for every process but this one (pre-flight ruling R6).
 *
 * The source is only ever read (a READ ONLY transaction). A refusal — a
 * source that recorded a sale, a second move, Pagedangan changing while it
 * ran — writes nothing and exits 1.
 */
import {
  ENVIRONMENT_DATABASE,
  MoveRefusedError,
  PrismaClient,
  RETIRED_DATABASE,
  databaseNameOf,
  movePagedangan,
  type MoveReport,
} from "@nusantara/db";

export const USAGE = `usage: move-pagedangan [--from-database nusantara_pos_store2] [--to-database nusantara_pos_prod|nusantara_pos_rehearsal] [--by ersen] [--commit]
       without --commit: the whole move, then rolled back (a dry run)`;

/** Where the move may write: production, or a restored copy to rehearse on. */
export const MOVE_TARGETS = [
  "nusantara_pos_prod",
  "nusantara_pos_rehearsal",
] as const;

export interface MoveArgs {
  readonly from: string;
  readonly to: string;
  readonly by: string;
  readonly commit: boolean;
}

const VALUED = ["--from-database", "--to-database", "--by"];
const NAME = /^[a-z0-9_]+$/;

export function parseMoveArgs(argv: readonly string[]): MoveArgs {
  const flags = new Map<string, string>();
  let commit = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--commit") {
      commit = true;
      continue;
    }
    if (!VALUED.includes(arg)) throw new Error(`unknown argument: ${arg}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--"))
      throw new Error(`${arg} needs a value`);
    flags.set(arg, value);
    i += 1;
  }
  const from = flags.get("--from-database") ?? "nusantara_pos_store2";
  const to = flags.get("--to-database") ?? "nusantara_pos_prod";
  const by = flags.get("--by") ?? "ersen";
  if (!(MOVE_TARGETS as readonly string[]).includes(to)) {
    throw new Error(
      `--to-database must be ${MOVE_TARGETS.join(" or ")}, not ${to}`,
    );
  }
  if (!NAME.test(from))
    throw new Error(`--from-database: not a database name: ${from}`);
  if (
    from === RETIRED_DATABASE ||
    (MOVE_TARGETS as readonly string[]).includes(from) ||
    Object.values(ENVIRONMENT_DATABASE).includes(from)
  ) {
    throw new Error(`--from-database ${from} is not Pagedangan's database`);
  }
  return { from, to, by, commit };
}

/** `url` with its database renamed; everything else — role, password, options — kept. */
export function withDatabase(url: string, database: string): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}

export function formatReport(report: MoveReport): string[] {
  const lines: string[] = ["moved (selected → in Pagedangan):"];
  for (const [model, n] of Object.entries(report.moved)) {
    if (n.source === 0 && n.moved === 0) continue;
    lines.push(
      `  ${model.padEnd(24)} ${String(n.source).padStart(6)} → ${n.moved}`,
    );
  }
  const list = (xs: readonly string[]) =>
    xs.length === 0 ? "none" : xs.join(", ");
  lines.push(`added categories: ${list(report.addedCategories)}`);
  lines.push(`added suppliers: ${list(report.addedSuppliers)}`);
  lines.push(`added attributes: ${list(report.addedAttributes)}`);
  lines.push("left behind in the source:");
  const left = Object.entries(report.notMoved);
  if (left.length === 0) lines.push("  nothing");
  for (const [model, n] of left) lines.push(`  ${model.padEnd(24)} ${n}`);
  lines.push(report.committed ? "committed" : "dry run — rolled back");
  return lines;
}

export async function moveCommand(
  env: Record<string, string | undefined>,
  argv: readonly string[],
  log: (line: string) => void,
): Promise<MoveReport> {
  const args = parseMoveArgs(argv);
  const base = env["DATABASE_URL"]?.trim();
  if (base === undefined || base === "")
    throw new Error("DATABASE_URL is not set");
  if (databaseNameOf(base) === undefined)
    throw new Error("DATABASE_URL is not a connection string this can read");
  const source = new PrismaClient({
    datasourceUrl: withDatabase(base, args.from),
  });
  const target = new PrismaClient({
    datasourceUrl: withDatabase(base, args.to),
  });
  try {
    const staff = await target.staff.findUnique({
      where: { username: args.by },
      select: { id: true },
    });
    if (staff === null)
      throw new Error(`--by ${args.by}: no such account in ${args.to}`);
    log(
      `${args.commit ? "moving" : "dry run:"} ${args.from} → ${args.to} as store2, by ${args.by}`,
    );
    const report = await movePagedangan({
      source,
      target,
      staffId: staff.id,
      commit: args.commit,
    });
    for (const line of formatReport(report)) log(line);
    return report;
  } finally {
    await Promise.all([source.$disconnect(), target.$disconnect()]);
  }
}

// Run only as a script, so a test can import the parts.
if (process.argv[1]?.includes("move-pagedangan")) {
  moveCommand(process.env, process.argv.slice(2), (line) =>
    console.log(line),
  ).catch((e: unknown) => {
    if (e instanceof MoveRefusedError) console.error(`refused: ${e.message}`);
    else {
      console.error(e instanceof Error ? e.message : e);
      console.error(USAGE);
    }
    process.exitCode = 1;
  });
}
