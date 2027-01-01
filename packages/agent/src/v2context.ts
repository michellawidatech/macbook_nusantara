/**
 * What chatbot v2 reads about a thread before a turn, and the two settings
 * that steer it — shared by the worker and the API's simulator so they
 * cannot disagree.
 */

import { readState, type ThreadState } from "./threadState.js";
import type { PrismaClient } from "@nusantara/db";
import { formatRupiah, realName } from "@nusantara/domain";
import type { AgentRole } from "./agents.js";
import { visibleProfile } from "./reset.js";
import { jakartaDate, jakartaTime } from "./tools.js";

/**
 * Which bot answers. `rules` — rules and templates first, AI only for what
 * they cannot answer (owner, 2026-10-15) — `v1`, the single AI agent, and
 * `v2`, the three AI agents.
 *
 * ## One agent, and nobody chooses (owner, 2026-10-21)
 *
 * *"Keep it a single agent on the chatbot and the user cannot choose /
 * determine the lead."* The pipeline is no longer a setting: the single agent
 * answers whenever there is a credential, and the rules answer without one —
 * so a missing key degrades the bot instead of switching it off. The lead
 * threshold is fixed for the same reason: a lead is what the bot's score
 * says, not a number somebody tunes. `chatbot.pipeline` and
 * `chatbot.leadThreshold` rows left by an earlier build are ignored. `v2`
 * (pipeline.ts) is dormant and still tested.
 */
export const PIPELINE_SETTING_KEY = "chatbot.pipeline";
/** From this score the bot offers a visit and the thread is a 🔥 lead. */
export const LEAD_THRESHOLD_SETTING_KEY = "chatbot.leadThreshold";
export const DEFAULT_LEAD_THRESHOLD = 60;

export type PipelineName = "rules" | "v1" | "v2";
export const PIPELINES: readonly PipelineName[] = ["rules", "v1", "v2"];

export interface ChatbotSettings {
  readonly pipeline: PipelineName;
  readonly leadThreshold: number;
}

/** What answers: the single agent with a credential, the rules without. */
export function chatbotSettings(hasCredential: boolean): ChatbotSettings {
  return {
    pipeline: hasCredential ? "v1" : "rules",
    leadThreshold: DEFAULT_LEAD_THRESHOLD,
  };
}

/**
 * Is the thread a 🔥 lead? The bot marked it (`leadAt`) after the last clear —
 * a sale (migration 20261014120000).
 *
 * The bot's mark alone since 2026-10-21 (owner: "the user cannot choose /
 * determine the lead"). `leadStaffAt` is what a staff switch used to write; a
 * mark left by it no longer makes a lead, and nothing writes it now.
 */
export function isLead(
  m: {
    readonly leadAt: Date | null;
    readonly leadStaffAt: Date | null;
    readonly leadClearedAt: Date | null;
  } | null,
  /**
   * The thread's reset point (`resetPointFor`: the later of a tester's `/new`
   * and *Clear chat*). A lead the bot marked before it belongs to the
   * conversation that was left behind (owner, 2026-10-27).
   */
  resetAt: Date | null,
): boolean {
  if (!m) return false;
  const set = m.leadAt?.getTime() ?? 0;
  return (
    set > 0 &&
    set > (m.leadClearedAt?.getTime() ?? 0) &&
    set > (resetAt?.getTime() ?? 0)
  );
}

/** The persona rows that belong to an agent. */
export async function loadAgentPersonas(
  db: PrismaClient,
): Promise<Array<{ agent: AgentRole | null; prompt: string }>> {
  return db.persona.findMany({
    where: { agent: { not: null } },
    select: { agent: true, prompt: true },
  });
}

/**
 * The ad a conversation started from (2026-12-02), described for the prompt:
 * the webhook keeps a click-to-WhatsApp ad's headline and text on the
 * message's `entities.ad`. Only an ad on a line the bot has not yet answered
 * counts — once answered, the conversation has moved on from it.
 */
export async function adLine(
  db: PrismaClient,
  from: string,
  resetAt: Date | null,
): Promise<string | null> {
  const rows = await db.waMessage.findMany({
    where: {
      from,
      direction: "IN",
      status: "BARU",
      ...(resetAt ? { ts: { gt: resetAt } } : {}),
    },
    select: { entities: true },
    orderBy: { ts: "desc" },
    take: 10,
  });
  for (const r of rows) {
    const ad = (r.entities as { ad?: unknown } | null)?.ad;
    if (!ad || typeof ad !== "object") continue;
    const a = ad as { headline?: unknown; body?: unknown };
    const parts = [a.headline, a.body]
      .filter((v): v is string => typeof v === "string" && v.trim() !== "")
      .map((v) => v.replace(/\s+/g, " ").trim());
    if (parts.length) return parts.join(" — ").slice(0, 500);
  }
  return null;
}

