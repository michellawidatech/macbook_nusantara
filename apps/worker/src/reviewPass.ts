/**
 * The chatbot audit's nightly review (2026-11-18,
 * docs/superpowers/specs/2026-11-18-chatbot-audit-design.md; moved to the
 * evening and given a checker and a report on 2027-01-01,
 * docs/superpowers/specs/2027-01-01-ab-readiness-nightly-review-design.md §5).
 *
 * From 19:00 WIB until it is done (or 05:00), a few chats a tick, an AI
 * reviewer (the model picked on /audit — Sonnet 5.5 unless somebody chose
 * another, reviewModel.ts — on the shop's own token) reads every WhatsApp chat
 * with bot replies it has not read yet and writes what it flags. Nothing it
 * does reaches a customer: it only reads the chat tables and writes the
 * `ChatReview*` tables, as nusantara_agent.
 *
 * Three readers, each seeing only what it is given:
 * 1. the REVIEWER flags the bot's replies (BAD / IMPROVE) and marks a few
 *    GOOD ones — praise, which no count, no checker and no alert reads;
 * 2. every BAD / IMPROVE flag is checked: a flagged price the bot's own
 *    lookup showed in that turn is settled by code (`figureBackedByLookup`),
 *    the rest go to one CHECKER call told to find where the reviewer is
 *    wrong. Only flags not rejected count;
 * 3. when no chat is left, one REPORTER call over the confirmed flags and the
 *    good marks writes the night's report and its proposals.
 *
 * The live bot comes first: a chat with a customer line waiting or a thread
 * under lease is skipped and read on a later tick; the rest of the night goes
 * on. When only such chats are left, the report is written without them once
 * the run is `REVIEW_LIVE_GRACE_MS` old (at once when asked for by hand), and
 * they wait for the next night — their cursor never moves. A run the window
 * closed on (paused past 05:00, say) is reported and finished on the next
 * tick, whatever the hour. A 429 or an overload pauses the run for ten minutes (the reporter's
 * too); a token that cannot use the model fails it, and no other model is
 * tried behind anybody's back.
 *
 * Network is never inside a transaction: the model calls come first, and
 * each chat's thread row, its flags with their verdicts and the run's totals
 * are one write after; the report, its items and the `recurred` answers are
 * another.
 */

import {
  CHECK_SCHEMA,
  REPORT_SCHEMA,
  REVIEW_MAX_TOKENS,
  REVIEW_SCHEMA,
  anthropicClient,
  buildCheckPrompt,
  buildReportPrompt,
  buildReviewPrompt,
  costMicros,
  figureBackedByLookup,
  guardClient,
  hasCredential,
  isRetryableModelError,
  loadReviewModel,
  loadTesters,
  pendingReviewRequest,
  modelErrorReason,
  readCheck,
  readReport,
  readReview,
  reviewEffort,
  reviewModelOf,
  usageOf,
  type AgentClient,
  type AnthropicEnv,
  type CheckVerdictCode,
  type ReviewFlagDraft,
  type ReviewLine,
  type ReviewUnit,
} from "@nusantara/agent";
import { formatRupiah } from "@nusantara/domain";
import { CHATBOT_STORE, type PrismaClient } from "@nusantara/db";
import type { Logger } from "@nusantara/logging";

/** The units a reviewed chat named are Gading Serpong's (2026-12-04). */
const GS = { storeId: CHATBOT_STORE } as const;

/** The window, in Jakarta hours: from `startHour` to `endHour` the next morning. */
export const REVIEW_WINDOW = { startHour: 19, endHour: 5 } as const;
/** How far back a thread never reviewed is read. */
export const REVIEW_BACKFILL_DAYS = 30;
/** At most this many chats a night. */
export const REVIEW_NIGHTLY_CAP = 300;
/**
 * Chats per tick, so a tick never holds a customer's reply for long — and the
 * loop skips the review's tick altogether while a customer line or a due send
 * is waiting (`customerWorkWaiting`, loop.ts).
 */
export const REVIEW_PER_TICK = 1;
/** A 429 or an overload waits this long before the next call. */
export const REVIEW_PAUSE_MS = 10 * 60_000;
/** A window longer than this many answered lines is read in parts. */
export const REVIEW_MAX_LINES = 200;
/** One review call's limit — a long chat thinks for a while. */
export const REVIEW_CALL_TIMEOUT_MS = 120_000;
/**
 * The reporter's limit: one call over up to `REPORT_MAX_FLAGS` findings with
 * `REPORT_MAX_TOKENS` of room takes longer than a chat's review, and timing it
 * out at the chat limit spent the night's attempts on a call that would have
 * answered.
 */
export const REPORT_CALL_TIMEOUT_MS = 300_000;
/** Only live chats left this long after the run started: report without them. */
export const REVIEW_LIVE_GRACE_MS = 30 * 60_000;
/** A run this long past its deadline is given up, report or no report. */
export const STALE_GIVE_UP_MS = 12 * 3_600_000;
/** A report is tried this many times in all, a tick (or a pause) apart. */
export const REPORT_ATTEMPTS = 3;
/** The report's room: thinking plus every item and proposal. */
export const REPORT_MAX_TOKENS = 16_000;
/** At most this many findings go to the reporter, the worst first. */
export const REPORT_MAX_FLAGS = 600;
/** The checker's model; absent means the reviewer's (`chatbot.reviewModel`). */
export const CHECK_MODEL_SETTING_KEY = "chatbot.checkModel";
/** What the code check writes on a flag the bot's own lookup disproves. */
export const CODE_CHECK_REASON =
  "The figure was the POS price shown at the time.";

