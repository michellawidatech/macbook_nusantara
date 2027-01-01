/**
 * The chatbot A/B test, read from the database (owner, 2026-12-28).
 *
 * `@nusantara/domain`'s `chatExperiment.ts` decides a chat's group from its
 * number and its first message; this file finds those first messages and the
 * settings, so the worker (which keeps out of STAFF chats), the API (which
 * shows them as waiting for a person) and the report all read one answer.
 *
 * Who is never in the test: Instagram threads (their own switch), testers,
 * staff alert numbers and the escalation number. They behave as before.
 *
 * A STAFF chat a colleague switches the bot ON for (the header switch on
 * /chat, which records who) is answered by the bot from then on. That is the
 * staff's call to make, and the report counts it as switched rather than
 * hiding it.
 */
import type { PrismaClient } from "@nusantara/db";
import {
  AB_KEYS,
  abRunning,
  assignArms,
  botGroupActive,
  inAbWindow,
  parseAbConfig,
  type AbConfig,
  type ChatArm,
  type NewThread,
} from "@nusantara/domain";
import { escalationNumber } from "./replyLimit.js";
import { loadNotifyNumbers, loadTesters } from "./reset.js";

type Db = Pick<PrismaClient, "appSetting" | "waMessage" | "waThreadMemory">;

export async function loadAbConfig(
  db: Pick<PrismaClient, "appSetting">,
): Promise<AbConfig | null> {
  const rows = await db.appSetting.findMany({
    where: { key: { in: Object.values(AB_KEYS) } },
    select: { key: true, value: true },
  });
  return parseAbConfig(Object.fromEntries(rows.map((r) => [r.key, r.value])));
}

/** Numbers that are never in the test. */
export async function abExcluded(db: Db): Promise<Set<string>> {
  const [testers, alerts] = await Promise.all([
    loadTesters(db as PrismaClient),
    loadNotifyNumbers(db),
  ]);
  return new Set([...testers, ...alerts, escalationNumber()]);
}

/**
 * Every WhatsApp thread whose first inbound message ever falls inside the
 * test's window, with that moment. `asOf` bounds the window for a running
 * test so a report and the worker agree on "so far".
 */
export async function abNewThreads(
  db: Db,
  cfg: AbConfig,
  asOf: Date = new Date(),
): Promise<NewThread[]> {
  const until = cfg.end && cfg.end < asOf ? cfg.end : asOf;
  const groups = await db.waMessage.groupBy({
    by: ["from"],
    where: {
      direction: "IN",
      ts: { gte: cfg.start, lte: until },
      NOT: { from: { startsWith: "ig:" } },
    },
    _min: { ts: true },
  });
  if (groups.length === 0) return [];
  const older = await db.waMessage.findMany({
    where: {
      direction: "IN",
      from: { in: groups.map((g) => g.from) },
      ts: { lt: cfg.start },
    },
    distinct: ["from"],
    select: { from: true },
  });
  const seenBefore = new Set(older.map((o) => o.from));
  const excluded = await abExcluded(db);
  return groups
    .filter((g) => !seenBefore.has(g.from) && !excluded.has(g.from))
    .map((g) => ({ from: g.from, firstAt: g._min.ts as Date }))
    .filter((t) => inAbWindow(cfg, t.firstAt));
}

export interface AbState {
  readonly cfg: AbConfig | null;
  readonly running: boolean;
  /** The group of every thread in the test so far. */
  readonly arms: Map<string, ChatArm>;
  /** When each of those threads first wrote in. */
  readonly firstAt: ReadonlyMap<string, Date>;
  /** STAFF/OVERFLOW threads a colleague switched the bot back on for. */
  readonly switchedOn: Set<string>;
}

export async function loadAbState(
  db: Db,
  now: Date = new Date(),
): Promise<AbState> {
  const cfg = await loadAbConfig(db);
  if (!cfg) {
    return {
      cfg,
      running: false,
      arms: new Map(),
      firstAt: new Map(),
      switchedOn: new Set(),
    };
  }
  const threads = await abNewThreads(db, cfg, now);
  const arms = assignArms(threads, cfg);
  const staffSide = [...arms].filter(([, a]) => a !== "BOT").map(([f]) => f);
  const switched =
    staffSide.length === 0
      ? []
      : await db.waThreadMemory.findMany({
          where: {
            from: { in: staffSide },
            autoReply: true,
            autoReplyById: { not: null },
          },
          select: { from: true },
        });
  return {
    cfg,
    running: abRunning(cfg, now),
    arms,
    firstAt: new Map(threads.map((t) => [t.from, t.firstAt])),
    switchedOn: new Set(switched.map((s) => s.from)),
  };
}

/**
 * Both groups as they stand right now, from one read of the test — for a pass
 * that needs the two of them.
 *
 * `staff`: the threads the bot must leave to staff — the STAFF and OVERFLOW
 * groups of a RUNNING test, less any a colleague switched the bot on for.
 *
 * `botGroup`: every BOT chat of a running test and, once it is stopped, those
 * still inside the 14 days after their first message (`botGroupActive`).
 *
 * Both are empty when no test was set up, so a caller can splice them in
 * unconditionally.
 */
export async function abGroups(
  db: Db,
  now: Date = new Date(),
): Promise<{ staff: string[]; botGroup: string[] }> {
  const state = await loadAbState(db, now);
  const arms = [...state.arms];
  return {
    staff: state.running
      ? arms
          .filter(([f, a]) => a !== "BOT" && !state.switchedOn.has(f))
          .map(([f]) => f)
      : [],
    botGroup: arms
      .filter(([f, a]) =>
        botGroupActive(a, state.firstAt.get(f), state.running, now),
      )
      .map(([f]) => f),
  };
}

/** The threads the bot must leave to staff right now (`abGroups`). */
export async function abStaffThreads(
  db: Db,
  now: Date = new Date(),
): Promise<string[]> {
  return (await abGroups(db, now)).staff;
}

/** The bot's group right now (`abGroups`). */
export async function botGroupThreads(
  db: Db,
  now: Date = new Date(),
): Promise<string[]> {
  return (await abGroups(db, now)).botGroup;
}