/**
 * What the shop knows about this customer, as one line for the agents — so
 * the bot never asks twice what the profile already says.
 */
export async function profileLine(
  db: PrismaClient,
  from: string,
  /** The thread's reset point: what was learned before it is not read. */
  resetAt: Date | null,
): Promise<string | null> {
  const p = await db.customerProfile.findUnique({
    where: { from },
    select: {
      name: true,
      useCase: true,
      currentDevice: true,
      preference: true,
      ageEstimate: true,
      occupation: true,
      budgetMin: true,
      budgetMax: true,
      updatedAt: true,
      facts: {
        where: { removedAt: null },
        select: { kind: true, value: true, source: true, createdAt: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });
  if (!p) return null;
  const seen = visibleProfile(p, resetAt);
  if (!seen.fields)
    Object.assign(p, {
      name: null,
      useCase: null,
      currentDevice: null,
      preference: null,
      ageEstimate: null,
      occupation: null,
      budgetMin: null,
      budgetMax: null,
    });
  p.facts = seen.facts;
  const budget =
    p.budgetMin !== null && p.budgetMax !== null && p.budgetMin !== p.budgetMax
      ? `${formatRupiah(p.budgetMin)}–${formatRupiah(p.budgetMax)}`
      : p.budgetMax !== null
        ? formatRupiah(p.budgetMax)
        : p.budgetMin !== null
          ? `from ${formatRupiah(p.budgetMin)}`
          : null;
  const of = (k: string) =>
    p.facts.filter((f) => f.kind === k).map((f) => f.value);
  const parts = [
    realName(p.name) ? `name ${realName(p.name)}` : "",
    p.occupation ? `occupation (estimate) ${p.occupation}` : "",
    p.ageEstimate ? `age (estimate) ${p.ageEstimate}` : "",
    budget ? `budget ${budget}` : "",
    of("USAGE").length ? `uses it for ${of("USAGE").join(", ")}` : "",
    p.useCase ? `use ${p.useCase}` : "",
    of("APP").length ? `apps ${of("APP").join(", ")}` : "",
    of("PREFERENCE").length ? `prefers ${of("PREFERENCE").join(", ")}` : "",
    p.preference ? `preference ${p.preference}` : "",
    p.currentDevice ? `has now ${p.currentDevice}` : "",
    ...of("ABOUT"),
  ].filter(Boolean);
  return parts.length ? parts.join("; ") : null;
}

/** The customer's open proposal, described, or null. */
export async function openProposalLine(
  db: PrismaClient,
  from: string,
  now: Date,
  /**
   * The thread's reset point (`/new`, Clear chat). A request filed before it
   * belongs to the conversation that was forgotten — the MR01 re-test
   * (2026-11-23) carried one across a `/new` and told a new conversation
   * "kunjungan kakak besok pukul 14:00".
   */
  since?: Date | null,
): Promise<string | null> {
  const p = await db.reservationProposal.findFirst({
    where: {
      from,
      confirmedAt: null,
      cancelledAt: null,
      expiresAt: { gt: now },
      ...(since ? { createdAt: { gt: since } } : {}),
    },
    orderBy: { createdAt: "desc" },
    select: {
      custName: true,
      scheduledFor: true,
      items: {
        orderBy: { sortOrder: "asc" },
        select: {
          unit: {
            select: {
              serial: true,
              grade: true,
              sku: {
                select: { name: true, variantLabel: true },
              },
            },
          },
        },
      },
    },
  });
  if (!p) return null;
  const units = p.items
    .map(
      (i) =>
        `${i.unit.sku.name}${i.unit.sku.variantLabel ? ` ${i.unit.sku.variantLabel}` : ""}` +
        `${i.unit.grade ? ` grade ${i.unit.grade}` : ""} (${i.unit.serial})`,
    )
    .join(", ");
  return `${units} on ${jakartaDate(p.scheduledFor)} ${jakartaTime(p.scheduledFor)} for ${p.custName}`;
}

/** What the profile already says, so the rules bot does not ask twice. */
export async function profileKnown(
  db: PrismaClient,
  from: string,
  /** The thread's reset point: what was learned before it is not read. */
  resetAt: Date | null,
): Promise<{
  name: string | null;
  usage: boolean;
  preferences: boolean;
  budget: boolean;
  apps: boolean;
  budgetMin: number | null;
  budgetMax: number | null;
  /** What it is for, as last learned ("school"), for the recommendation's opener. */
  usageText: string | null;
}> {
  const p = await db.customerProfile.findUnique({
    where: { from },
    select: {
      name: true,
      useCase: true,
      preference: true,
      budget: true,
      budgetMin: true,
      budgetMax: true,
      updatedAt: true,
      facts: {
        where: { removedAt: null },
        select: { kind: true, source: true, createdAt: true, value: true },
      },
    },
  });
  const seen = p ? visibleProfile(p, resetAt) : null;
  if (!p || !seen)
    return {
      name: null,
      usage: false,
      preferences: false,
      budget: false,
      apps: false,
      budgetMin: null,
      budgetMax: null,
      usageText: null,
    };
  const money = (v: bigint | null) =>
    v !== null && v > 0n && v < BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(v)
      : null;
  const facts = seen.facts;
  const f = seen.fields;
  return {
    name: (f && realName(p.name)) || null,
    usage: (f && Boolean(p.useCase)) || facts.some((x) => x.kind === "USAGE"),
    preferences:
      (f && Boolean(p.preference)) ||
      facts.some((x) => x.kind === "PREFERENCE"),
    budget:
      f && (p.budget !== null || p.budgetMin !== null || p.budgetMax !== null),
    apps: facts.some((x) => x.kind === "APP"),
    budgetMin: f ? money(p.budgetMin) : null,
    budgetMax: f ? money(p.budgetMax ?? p.budget) : null,
    usageText:
      [...facts]
        .filter((x) => x.kind === "USAGE")
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0]
        ?.value ??
      ((f && p.useCase) || null),
  };
}

/**
 * What the bot's last reply offered to watch for — "Mau saya kabari kalau
 * sudah ready kak?" (`entities.watch` on the answered row, 2026-10-27) — so
 * the customer's yes can write it. Null when the last reply offered nothing.
 */
export async function lastWatchOffer(
  db: PrismaClient,
  from: string,
  after: Date | null,
): Promise<{ query: string; budget?: number } | null> {
  const row = await db.waMessage.findFirst({
    where: {
      from,
      direction: "IN",
      replyText: { not: null },
      ...(after ? { answeredAt: { gt: after } } : {}),
    },
    orderBy: [{ answeredAt: "desc" }, { ts: "desc" }],
    select: { entities: true, answeredByAgent: true },
  });
  if (!row?.answeredByAgent) return null;
  const w = (row.entities as { watch?: unknown } | null)?.watch as
    { query?: unknown; budget?: unknown } | undefined;
  if (!w || typeof w.query !== "string" || !w.query.trim()) return null;
  return {
    query: w.query.slice(0, 120),
    ...(typeof w.budget === "number" && w.budget > 0
      ? { budget: w.budget }
      : {}),
  };
}

/**
 * The serials the bot's last reply showed (`entities.units` on the answered
 * row), so "yang kedua" and "minta fotonya" know which unit is meant. Read
 * after a tester's `/new` only.
 */
export async function lastShownUnits(
  db: PrismaClient,
  from: string,
  after: Date | null,
): Promise<string[]> {
  const row = await db.waMessage.findFirst({
    where: {
      from,
      direction: "IN",
      replyText: { not: null },
      answeredByAgent: true,
      ...(after ? { answeredAt: { gt: after } } : {}),
    },
    orderBy: [{ answeredAt: "desc" }, { ts: "desc" }],
    select: { entities: true },
  });
  const units = (row?.entities as { units?: unknown } | null)?.units;
  return Array.isArray(units)
    ? units.filter((u): u is string => typeof u === "string").slice(0, 12)
    : [];
}

/**
 * What the conversation is in the middle of (threadState.ts, 2026-11-09):
 * the state the newest bot-answered row carries, after the thread's reset
 * point. A row from before this release reads as empty.
 */
export async function lastThreadState(
  db: PrismaClient,
  from: string,
  after: Date | null,
): Promise<ThreadState> {
  const row = await db.waMessage.findFirst({
    where: {
      from,
      direction: "IN",
      replyText: { not: null },
      answeredByAgent: true,
      ...(after ? { answeredAt: { gt: after } } : {}),
    },
    orderBy: [{ answeredAt: "desc" }, { ts: "desc" }],
    select: { entities: true },
  });
  return readState(row?.entities ?? null);
}