export interface ReviewDeps {
  readonly db: PrismaClient;
  readonly logger: Logger;
  readonly anthropic: AnthropicEnv;
  /** A scripted client in tests; the shop's token otherwise. */
  readonly client?: AgentClient | null;
  /** The reporter's client in tests; defaults to `client` when that is given. */
  readonly reportClient?: AgentClient | null;
  readonly now?: () => Date;
  /** The CLI's run: any hour, and a fresh run if tonight's has ended. */
  readonly ignoreWindow?: boolean;
  readonly backfillDays?: number;
  readonly maxChats?: number;
  readonly nightlyCap?: number;
}

export type ReviewPassStatus =
  | "outside"
  | "ended"
  | "busy"
  | "paused"
  | "working"
  | "done"
  | "stopped"
  | "failed";

export interface ReviewPassResult {
  readonly status: ReviewPassStatus;
  readonly reviewed: number;
  /** Faults written this tick that the check did not reject. */
  readonly flags: number;
  readonly runId?: string;
}

const HOUR = 3_600_000;

/** The hour of the day in Jakarta (UTC+7, no daylight saving). */
const jakartaHour = (d: Date) => (d.getUTCHours() + 7) % 24;

/** The latest 19:00 WIB at or before `d`. */
export function nightStart(d: Date): Date {
  const local = new Date(d.getTime() + 7 * HOUR);
  const day = Date.UTC(
    local.getUTCFullYear(),
    local.getUTCMonth(),
    local.getUTCDate(),
  );
  const start = day + (REVIEW_WINDOW.startHour - 7) * HOUR;
  return new Date(start > d.getTime() ? start - 24 * HOUR : start);
}

export function inReviewWindow(d: Date): boolean {
  const h = jakartaHour(d);
  return h >= REVIEW_WINDOW.startHour || h < REVIEW_WINDOW.endHour;
}

/** Until when a run waits after a 429 or an overload (this process only). */
const pausedUntil = new Map<string, number>();
/** Unreadable reporter answers so far, per run (this process only). */
const reportMisses = new Map<string, number>();

/**
 * The two guarded clients over one base: `call` for a chat's review and
 * check (`REVIEW_CALL_TIMEOUT_MS`), `report` for the reporter
 * (`REPORT_CALL_TIMEOUT_MS`). `guard` is injectable for a test.
 */
export function reviewClients(
  base: AgentClient,
  guard: typeof guardClient = guardClient,
): { call: AgentClient; report: AgentClient } {
  return {
    call: guard(base, { timeoutMs: REVIEW_CALL_TIMEOUT_MS, retries: 1 }),
    report: guard(base, { timeoutMs: REPORT_CALL_TIMEOUT_MS, retries: 1 }),
  };
}

/** The guarded clients, built once per credential. */
const clients = new WeakMap<
  AnthropicEnv,
  { call: AgentClient; report: AgentClient } | null
>();
function clientsFor(
  env: AnthropicEnv,
): { call: AgentClient; report: AgentClient } | null {
  if (!clients.has(env)) {
    const base = hasCredential(env) ? anthropicClient(env) : null;
    clients.set(env, base ? reviewClients(base) : null);
  }
  return clients.get(env) ?? null;
}

const statusOf = (err: unknown): number | undefined => {
  const s = (err as { status?: unknown } | null)?.status;
  return typeof s === "number" ? s : undefined;
};

type Verdict =
  | { readonly kind: "fail"; readonly reason: string }
  | { readonly kind: "pause"; readonly reason: string }
  | { readonly kind: "stop"; readonly reason: string };

/** What a refused call means for the night: fail it, pause it, or stop it. */
function verdictOf(err: unknown, firstCall: boolean, model: string): Verdict {
  const code = statusOf(err);
  const why = modelErrorReason(err);
  if (code === 401 || code === 403 || code === 404)
    return {
      kind: "fail",
      reason: `The Anthropic token was refused for ${model} (${code}). Pick another reviewer model on the audit page.`,
    };
  if (code === 429 && firstCall)
    return {
      kind: "fail",
      reason: `The Anthropic token was refused for ${model} on its first call (429) — it may not be allowed this model, or its limit is used up. Pick another reviewer model on the audit page.`,
    };
  if (isRetryableModelError(err))
    return {
      kind: "pause",
      reason: `The model was rate limited or overloaded (${why}); the review waits ten minutes and carries on.`,
    };
  return {
    kind: "stop",
    reason: `The reviewer could not reach the model (${why}); the rest waits for the next night.`,
  };
}

async function finish(
  db: PrismaClient,
  runId: string,
  status: "DONE" | "STOPPED" | "FAILED",
  at: Date,
  reason: string | null,
) {
  await db.chatReviewRun.update({
    where: { id: runId },
    data: { status, finishedAt: at, reason },
  });
  pausedUntil.delete(runId);
  reportMisses.delete(runId);
}

