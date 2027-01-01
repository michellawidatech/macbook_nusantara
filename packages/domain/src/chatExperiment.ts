/**
 * The chatbot A/B test (owner, 2026-12-28: "25% handled by the chatbot, at
 * most 10 a day").
 *
 * The client suspected the bot cost them sales, and a before/after comparison
 * (.context/chakra-2026-12-18) could not separate the bot from the ad leads
 * that arrived with it. So for as long as the test runs, every NEW chat — a
 * number whose first message ever arrives inside the test window — is put in
 * one of three groups, and the two groups are compared on the same days:
 *
 * - **BOT** — the bot answers, as it does today (3 replies, then staff).
 * - **STAFF** — the bot never answers; staff only, as before the bot.
 * - **OVERFLOW** — picked for the bot, but the day's cap was already used.
 *   Treated as STAFF (the bot stays out) and reported on its own line, so the
 *   cap cannot quietly bias the staff group towards late-in-the-day chats.
 *
 * Nothing is stored. The group is a function of the number, the moment its
 * first message arrived and the test's settings, so the worker, the API and
 * the report all reach the same answer from the rows they already have, and a
 * re-run of the report next month reproduces it exactly. The number is hashed
 * with the test's start as salt: a new test reshuffles who is in which group.
 *
 * Pure: no clock, no I/O (packages/domain's rule).
 */

export type ChatArm = "BOT" | "STAFF" | "OVERFLOW";

export interface AbConfig {
  /** When the test began; chats whose first message is earlier are outside it. */
  readonly start: Date;
  /** When it was stopped; null while it runs. */
  readonly end: Date | null;
  /** Share of new chats offered to the bot, 0–100. */
  readonly pct: number;
  /** At most this many BOT chats per Jakarta day. 0 means no cap. */
  readonly cap: number;
}

export const AB_KEYS = {
  start: "chatbot.ab.start",
  end: "chatbot.ab.end",
  pct: "chatbot.ab.pct",
  cap: "chatbot.ab.cap",
} as const;

export const AB_DEFAULT_PCT = 25;
export const AB_DEFAULT_CAP = 10;

const JAKARTA_OFFSET_MS = 7 * 60 * 60_000;

function parseDate(v: string | undefined): Date | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function parseWhole(
  v: string | undefined,
  fallback: number,
  max: number,
): number {
  const n = v === undefined || v.trim() === "" ? NaN : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(0, Math.floor(n)));
}

/**
 * Read the four settings. No start means no test has ever run: null.
 * A missing or unreadable share or cap falls back to the owner's 25 / 10.
 */
export function parseAbConfig(
  values: Readonly<Record<string, string | undefined>>,
): AbConfig | null {
  const start = parseDate(values[AB_KEYS.start]);
  if (!start) return null;
  const end = parseDate(values[AB_KEYS.end]);
  return {
    start,
    end: end && end > start ? end : null,
    pct: parseWhole(values[AB_KEYS.pct], AB_DEFAULT_PCT, 100),
    cap: parseWhole(values[AB_KEYS.cap], AB_DEFAULT_CAP, 10_000),
  };
}

/** Is the test running at `now`? */
export function abRunning(cfg: AbConfig | null, now: Date): boolean {
  return !!cfg && cfg.start <= now && (!cfg.end || cfg.end > now);
}

/** Did a chat first written at `firstAt` start inside the test's window? */
export function inAbWindow(cfg: AbConfig, firstAt: Date): boolean {
  return firstAt >= cfg.start && (!cfg.end || firstAt < cfg.end);
}

/** The Jakarta calendar day of an instant, as YYYY-MM-DD (UTC+7, no DST). */
export function abDay(at: Date): string {
  return new Date(at.getTime() + JAKARTA_OFFSET_MS).toISOString().slice(0, 10);
}

/** 0–99, stable for a number within one test (FNV-1a, 32-bit). */
export function abBucket(from: string, salt: string): number {
  let h = 0x811c9dc5;
  const s = `${salt}|${from}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % 100;
}

export interface NewThread {
  readonly from: string;
  /** The thread's first inbound message, ever. */
  readonly firstAt: Date;
}

/**
 * The group of every thread that started inside the test window. Threads
 * outside it are left out of the map: the bot treats them as it always has.
 *
 * The cap is applied per Jakarta day in order of first message (ties by
 * number), counting only chats picked for the bot — so the 11th picked chat
 * of a day is OVERFLOW whatever else happened that day.
 */
export function assignArms(
  threads: readonly NewThread[],
  cfg: AbConfig,
): Map<string, ChatArm> {
  const salt = cfg.start.toISOString();
  const ordered = threads
    .filter((t) => inAbWindow(cfg, t.firstAt))
    .slice()
    .sort(
      (a, b) =>
        a.firstAt.getTime() - b.firstAt.getTime() ||
        (a.from < b.from ? -1 : a.from > b.from ? 1 : 0),
    );
  const usedToday = new Map<string, number>();
  const arms = new Map<string, ChatArm>();
  for (const t of ordered) {
    if (arms.has(t.from)) continue; // a number listed twice keeps its first answer
    if (abBucket(t.from, salt) >= cfg.pct) {
      arms.set(t.from, "STAFF");
      continue;
    }
    const day = abDay(t.firstAt);
    const used = usedToday.get(day) ?? 0;
    if (cfg.cap > 0 && used >= cfg.cap) {
      arms.set(t.from, "OVERFLOW");
      continue;
    }
    usedToday.set(day, used + 1);
    arms.set(t.from, "BOT");
  }
  return arms;
}

/**
 * How long a BOT-group chat stays the bot's after the test is stopped, counted
 * from its first message, so a customer is not dropped mid-conversation.
 */
export const BOT_GROUP_GRACE_DAYS = 14;

const DAY_MS = 24 * 60 * 60_000;

/**
 * Is this chat the bot's group right now? A BOT chat is, for as long as the
 * test runs, and once it is stopped until 14 days after its first message.
 */
export function botGroupActive(
  arm: ChatArm | undefined,
  firstAt: Date | undefined,
  running: boolean,
  now: Date,
): boolean {
  if (arm !== "BOT") return false;
  if (running) return true;
  return (
    !!firstAt &&
    now.getTime() - firstAt.getTime() < BOT_GROUP_GRACE_DAYS * DAY_MS
  );
}

/**
 * Has the bot been switched off for this chat? `m` is its `WaThreadMemory`,
 * null when there is none. In a BOT-group chat only a person's switch-off
 * counts: `autoReply` false with nobody named on it is not one.
 */
export function botSwitchedOff(
  m: { autoReply: boolean; autoReplyById: string | null } | null,
  inBotGroup: boolean,
): boolean {
  if (!m || m.autoReply) return false;
  return !inBotGroup || m.autoReplyById !== null;
}