interface Answer {
  readonly text: string;
  readonly refused: boolean;
  readonly usage: ReturnType<typeof usageOf>;
}

/** One structured call. Throws what the client throws. */
async function ask(
  client: AgentClient,
  model: string,
  prompt: { system: string; user: string },
  schema: unknown,
  maxTokens: number,
): Promise<Answer> {
  const t0 = Date.now();
  const response = await client.messages.create({
    model,
    max_tokens: maxTokens,
    system: [
      {
        type: "text",
        text: prompt.system,
        cache_control: { type: "ephemeral" },
      },
    ],
    messages: [{ role: "user", content: prompt.user }],
    output_config: {
      ...reviewEffort(model),
      format: {
        type: "json_schema",
        schema: schema as Record<string, unknown>,
      },
    },
  });
  return {
    text: response.content
      .map((b) => (b.type === "text" ? b.text : ""))
      .join(""),
    refused: (response as { stop_reason?: string }).stop_reason === "refusal",
    usage: usageOf(model, Date.now() - t0, response.usage),
  };
}

/** What a set of calls adds to the run's totals. */
function totals(usages: ReadonlyArray<Answer["usage"]>) {
  let input = 0;
  let output = 0;
  let cost = 0n;
  for (const u of usages) {
    input += u.inputTokens + u.cachedTokens + u.cacheWriteTokens;
    output += u.outputTokens;
    cost += BigInt(costMicros(u));
  }
  return {
    inputTokens: { increment: input },
    outputTokens: { increment: output },
    costMicros: { increment: cost },
  };
}

/** The checker's model: `chatbot.checkModel`, else the reviewer's choice. */
async function loadCheckModel(db: PrismaClient): Promise<string> {
  const row = await db.appSetting.findUnique({
    where: { key: CHECK_MODEL_SETTING_KEY },
    select: { value: true },
  });
  return reviewModelOf(row?.value) ?? (await loadReviewModel(db));
}

/**
 * Threads with bot replies the reviewer has not read, oldest first — less
 * the ones the live bot is busy with (a customer line waiting, or a lease),
 * which are counted in `live` and come back on a later tick.
 */
async function candidates(
  db: PrismaClient,
  since: Date,
  until: Date,
): Promise<{
  todo: Array<{ from: string; cursor: Date | null }>;
  live: number;
}> {
  const answered = await db.waMessage.groupBy({
    by: ["from"],
    where: {
      direction: "IN",
      answeredByAgent: true,
      answeredAt: { gte: since, lte: until },
      NOT: { from: { startsWith: "ig:" } },
    },
    _max: { answeredAt: true },
  });
  if (answered.length === 0) return { todo: [], live: 0 };
  const reviewed = await db.chatReviewThread.groupBy({
    by: ["from"],
    where: { from: { in: answered.map((a) => a.from) } },
    _max: { reviewedTo: true },
  });
  const cursor = new Map(reviewed.map((r) => [r.from, r._max.reviewedTo]));
  const pending = answered.filter((a) => {
    const c = cursor.get(a.from);
    return a._max.answeredAt && (!c || a._max.answeredAt > c);
  });
  if (pending.length === 0) return { todo: [], live: 0 };
  const froms = pending.map((a) => a.from);
  const [waiting, leased] = await Promise.all([
    db.waMessage.findMany({
      where: { from: { in: froms }, direction: "IN", status: "BARU" },
      select: { from: true },
      distinct: ["from"],
    }),
    db.waThreadMemory.findMany({
      where: { from: { in: froms }, leaseUntil: { gt: until } },
      select: { from: true },
    }),
  ]);
  const busy = new Set([...waiting, ...leased].map((r) => r.from));
  const todo = pending
    .filter((a) => !busy.has(a.from))
    .sort(
      (a, b) =>
        (a._max.answeredAt?.getTime() ?? 0) -
        (b._max.answeredAt?.getTime() ?? 0),
    )
    .map((a) => ({ from: a.from, cursor: cursor.get(a.from) ?? null }));
  return { todo, live: pending.length - todo.length };
}

const BATTERY_KEYS = ["baterai", "siklus", "kapasitas"];

/** The units the window's bot replies named, as their records read now. */
async function unitsNamed(
  db: PrismaClient,
  serials: readonly string[],
): Promise<ReviewUnit[]> {
  if (serials.length === 0) return [];
  const rows = await db.unit.findMany({
    where: { ...GS, serial: { in: [...new Set(serials)] } },
    select: {
      serial: true,
      grade: true,
      price: true,
      status: true,
      description: true,
      sku: { select: { name: true, variantLabel: true } },
      attributes: {
        where: { attribute: { key: { in: BATTERY_KEYS } } },
        select: { value: true, attribute: { select: { key: true } } },
      },
    },
  });
  return rows.map((u) => {
    const attr = (k: string) =>
      u.attributes.find((a) => a.attribute.key === k)?.value;
    const battery = attr("baterai")
      ? `${attr("baterai")}%`
      : attr("siklus")
        ? `${attr("siklus")} cycles`
        : null;
    return {
      serial: u.serial,
      label: [u.sku.name, u.sku.variantLabel].filter(Boolean).join(" "),
      grade: u.grade,
      price: u.price !== null && u.price > 0n ? formatRupiah(u.price) : null,
      status: u.status,
      battery,
      condition: u.description,
    };
  });
}

const serialsOf = (entities: unknown): string[] => {
  const units = (entities as { units?: unknown } | null)?.units;
  return Array.isArray(units)
    ? units.filter((s): s is string => typeof s === "string")
    : [];
};

/** Each serial's own sell price — what the bot quotes (`askingPrice`). */
async function pricesOf(
  db: PrismaClient,
  serials: readonly string[],
): Promise<Map<string, bigint>> {
  if (serials.length === 0) return new Map();
  const rows = await db.unit.findMany({
    where: { ...GS, serial: { in: [...new Set(serials)] } },
    select: { serial: true, price: true },
  });
  return new Map(
    rows.flatMap((u) =>
      u.price !== null && u.price > 0n ? [[u.serial, u.price] as const] : [],
    ),
  );
}

const isFault = (f: ReviewFlagDraft) => f.severity !== "GOOD";

/*
 * Words that name a unit or a spec: a line or model (Air, Pro, mini, iMac…),
 * a chip (M1–M4, i3–i9), a screen size, RAM/SSD (8/256, 16GB, 1TB, "SSD
 * 256", "RAM 8"), the battery (baterai, batere, BH), or a percentage. A quote with any of them is about more than a
 * price, and the code check leaves it to the checker.
 */
const UNIT_OR_SPEC = new RegExp(
  [
    String.raw`\b(?:macbook|air|pro|max|mini|imac|ipad|studio|ultra)\b`,
    String.raw`\bm[1-4]\b`,
    String.raw`\bi[3579]\b`,
    String.raw`\b\d{2}(?:[.,]\d)?\s*(?:"|''|inch|inci)`,
    String.raw`\b\d{1,3}\s*\/\s*\d{3,4}\b`,
    String.raw`\b\d+\s*(?:gb|tb)\b`,
    String.raw`\bbat(?:erai|rai|re|ere|tery)\b`,
    String.raw`\b(?:bh|ssd|ram)\b`,
    String.raw`%`,
  ].join("|"),
  "i",
);

export function namesUnitOrSpec(quote: string): boolean {
  return UNIT_OR_SPEC.test(quote);
}

type Check = { verdict: CheckVerdictCode; reason: string };

const SEVERITY_RANK: Record<string, number> = { BAD: 0, IMPROVE: 1, GOOD: 2 };

type ReportOutcome =
  | { readonly kind: "written" }
  | { readonly kind: "unreadable" }
  | { readonly kind: "error"; readonly err: unknown };

/**
 * The reporter: one call over the run's confirmed flags and good marks, the
 * knowledge base with its K handles, and the earlier changes in place whose
 * recurrence nobody has judged; then the report, its items with their chats
 * and the `recurred` answers in one write. A flag the checker never answered
 * counts as confirmed.
 */
async function writeReport(
  db: PrismaClient,
  client: AgentClient,
  runId: string,
  model: string,
  at: () => Date,
): Promise<ReportOutcome> {
  const flags = (
    await db.chatReviewFlag.findMany({
      where: {
        thread: { runId },
        dismissedAt: null,
        OR: [
          { severity: "GOOD" },
          { checkVerdict: null },
          { checkVerdict: "CONFIRMED" },
        ],
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        messageId: true,
        category: true,
        severity: true,
        quote: true,
        suggestion: true,
        thread: { select: { from: true } },
      },
    })
  )
    .map((f, i) => ({ f, i }))
    .sort(
      (a, b) =>
        (SEVERITY_RANK[a.f.severity] ?? 3) -
          (SEVERITY_RANK[b.f.severity] ?? 3) || a.i - b.i,
    )
    .slice(0, REPORT_MAX_FLAGS)
    .map(({ f }) => ({
      from: f.thread.from,
      messageId: f.messageId,
      category: f.category,
      severity: f.severity,
      quote: f.quote,
      suggestion: f.suggestion,
    }));
  const knowledgeRows = await db.agentKnowledge.findMany({
    where: { active: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, question: true, answer: true },
  });
  const knowledge = knowledgeRows.map((k, i) => ({
    handle: `K${i + 1}`,
    id: k.id,
    question: k.question,
    answer: k.answer,
  }));
  // A KB answer counts from when it was applied; a rule or POS item only
  // once somebody marked it done (spec §5).
  const earlier = await db.chatReviewItem.findMany({
    where: {
      recurred: null,
      proposalKind: { not: null },
      report: { runId: { not: runId } },
      OR: [{ proposalKind: "KB", status: "APPLIED" }, { status: "DONE" }],
    },
    orderBy: [{ decidedAt: "asc" }, { id: "asc" }],
    select: { id: true, proposalKind: true, text: true },
  });
  const prompt = buildReportPrompt({
    flags,
    knowledge,
    earlierItems: earlier.flatMap((e) =>
      e.proposalKind ? [{ id: e.id, kind: e.proposalKind, text: e.text }] : [],
    ),
  });

  let answer: Answer;
  try {
    answer = await ask(client, model, prompt, REPORT_SCHEMA, REPORT_MAX_TOKENS);
  } catch (err) {
    return { kind: "error", err };
  }
  const parsed = answer.refused
    ? null
    : readReport(
        answer.text,
        prompt.chats,
        new Map(knowledge.map((k) => [k.handle, k.id])),
      );
  if (!parsed) {
    await db.chatReviewRun.update({
      where: { id: runId },
      data: totals([answer.usage]),
    });
    return { kind: "unreadable" };
  }
  const sent = new Set(earlier.map((e) => e.id));
  const recurred = new Map<string, boolean>();
  for (const r of parsed.recurred)
    if (sent.has(r.itemId) && !recurred.has(r.itemId))
      recurred.set(r.itemId, r.recurred);

  const writtenAt = at();
  await db.$transaction(async (tx) => {
    await tx.chatReviewReport.create({
      data: {
        runId,
        insights: parsed.insights,
        wentWell: parsed.wentWell,
        wentWrong: parsed.wentWrong,
        createdAt: writtenAt,
        items: {
          create: parsed.items.map((item, i) => ({
            sortOrder: i,
            kind: item.kind,
            proposalKind: item.proposalKind,
            text: item.text,
            question: item.question,
            answer: item.answer,
            knowledgeId: item.knowledgeId,
            threads: {
              create: item.threads.map((t) => ({
                from: t.from,
                messageId: t.messageId,
              })),
            },
          })),
        },
      },
    });
    for (const [id, value] of recurred)
      await tx.chatReviewItem.update({
        where: { id },
        data: { recurred: value },
      });
    await tx.chatReviewRun.update({
      where: { id: runId },
      data: totals([answer.usage]),
    });
  });
  return { kind: "written" };
}

const idle = (status: ReviewPassStatus, runId?: string): ReviewPassResult => ({
  status,
  reviewed: 0,
  flags: 0,
  ...(runId ? { runId } : {}),
});

function pauseRun(logger: Logger, runId: string, at: Date, reason: string) {
  pausedUntil.set(runId, at.getTime() + REVIEW_PAUSE_MS);
  logger.warn(
    { evt: "worker.review.paused", ctx: { runId, reason } },
    "the chatbot review pauses for ten minutes",
  );
}

/**
 * When a RUNNING run is past saving: 05:00 WIB after the night it started
 * in, or — a "Run now" started in the day — the 19:00 after it.
 */
export function runDeadline(startedAt: Date): Date {
  const night = nightStart(startedAt).getTime();
  return new Date(
    inReviewWindow(startedAt)
      ? night + (24 - REVIEW_WINDOW.startHour + REVIEW_WINDOW.endHour) * HOUR
      : night + 24 * HOUR,
  );
}

/**
 * The end of a run: its report, when it read any chat and has none yet,
 * then DONE. A retryable reporter error pauses it; an unreadable answer is
 * asked again on the next ticks, `REPORT_ATTEMPTS` in all.
 *
 * A STALE run (its window closed) counts every failure — unreadable,
 * retryable, timed out, or a write that threw — against the same
 * `REPORT_ATTEMPTS`, and on the last one is finished DONE without a report;
 * then `null` is returned, meaning "carry on with tonight's review".
 */
async function closeRun(
  deps: ReviewDeps,
  client: AgentClient,
  run: { id: string; model: string; chats: number; flags: number },
  reasons: string[],
  opts: { stale?: boolean } = {},
): Promise<ReviewPassResult | null> {
  const { db, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const runId = run.id;
  /** One more failed report; true when that was the last allowed. */
  const missed = (why: string): boolean => {
    const misses = (reportMisses.get(runId) ?? 0) + 1;
    reportMisses.set(runId, misses);
    logger.warn(
      {
        evt: "worker.review.report_failed",
        ctx: { runId, attempt: misses, of: REPORT_ATTEMPTS, why },
      },
      misses < REPORT_ATTEMPTS
        ? "the night's report could not be written — trying again on a later tick"
        : "the night's report could not be written — the run ends without one",
    );
    return misses >= REPORT_ATTEMPTS;
  };
  const giveUp = async (why: string) => {
    await finish(
      db,
      runId,
      "DONE",
      now(),
      [
        ...reasons,
        `No report was written after ${REPORT_ATTEMPTS} attempts (${why}).`,
      ].join(" "),
    );
    return null;
  };
  if (
    run.chats > 0 &&
    !(await db.chatReviewReport.findUnique({
      where: { runId },
      select: { id: true },
    }))
  ) {
    let outcome: ReportOutcome;
    try {
      outcome = await writeReport(db, client, runId, run.model, now);
    } catch (err) {
      if (!opts.stale) throw err;
      const why = err instanceof Error ? err.message : String(err);
      return missed(`write: ${why}`)
        ? giveUp("the write failed")
        : idle("working", runId);
    }
    if (outcome.kind === "error") {
      const v = verdictOf(outcome.err, false, run.model);
      const why = modelErrorReason(outcome.err);
      if (v.kind === "pause") {
        if (opts.stale && missed(why)) return giveUp(why);
        pauseRun(logger, runId, now(), why);
        return idle("paused", runId);
      }
      const status = v.kind === "fail" ? "FAILED" : "STOPPED";
      await finish(
        db,
        runId,
        status,
        now(),
        [...reasons, `${v.reason} The night's report was not written.`].join(
          " ",
        ),
      );
      logger.warn(
        {
          evt:
            status === "FAILED"
              ? "worker.review.failed"
              : "worker.review.stopped",
          ctx: { runId, reason: why, report: true },
        },
        v.reason,
      );
      return idle(status === "FAILED" ? "failed" : "stopped", runId);
    }
    if (outcome.kind === "unreadable") {
      if (!missed("unreadable")) return idle("working", runId);
      if (opts.stale) return giveUp("the answer could not be read");
      reasons.push(
        "The reporter's answer could not be read; no report was written.",
      );
    }
  }
  await finish(
    db,
    runId,
    "DONE",
    now(),
    reasons.length ? reasons.join(" ") : null,
  );
  logger.info(
    {
      evt: "worker.review.done",
      ctx: { runId, chats: run.chats, flags: run.flags },
    },
    "the chatbot review finished",
  );
  return idle("done", runId);
}

/**
 * A run the window closed on. Given up (DONE, no report) once it is
 * `STALE_GIVE_UP_MS` past its deadline; skipped while paused; otherwise its
 * report is tried. `null` means "carry on with tonight's review" — a stale
 * run never holds up a night for longer than the one tick that tries it.
 */
async function handleStale(
  deps: ReviewDeps,
  client: AgentClient | null,
  stale: {
    id: string;
    model: string;
    chats: number;
    flags: number;
    startedAt: Date;
  },
  at: Date,
): Promise<ReviewPassResult | null> {
  const { db, logger } = deps;
  const reason = "The review window closed before it finished.";
  if (
    at.getTime() >=
    runDeadline(stale.startedAt).getTime() + STALE_GIVE_UP_MS
  ) {
    await finish(
      db,
      stale.id,
      "DONE",
      at,
      `${reason} No report was written: it was given up 12 hours after the window closed.`,
    );
    logger.warn(
      { evt: "worker.review.stale_given_up", ctx: { runId: stale.id } },
      "a review the window closed on was given up",
    );
    return null;
  }
  const until = pausedUntil.get(stale.id);
  if (until !== undefined && at.getTime() < until) return null;
  pausedUntil.delete(stale.id);
  if (!client) {
    await finish(
      db,
      stale.id,
      "FAILED",
      at,
      "The worker has no Anthropic credential.",
    );
    return null;
  }
  logger.info(
    { evt: "worker.review.stale", ctx: { runId: stale.id } },
    "a review the window closed on is being finished",
  );
  return closeRun(deps, client, stale, [reason], { stale: true });
}

export async function reviewPass(deps: ReviewDeps): Promise<ReviewPassResult> {
  const { db, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const at = now();
  const built =
    deps.client === undefined ? clientsFor(deps.anthropic) : undefined;
  const client =
    deps.client === undefined ? (built?.call ?? null) : deps.client;
  // The reporter's client: its own longer limit (`REPORT_CALL_TIMEOUT_MS`).
  const reporter =
    deps.reportClient !== undefined
      ? deps.reportClient
      : deps.client === undefined
        ? (built?.report ?? null)
        : deps.client;

  // A run the window closed on — paused past 05:00, or waiting on a chat
  // that never freed — still gets its report, at whatever hour: nothing
  // else ever finds it again (the next night opens its own run, and its
  // chats are behind the cursor).
  const stale = (
    await db.chatReviewRun.findMany({
      where: { status: "RUNNING" },
      orderBy: { startedAt: "asc" },
      select: {
        id: true,
        model: true,
        chats: true,
        flags: true,
        startedAt: true,
      },
    })
  ).filter((r) => at >= runDeadline(r.startedAt));
  for (const r of stale) {
    const result = await handleStale(deps, reporter, r, at);
    if (result) return result;
  }
  const staleIds = new Set(stale.map((r) => r.id));

  if (!deps.ignoreWindow && !inReviewWindow(at)) return idle("outside");

  // Tonight's run: carried on while RUNNING; once ended, nothing more tonight
  // (the CLI may start another).
  const since = deps.ignoreWindow
    ? new Date(at.getTime() - 12 * HOUR)
    : nightStart(at);
  let run = await db.chatReviewRun.findFirst({
    where: { startedAt: { gte: since } },
    orderBy: { startedAt: "desc" },
  });
  if (run && run.status !== "RUNNING") {
    if (!deps.ignoreWindow) return idle("ended", run.id);
    run = null;
  }
  // A stale run found here ("Run now" reaches back twelve hours) is the
  // stale branch's, never tonight's.
  if (run && staleIds.has(run.id)) run = null;
  // A run keeps the model it started with; a new one takes the choice made
  // on /audit (reviewModel.ts), Sonnet 5.5 when nobody chose.
  const model = run ? run.model : await loadReviewModel(db);
  if (!run) {
    run = await db.chatReviewRun.create({
      data: {
        startedAt: at,
        model,
        status: client ? "RUNNING" : "FAILED",
        ...(client
          ? {}
          : {
              finishedAt: at,
              reason: "The worker has no Anthropic credential.",
            }),
      },
    });
    logger.info(
      { evt: "worker.review.run_started", ctx: { runId: run.id } },
      "the chatbot review started",
    );
    if (!client) return idle("failed", run.id);
  }
  if (!client) {
    await finish(
      db,
      run.id,
      "FAILED",
      at,
      "The worker has no Anthropic credential.",
    );
    return idle("failed", run.id);
  }
  const runId = run.id;

  const until = pausedUntil.get(runId);
  if (until !== undefined && at.getTime() < until) return idle("paused", runId);
  pausedUntil.delete(runId);
  const pause = (reason: string) => pauseRun(logger, runId, now(), reason);

  const cap = deps.nightlyCap ?? REVIEW_NIGHTLY_CAP;
  const backfill = new Date(
    at.getTime() - (deps.backfillDays ?? REVIEW_BACKFILL_DAYS) * 86_400_000,
  );
  const capped = run.chats >= cap;
  const { todo, live } = capped
    ? { todo: [], live: 0 }
    : await candidates(db, backfill, at);

  if (todo.length === 0) {
    // Only live chats left: they wait, but not for ever. After the grace (at
    // once for "Run now" and the CLI) the report is written without them;
    // nothing is written for them, so their cursor stays where it was and
    // the next night reads them.
    if (
      live > 0 &&
      !deps.ignoreWindow &&
      at.getTime() - run.startedAt.getTime() < REVIEW_LIVE_GRACE_MS
    )
      return idle("busy", runId);
    const reasons: string[] = [];
    if (capped) reasons.push(`Reached the nightly limit of ${cap} chats.`);
    if (live > 0)
      reasons.push(
        `${live} chat(s) a customer was still in wait for the next review.`,
      );
    // Only a stale close answers null; tonight's always has a status.
    return (
      (await closeRun(deps, reporter ?? client, run, reasons)) ??
      idle("done", runId)
    );
  }

  const testers = new Set(await loadTesters(db).catch(() => [] as string[]));
  const perTick = Math.min(deps.maxChats ?? REVIEW_PER_TICK, cap - run.chats);
  let reviewed = 0;
  let flagged = 0;
  let firstCall = run.chats === 0;
  let checkModel: string | null = null;
  // A checker model the token refuses is not asked again this pass.
  let checkRefused = false;

  for (const { from, cursor } of todo.slice(0, perTick)) {
    const lower = cursor && cursor > backfill ? cursor : backfill;
    const rows = await db.waMessage.findMany({
      where: {
        from,
        direction: "IN",
        answeredAt: cursor ? { gt: lower, lte: at } : { gte: lower, lte: at },
      },
      orderBy: [{ answeredAt: "asc" }, { ts: "asc" }, { id: "asc" }],
      take: REVIEW_MAX_LINES,
      select: {
        id: true,
        text: true,
        msgType: true,
        ts: true,
        replyText: true,
        answeredAt: true,
        answeredByAgent: true,
        entities: true,
      },
    });
    if (rows.length === 0) continue;
    const reviewedFrom = rows[0]!.answeredAt!;
    const reviewedTo = rows[rows.length - 1]!.answeredAt!;

    const lines: ReviewLine[] = [];
    const serials: string[] = [];
    for (const r of rows) {
      lines.push({
        messageId: r.id,
        at: r.ts,
        who: "customer",
        text: r.text?.trim() || `[${r.msgType}]`,
      });
      if (r.replyText?.trim()) {
        lines.push({
          messageId: r.id,
          at: r.answeredAt ?? r.ts,
          who: r.answeredByAgent ? "bot" : "staff",
          text: r.replyText,
        });
        if (r.answeredByAgent) serials.push(...serialsOf(r.entities));
      }
    }
    const memory = cursor
      ? await db.waThreadMemory.findUnique({
          where: { from },
          select: { summary: true },
        })
      : null;
    const earlier = memory?.summary?.slice(0, 1_200) ?? null;
    const units = await unitsNamed(db, serials);
    const prompt = buildReviewPrompt({
      lines,
      units,
      earlier,
      tester: testers.has(from),
    });

    let review: Answer;
    try {
      review = await ask(
        client,
        model,
        prompt,
        REVIEW_SCHEMA,
        REVIEW_MAX_TOKENS,
      );
    } catch (err) {
      const v = verdictOf(err, firstCall, model);
      if (v.kind === "pause") {
        pause(modelErrorReason(err));
        return { status: "paused", reviewed, flags: flagged, runId };
      }
      await finish(
        db,
        runId,
        v.kind === "fail" ? "FAILED" : "STOPPED",
        now(),
        v.reason,
      );
      logger.warn(
        {
          evt:
            v.kind === "fail"
              ? "worker.review.failed"
              : "worker.review.stopped",
          ctx: { runId, reason: modelErrorReason(err) },
        },
        v.reason,
      );
      return {
        status: v.kind === "fail" ? "failed" : "stopped",
        reviewed,
        flags: flagged,
        runId,
      };
    }
    firstCall = false;
    const usages = [review.usage];
    const parsed = review.refused
      ? null
      : readReview(review.text, prompt.handles);
    const flags = parsed ?? [];
    if (parsed === null)
      logger.warn(
        {
          evt: "worker.review.unreadable",
          ctx: { runId, from, refused: review.refused },
        },
        "the reviewer's answer for one chat could not be read — it is recorded with no flags",
      );

    // The check. GOOD marks are praise and are never checked.
    const checks = new Map<number, Check>();
    const faults = flags.flatMap((f, i) => (isFault(f) ? [i] : []));
    let checkPause: unknown = null;
    if (faults.length > 0) {
      // A price the bot's own lookup showed in that turn is not wrong,
      // whatever the shelf says tonight — as long as the flagged words are
      // only that price. Words naming a unit or a spec ("Air M1 12,9jt" to a
      // customer who asked for an M2) may be wrong with the right price, so
      // they go to the checker, which sees the lookup's units and their
      // prices in `units` (every unit the window's bot replies named).
      const rowById = new Map(rows.map((r) => [r.id, r]));
      const priced = faults.flatMap((i) => {
        const row = rowById.get(flags[i]!.messageId);
        return flags[i]!.category === "WRONG_FACT" && row?.answeredByAgent
          ? [{ i, serials: serialsOf(row.entities) }]
          : [];
      });
      const prices = await pricesOf(
        db,
        priced.flatMap((p) => p.serials),
      );
      for (const p of priced) {
        const shown = p.serials.flatMap((s) => {
          const price = prices.get(s);
          return price === undefined ? [] : [{ price: String(price) }];
        });
        const quote = flags[p.i]!.quote;
        if (!namesUnitOrSpec(quote) && figureBackedByLookup(quote, shown))
          checks.set(p.i, { verdict: "REJECTED", reason: CODE_CHECK_REASON });
      }

      const toCheck = faults.filter((i) => !checks.has(i));
      if (toCheck.length > 0 && !checkRefused) {
        checkModel ??= await loadCheckModel(db);
        const ids = toCheck.map(String);
        const checkPrompt = buildCheckPrompt({
          ...(earlier ? { earlier } : {}),
          lines,
          units,
          flags: toCheck.map((i) => {
            const f = flags[i]!;
            return {
              id: String(i),
              category: f.category,
              severity: f.severity as "BAD" | "IMPROVE",
              quote: f.quote,
              suggestion: f.suggestion,
            };
          }),
        });
        try {
          const answer = await ask(
            client,
            checkModel,
            checkPrompt,
            CHECK_SCHEMA,
            REVIEW_MAX_TOKENS,
          );
          usages.push(answer.usage);
          const verdicts = answer.refused
            ? new Map<string, Check>()
            : readCheck(answer.text, ids);
          for (const [id, v] of verdicts) checks.set(Number(id), v);
          if (verdicts.size === 0)
            logger.warn(
              {
                evt: "worker.review.check_unreadable",
                ctx: { runId, from, refused: answer.refused },
              },
              "the checker's answer for one chat could not be read — its flags stay unchecked",
            );
        } catch (err) {
          // The reviewer's answer is kept either way: its flags go in
          // unchecked, and the report counts them as confirmed.
          logger.warn(
            {
              evt: "worker.review.check_failed",
              ctx: {
                runId,
                from,
                model: checkModel,
                reason: modelErrorReason(err),
              },
            },
            "the checker could not answer for one chat — its flags stay unchecked",
          );
          const v = verdictOf(err, false, checkModel);
          if (v.kind === "pause") checkPause = err;
          if (v.kind === "fail") checkRefused = true;
        }
      }
    }
    const counted = faults.filter(
      (i) => checks.get(i)?.verdict !== "REJECTED",
    ).length;

    const writtenAt = now();
    await db.$transaction(async (tx) => {
      await tx.chatReviewThread.create({
        data: {
          runId,
          from,
          reviewedFrom,
          reviewedTo,
          flagCount: counted,
          createdAt: writtenAt,
          flags: {
            create: flags.map((f, i) => {
              const check = checks.get(i);
              return {
                messageId: f.messageId,
                category: f.category,
                severity: f.severity,
                quote: f.quote,
                suggestion: f.suggestion,
                createdAt: writtenAt,
                ...(check
                  ? {
                      checkVerdict: check.verdict,
                      checkReason: check.reason,
                      checkedAt: writtenAt,
                    }
                  : {}),
              };
            }),
          },
        },
      });
      await tx.chatReviewRun.update({
        where: { id: runId },
        data: {
          chats: { increment: 1 },
          flags: { increment: counted },
          ...totals(usages),
        },
      });
    });
    reviewed += 1;
    flagged += counted;
    if (checkPause !== null) {
      pause(modelErrorReason(checkPause));
      return { status: "paused", reviewed, flags: flagged, runId };
    }
  }

  logger.info(
    {
      evt: "worker.review.progress",
      ctx: { runId, reviewed, flags: flagged },
    },
    "the chatbot review read some chats",
  );
  return { status: "working", reviewed, flags: flagged, runId };
}

/**
 * One tick of the review, as the worker loop runs it. A "Run the review
 * now" pressed on /audit (`pendingReviewRequest`) runs the pass outside the
 * night window, reading back the days asked for, until a run that started
 * after the request has ended; otherwise the pass keeps its night window.
 */
export async function reviewTick(deps: ReviewDeps): Promise<ReviewPassResult> {
  const req = await pendingReviewRequest(deps.db);
  return reviewPass(
    req ? { ...deps, ignoreWindow: true, backfillDays: req.days } : deps,
  );
}
