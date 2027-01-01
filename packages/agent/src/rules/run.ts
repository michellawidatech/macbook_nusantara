/**
 * The rules-first bot (owner, 2026-10-15): "1. receive — no AI; 2. read &
 * classify — AI; 3. hit the API — no AI; 4. respond — AI … if the process can
 * be rule based or automated, do not use AI. Use AI only to do something
 * that the rule base cannot do."
 *
 *   policy routing (code)       negotiation, payment, complaints, a photo the
 *                               customer sent → a person, as in v1
 *   understand() (rules)        intent, product, budget, serial, name, time,
 *                               what they do and use
 *   the POS (no AI)             the same /api/agent/v1 tools, called directly
 *   replies (templates)         say only what the lookup returned
 *   the knowledge base          an owner's answer that matches strongly is
 *                               sent verbatim
 *   AI — only what is left      `ai`, when the caller configured one; without
 *                               it, a person
 *
 * Returns a `PipelineResult`, so the worker commits it, traces it and reads
 * the lead off it exactly as it does the three-agent pipeline's.
 *
 * ## Selling, not holding (owner, 2026-10-27)
 *
 * *"The goal of this chatbot is to convert the casual chatter to a lead and
 * even customer."* So the bot asks briefly (usage, then budget, and stops once
 * it can recommend), recommends three — the best fit, a cheaper one and one
 * step up — with the shelf's own "tinggal 1 unit" when it is true, ends every
 * recommendation on one small yes-question (photos → a visit → "mau saya bantu
 * proses?"), books a VISIT rather than holding stock, offers to say when an
 * out-of-stock model is back, and hands a buyer to a person as a CLOSING task.
 */

import type { PrismaClient } from "@nusantara/db";
import type { RouterVerdict, Intent } from "../agents.js";
import type { ToolDispatch } from "../agentApi.js";
import {
  type BookingWrite,
  type CallUsage,
  type ConverseResult,
} from "../converse.js";
import { costMicros } from "../agents.js";
import { matchesFor, type KnowledgeBase } from "../knowledge.js";
import {
  chatRupiah,
  jakartaDay,
  priceListText,
  type PriceListLine,
} from "@nusantara/domain";
import {
  askedForAddress,
  asksBattery,
  asksBuyOnline,
  asksDeliveryCost,
  asksForPhotos,
  asksPriceList,
  priceListAsk,
  asksToBuy,
  dpKeepLine,
  effectiveCapabilities,
  holdingMessage,
  routeMessage,
  type AgentCapabilities,
  type DpTerms,
  type HandoffTopic,
  type Route,
} from "../policy.js";
import type { AgentStep, PipelineResult } from "../pipeline.js";
import { isStrongMatch, sameQuestion } from "../retrieval.js";
import { asksShopLocation } from "../shopLocation.js";
import {
  asksBarePrice,
  asksIntelRange,
  intelOverview,
  priceOverview,
  type OverviewLine,
} from "../shelfOverview.js";
import {
  combineResults,
  itemFocusNote,
  mergeItemResults,
  questionItems,
  type QuestionList,
} from "../questionList.js";
import { plainText, sanitiseReply } from "../sanitise.js";
import {
  BOOKING_MAX_AGE,
  hasState,
  type BookingDraft,
  type ThreadState,
} from "../threadState.js";
import {
  PRICE_LIST_TOOL,
  dispatchTool,
  storeOpenAt,
  type ToolContext,
} from "../tools.js";
import {
  askedAboutNeeds,
  askedNeed,
  conditionWords,
  reply,
  shortName,
  unitLine,
  type Lang,
  type Platform,
  type ShownAccessory,
  type ShownUnit,
} from "./replies.js";
import {
  TASK_REASON,
  closingTask,
  jakartaVisitLabel,
  routeSummary,
  saidColleagueWillReply,
  taskNote,
  unitSubject,
  welcomeTask,
  type WaitingTask,
} from "../tasks.js";
import {
  answersOwnQuestion,
  bareName,
  isFiller,
  isHesitant,
  isQuestion,
  profileFactsOf,
  saysNo,
  saysYes,
  understand,
  type RuleIntent,
  type Understanding,
} from "./understand.js";

export interface RulesInput {
  readonly db: PrismaClient;
  readonly ctx: ToolContext;
  /** The customer's burst, joined (draft.ts `combineBatch`). */
  readonly text: string;
  readonly knowledge: KnowledgeBase;
  readonly capabilities: AgentCapabilities;
  readonly dispatch?: ToolDispatch;
  /** `routeMessage`'s verdict: a hand-over the code decided. */
  readonly route?: Route | null;
  /** What the profile already holds, so the bot does not ask twice. */
  readonly known: {
    readonly name: string | null;
    readonly usage: boolean;
    readonly preferences: boolean;
    readonly budget: boolean;
    readonly apps: boolean;
    /** The budget itself, whole rupiah, when the profile has one. */
    readonly budgetMin?: number | null;
    readonly budgetMax?: number | null;
    /** What it is for, as the profile last learned it ("school"). */
    readonly usageText?: string | null;
  };
  /**
   * What the bot's previous reply offered to watch for ("Mau saya kabari
   * kalau sudah ready kak?") — the customer's yes writes it (2026-10-27).
   */
  readonly watchOffer?: WatchOffer | null;
  /** This customer already has a visit booked: no "kapan mau datang?". */
  readonly visitBooked?: boolean;
  /** The bot's previous reply, so its follow-up question is not repeated word for word. */
  readonly lastReply?: string | null;
  /**
   * The shop's last few replies, newest first (2026-11-16): a need asked in
   * one of them is not asked again. Defaults to `lastReply` alone.
   */
  readonly recentReplies?: readonly string[];
  readonly proposalOpen: boolean;
  /** Serials the bot showed in its last reply, in the order it showed them. */
  readonly lastShown: readonly string[];
  /** What the conversation is in the middle of (threadState.ts, 2026-11-09). */
  readonly state?: ThreadState;
  /**
   * Questions already with a colleague (2026-10-27). The bot answers what is
   * new, and a nudge is told once that the team is on the rest.
   */
  readonly waiting?: readonly WaitingTask[];
  readonly leadThreshold: number;
  /**
   * The DP rule from the shop's settings (2026-10-27): what a customer who
   * asks to keep a unit is told. The owner's default when absent.
   */
  readonly dp?: DpTerms;
  /**
   * Answering ONE question of a list, or the rest of a burst beside a
   * hand-over (2026-11-16): no follow-up question is tacked on, and the list
   * is not split again.
   */
  readonly inList?: boolean;
  /** What the AI fallback is to answer instead of the whole message. */
  readonly focus?: AiFocus;
  /** This chat has had photos already (`routeMessage`'s `photosSent`). */
  readonly photosSent?: boolean;
  /**
   * The AI fallback — only for what no rule covers. Absent (no credential,
   * or the owner wants none), that turn goes to a person. `focus`, when set,
   * is the one question it answers.
   */
  readonly ai?: (focus?: AiFocus) => Promise<{
    readonly result: ConverseResult | null;
    readonly calls: readonly CallUsage[];
  }>;
}

/** One question of a list (or the rest of a burst) for the AI to answer. */
export interface AiFocus {
  readonly text: string;
  readonly note: string;
}

/** What an out-of-stock reply offered to watch for. */
export interface WatchOffer {
  readonly query: string;
  readonly budget?: number;
}

/**
 * A job for a person that is NOT a hand-over — the bot answered, and a
 * colleague still has something to do ("Perlu sambut — …"). `topic` is the
 * task's own word, not a hand-over topic, so the bot is not told to stop
 * answering anything while it is open.
 */
export interface RulesTask {
  readonly topic: "visit" | "restock";
  readonly kind: "RESERVATION" | "STOCK";
  readonly summary: string;
}

export interface RulesResult extends PipelineResult {
  /** Serials this reply showed, for the next message's "yang kedua". */
  readonly shown: readonly string[];
  /** Whether the AI fallback answered this turn. */
  readonly usedAi: boolean;
  /** Set when this reply offered "Mau saya kabari kalau sudah ready?". */
  readonly watch?: WatchOffer;
  readonly task?: RulesTask;
  /** What the conversation is now in the middle of, written on the answered row. */
  readonly state?: ThreadState;
}

/** A visit the worker reminded the customer of, and nothing answered since. */
export interface RemindedVisit {
  readonly code: string;
  readonly scheduledFor: Date;
  /** The unit or model it is about, or null for "unitnya". */
  readonly unit: string | null;
  /** The name the visit was booked under, when it is a name. */
  readonly custName?: string | null;
}

const INTENT_OF: Record<RuleIntent, Intent> = {
  greeting: "greeting",
  thanks: "other",
  confirm: "confirm",
  decline: "decline",
  ask_photo: "ask_photo",
  reserve: "reserve",
  ask_price: "ask_price",
  ask_stock: "ask_stock",
  browse: "browse",
  ack: "other",
  tell: "browse",
  other: "other",
};

/** How likely a buyer, from what they said — rules, not a model. */
export function leadScoreOf(u: Understanding): number {
  let s = 0;
  if (u.query) s += 25;
  if (u.budgetMin !== null || u.budgetMax !== null) s += 20;
  if (u.intent === "ask_price") s += 15;
  if (u.intent === "ask_photo") s += 15;
  if (u.intent === "reserve") s += 45;
  if (u.intent === "confirm") s += 60;
  if (u.usage.length || u.apps.length) s += 10;
  if (u.when) s += 15;
  if (u.buying) s += 60;
  return Math.min(100, s);
}

const isShownUnit = (u: unknown): u is ShownUnit =>
  typeof u === "object" &&
  u !== null &&
  typeof (u as ShownUnit).serial === "string";

const accessoryIn = (o: Record<string, unknown>): ShownAccessory | null => {
  const a = o["accessory"] as ShownAccessory | undefined;
  return a && typeof a.model === "string" ? a : null;
};

/** The marketplace a message names, for "bisa checkout di shopee?". */
function platformIn(text: string): Platform | null {
  if (/\bshopee\b/i.test(text)) return "shopee";
  if (/\b(tokped|tokopedia)\b/i.test(text)) return "tokopedia";
  if (/\b(ig|instagram)\b/i.test(text)) return "instagram";
  return null;
}

/**
 * Asking about a unit's condition — minus, dents, scratches, what is in the
 * box, servicing (2026-10-28). The marks QC wrote are said only then.
 */
function asksCondition(text: string): boolean {
  return /\b(minus(nya)?|kondisi(nya)?|lecet|dent|penyok|mulus\s*(gak|ga|nggak|ngga|kah)?\s*\?|kelengkapan(nya)?|lengkap\s*(gak|ga|nggak|kah)|fullset|pernah\s*(servis|service|bongkar|dibongkar)|(udah|sudah)\s*(pernah\s*)?(servis|service))\b/i.test(
    text,
  );
}

/** The words a delivery question and the owner's delivery answer share. */
const DELIVERY_WORDS =
  /\b(cod|ongkir(nya)?|ongkos|kirim|pengiriman|ekspedisi|kurir)\b/g;

const unitsIn = (o: unknown, key = "units"): ShownUnit[] => {
  const list = (o as Record<string, unknown> | null)?.[key];
  return Array.isArray(list) ? list.filter(isShownUnit) : [];
};

/**
 * A query that names no model — "macbook", "laptop", "mac" (2026-11-17). A
 * line ("macbook air") or a chip ("air m2") is a real stock question.
 */
function genericQuery(query: string | null): boolean {
  if (!query) return false;
  return query
    .split(/\s+/)
    .every((w) => /^(macbook|mac|laptop|notebook|apple)$/.test(w));
}

/** The pieces every rules turn shares: the trace, the POS calls, the result. */
function turnKit(opts: {
  readonly db: PrismaClient;
  readonly ctx: ToolContext;
  readonly capabilities: AgentCapabilities;
  readonly dispatch?: ToolDispatch | undefined;
  readonly u: Understanding;
  readonly started: number;
}) {
  const { ctx, capabilities, u } = opts;
  const dispatch: ToolDispatch =
    opts.dispatch ?? ((n, a, c) => dispatchTool(opts.db, n, a, c));
  const trace: AgentStep[] = [];
  const toolsUsed: string[] = [];
  const shown: string[] = [];
  const bookings: BookingWrite[] = [];
  trace.push({
    agent: "ROUTER",
    model: "rules",
    tool: null,
    ok: u.intent !== "other",
    ms: Date.now() - opts.started,
    inputTokens: 0,
    cachedTokens: 0,
    outputTokens: 0,
  });
  const call = async (name: string, args: Record<string, unknown>) => {
    const t = Date.now();
    toolsUsed.push(name);
    const out = (await dispatch(name, args, {
      ...ctx,
      capabilities,
    })) as Record<string, unknown> | null;
    trace.push({
      agent: "OPERATIONS",
      model: "",
      tool: name,
      ok: !(out && "error" in out),
      ms: Date.now() - t,
      inputTokens: 0,
      cachedTokens: 0,
      outputTokens: 0,
    });
    return out ?? {};
  };
  return { trace, toolsUsed, shown, bookings, call };
}

/**
 * The customer's first answer after the worker reminded them of a visit
 * (2026-10-27) — read by code, for the rules bot and the AI agent alike:
 *
 *  - a new time → the visit moves (`reschedule_reservation`);
 *  - a no → the visit closes (`cancel_reservation`, which holds nothing to
 *    release) and they are asked, gently, whether another day suits;
 *  - a yes → the visit stands, and a colleague gets "Perlu sambut — …".
 *
 * Anything else is not about the reminder: null, and the turn is answered as
 * usual.
 */
export async function visitReplyTurn(input: {
  readonly db: PrismaClient;
  readonly ctx: ToolContext;
  readonly text: string;
  readonly capabilities: AgentCapabilities;
  readonly dispatch?: ToolDispatch;
  readonly reminded: RemindedVisit;
  readonly name: string | null;
}): Promise<RulesResult | null> {
  const started = Date.now();
  const u = understand(input.text, input.ctx.now, {
    proposalOpen: false,
    lastShown: [],
  });
  const lang: Lang = u.language;
  const no = saysNo(input.text);
  const yes = !no && saysYes(input.text);
  if (!u.when && !no && !yes) return null;
  const kit = turnKit({
    db: input.db,
    ctx: input.ctx,
    capabilities: input.capabilities,
    dispatch: input.dispatch,
    u,
    started,
  });
  const result = (
    text: string,
    extra: { task?: RulesTask; bookings?: BookingWrite[] } = {},
  ): RulesResult => {
    const message = sanitiseReply(text);
    kit.trace.push({
      agent: "ADVISOR",
      model: "template",
      tool: null,
      ok: true,
      ms: 0,
      inputTokens: 0,
      cachedTokens: 0,
      outputTokens: 0,
    });
    return {
      reply: message,
      rawReply: text,
      toolsUsed: kit.toolsUsed,
      steps: 1,
      sources: ["rules"],
      ...(extra.bookings?.length ? { bookings: extra.bookings } : {}),
      ...(extra.task ? { task: extra.task } : {}),
      verdict: {
        language: lang,
        tone: "casual",
        intent: yes ? "confirm" : no ? "decline" : "reserve",
        leadScore: leadScoreOf(u),
        needsOperations: kit.toolsUsed.length > 0,
        operationsBrief: "",
        escalate: null,
      },
      trace: kit.trace,
      costMicros: 0,
      latencyMs: Date.now() - started,
      shown: [],
      usedAi: false,
    };
  };
  const code = input.reminded.code;

  if (u.when) {
    const out = await kit.call("reschedule_reservation", {
      when: u.when,
      code,
    });
    if (out["ok"] === true && typeof out["when"] === "string") {
      const at = new Date(`${String(out["when"]).replace(" ", "T")}:00+07:00`);
      return result(reply.visitMoved(jakartaVisitLabel(at), lang), {
        bookings: [
          { tool: "reschedule_reservation", code, when: String(out["when"]) },
        ],
      });
    }
    if (out["closedThen"] || out["pastDate"] || out["tooFarAhead"])
      return result(
        reply.askForVisit({ unit: false, name: false, when: true }, lang),
      );
    return null;
  }
  if (no) {
    const out = await kit.call("cancel_reservation", { code });
    return result(reply.visitCancelled(lang), {
      ...(out["ok"] === true
        ? { bookings: [{ tool: "cancel_reservation", code }] }
        : {}),
    });
  }
  const when = jakartaVisitLabel(input.reminded.scheduledFor);
  return result(reply.visitKept(when, lang), {
    task: {
      topic: "visit",
      kind: "RESERVATION",
      summary: welcomeTask({
        name: input.name ?? input.reminded.custName ?? null,
        when,
        unit: input.reminded.unit,
      }),
    },
  });
}

/** More lines than this and the list asks to be narrowed instead of growing. */
export const PRICE_LIST_MAX_LINES = 60;

/** How many are left is said only under this (owner, 2026-11-18). */
export const PRICE_LIST_FEW_LEFT = 3;

/**
 * "Boleh lihat pricelist hari ini gak?" (owner ask 2026-11-10) — answered by
 * code, whichever bot is on: the shelf's price list for what was asked for
 * (MacBook Air, MacBook Pro, iPad… with a chip or size when named), lowest –
 * highest sell price per variant, the same lines staff paste from Export
 * stock. Nothing named → the whole shop, grouped by category (2026-11-18,
 * REVERSING "asks which line"), a line per variant and condition, and how
 * many are left only when under three. A budget in the same message narrows
 * the list. With the price switch off this returns null and the ordinary
 * turn answers (which hands a price question over).
 */
export async function priceListTurn(input: {
  readonly db: PrismaClient;
  readonly ctx: ToolContext;
  readonly text: string;
  readonly capabilities: AgentCapabilities;
  readonly dispatch?: ToolDispatch;
}): Promise<RulesResult | null> {
  if (!asksPriceList(input.text)) return null;
  if (!effectiveCapabilities(input.capabilities).price) return null;
  const started = Date.now();
  const u = understand(input.text, input.ctx.now, {
    proposalOpen: false,
    lastShown: [],
  });
  const lang: Lang = u.language;
  const kit = turnKit({
    db: input.db,
    ctx: input.ctx,
    capabilities: input.capabilities,
    dispatch: input.dispatch,
    u,
    started,
  });
  const ask = priceListAsk(input.text);
  const out = await kit.call(PRICE_LIST_TOOL, {
    query: ask.query,
    ...(u.budgetMax ? { maxPrice: u.budgetMax } : {}),
  });
  if (!out || "error" in out || out["priceOff"] === true) return null;
  const rows = Array.isArray(out["lines"])
    ? (out["lines"] as {
        category?: string;
        product: string;
        variant: string;
        grade?: string;
        min: string;
        max: string;
        count?: number;
        faults?: string[];
      }[])
    : [];
  const day = jakartaDay(input.ctx.now);
  const budget = u.budgetMax
    ? ` ${lang === "en" ? "up to" : "sampai"} ${chatRupiah(u.budgetMax)}`
    : "";
  const what = ask.query ? ` ${ask.label}` : "";

  let text: string;
  if (rows.length === 0) {
    text = ask.query
      ? lang === "en"
        ? `Sorry kak, we have no ${ask.label}${budget} on sale today. What are you looking for? I'll help find an alternative`
        : `Maaf kak, ${ask.label}${budget} lagi kosong hari ini. Kakak lagi cari yang seperti apa? Nanti aku bantu cariin alternatifnya ya`
      : lang === "en"
        ? "Sorry kak, there is nothing on sale with a price right now. What are you looking for? I'll check for you"
        : "Maaf kak, lagi belum ada unit dengan harga yang bisa aku kirim sekarang. Kakak lagi cari yang seperti apa? Nanti aku bantu cek ya";
  } else {
    // The day's list (owner, 2026-11-18), the whole shop when nothing is
    // named: by category, a line per variant and condition, and how many are
    // left ONLY when it is under three — the stock is not to be overshared.
    const lines: Array<PriceListLine & { category: string }> = rows.map(
      (r) => ({
        category: r.category ?? "",
        product: r.product,
        variant: r.variant,
        ...(r.grade ? { grade: r.grade } : {}),
        ...(r.faults?.length ? { faults: r.faults } : {}),
        min: BigInt(r.min),
        max: BigInt(r.max),
        count: r.count ?? PRICE_LIST_FEW_LEFT,
      }),
    );
    const cut = lines.length > PRICE_LIST_MAX_LINES;
    const shown = lines.slice(0, PRICE_LIST_MAX_LINES);
    const categories = [...new Set(shown.map((l) => l.category))];
    const block = (ls: readonly PriceListLine[]) =>
      priceListText(ls, {
        gradeWord: (g) => conditionWords(g, lang),
        fewLeft: {
          below: PRICE_LIST_FEW_LEFT,
          label: (n) =>
            lang === "en" ? `(only ${n} left)` : `(tinggal ${n} unit)`,
        },
      });
    const list =
      categories.length > 1
        ? categories
            .map(
              (c) =>
                `*${c}*\n\n${block(shown.filter((l) => l.category === c))}`,
            )
            .join("\n\n")
        : block(shown);
    text =
      lang === "en"
        ? [
            `Sure kak, here is today's${what}${budget} price list (${day}):`,
            list,
            ...(cut
              ? ["There are more, tell me the model and I'll send those"]
              : []),
            "Which one are you looking at, and what will you use it for? I'll help you pick",
          ].join("\n\n")
        : [
            `Siap kak, ini pricelist${what}${budget} hari ini (${day}) ya:`,
            list,
            ...(cut
              ? [
                  "Masih ada lagi kak, sebutin tipenya ya biar aku kirim yang itu",
                ]
              : []),
            "Kakak lagi cari yang buat apa? Nanti aku bantu pilihin ya",
          ].join("\n\n");
  }

  kit.trace.push({
    agent: "ADVISOR",
    model: "template",
    tool: null,
    ok: true,
    ms: 0,
    inputTokens: 0,
    cachedTokens: 0,
    outputTokens: 0,
  });
  return {
    reply: sanitiseReply(text),
    rawReply: text,
    toolsUsed: kit.toolsUsed,
    steps: 1,
    sources: ["stock"],
    verdict: {
      language: lang,
      tone: "casual",
      intent: "ask_price",
      leadScore: leadScoreOf(u),
      needsOperations: true,
      operationsBrief: "",
      escalate: null,
    },
    trace: kit.trace,
    costMicros: 0,
    latencyMs: Date.now() - started,
    shown: [],
    usedAi: false,
  };
}

/**
 * "MacBook Intel series yang ready apa aja ya?" and a bare "harga?"
 * (2026-12-28) — answered by code, whichever bot is on: the lowest sell price
 * per line, from the shelf (`shelfOverview.ts`). The 100-chat check found the
 * AI listing up to sixteen prices for the first, some wrong, and quoting a
 * floor the shelf did not have for the second. With the price switch off, or
 * nothing on the shelf, this returns null and the ordinary turn answers.
 */
/**
 * A conversation that opens with only a sticker or an image (2026-12-28 check,
 * #21 #47 #49 #70 #74): the AI greeted half of them in English. A sticker says
 * nothing, so the hello is fixed, in Indonesian, by code.
 */
export function mediaOnlyGreetingTurn(input: {
  readonly ctx: ToolContext;
}): RulesResult {
  const u = understand("halo", input.ctx.now, {
    proposalOpen: false,
    lastShown: [],
  });
  const text = `${reply.greeting("id")}\n${reply.offerHelp("id")}`;
  return {
    reply: sanitiseReply(text),
    rawReply: text,
    toolsUsed: [],
    steps: 1,
    sources: ["greeting"],
    verdict: {
      language: "id",
      tone: "casual",
      intent: "greeting",
      leadScore: leadScoreOf(u),
      needsOperations: false,
      operationsBrief: "",
      escalate: null,
    },
    trace: [
      {
        agent: "ADVISOR",
        model: "template",
        tool: null,
        ok: true,
        ms: 0,
        inputTokens: 0,
        cachedTokens: 0,
        outputTokens: 0,
      },
    ],
    costMicros: 0,
    latencyMs: 0,
    shown: [],
    usedAi: false,
  };
}

export async function shelfOverviewTurn(input: {
  readonly db: PrismaClient;
  readonly ctx: ToolContext;
  readonly text: string;
  readonly capabilities: AgentCapabilities;
  readonly unitInFocus: boolean;
  readonly dispatch?: ToolDispatch;
}): Promise<RulesResult | null> {
  const intel = asksIntelRange(input.text);
  if (!intel && !asksBarePrice(input.text, { unitInFocus: input.unitInFocus }))
    return null;
  if (!effectiveCapabilities(input.capabilities).price) return null;
  const started = Date.now();
  const u = understand(input.text, input.ctx.now, {
    proposalOpen: false,
    lastShown: [],
  });
  const lang: Lang = u.language;
  const kit = turnKit({
    db: input.db,
    ctx: input.ctx,
    capabilities: input.capabilities,
    dispatch: input.dispatch,
    u,
    started,
  });
  const out = await kit.call(PRICE_LIST_TOOL, { query: "macbook" });
  if (!out || "error" in out || out["priceOff"] === true) return null;
  const lines: OverviewLine[] = (
    Array.isArray(out["lines"])
      ? (out["lines"] as {
          product: string;
          variant: string;
          min: string;
          max: string;
        }[])
      : []
  ).map((r) => ({
    product: r.product,
    variant: r.variant,
    min: BigInt(r.min),
    max: BigInt(r.max),
  }));
  const text = intel ? intelOverview(lines, lang) : priceOverview(lines, lang);
  if (!text) return null;
  kit.trace.push({
    agent: "ADVISOR",
    model: "template",
    tool: null,
    ok: true,
    ms: 0,
    inputTokens: 0,
    cachedTokens: 0,
    outputTokens: 0,
  });
  return {
    reply: sanitiseReply(text),
    rawReply: text,
    toolsUsed: kit.toolsUsed,
    steps: 1,
    sources: ["stock"],
    verdict: {
      language: lang,
      tone: "casual",
      intent: "ask_price",
      leadScore: leadScoreOf(u),
      needsOperations: true,
      operationsBrief: "",
      escalate: null,
    },
    trace: kit.trace,
    costMicros: 0,
    latencyMs: Date.now() - started,
    shown: [],
    usedAi: false,
  };
}

export async function runRules(input: RulesInput): Promise<RulesResult> {
  // A list of questions in one bubble is answered per question (owner,
  // 2026-11-16) — each routed on its own, so the one a person takes gets the
  // holding line under it and the others are still answered.
  if (!input.inList && input.route?.topic !== "media") {
    const list = questionItems(input.text);
    if (list) return answerList(input, list);
    if (input.route) {
      const both = await answerBesideHandover(input);
      if (both) return both;
    }
  }
  return runOne(input);
}

/** The questions of a list, each answered alone, put back under their numbers. */
async function answerList(
  input: RulesInput,
  list: QuestionList,
): Promise<RulesResult> {
  const results: RulesResult[] = [];
  for (const [k, item] of list.items.entries()) {
    results.push(
      await runOne({
        ...input,
        text: item.text,
        route: routeMessage(item.text, {
          capabilities: input.capabilities,
          shown: input.lastShown.length > 0,
          photosSent: input.photosSent === true,
          deliveryContext: askedForAddress(input.lastReply),
        }),
        inList: true,
        focus: { text: item.text, note: itemFocusNote(list, k) },
      }),
    );
  }
  return mergeItemResults(list, results);
}

/**
 * A burst where one line needs a person: the lines that do not are answered
 * first, then the holding line (the AI path's "a burst is answered whole",
 * 2026-11-09, for the rules bot). Null when nothing else in it asks anything.
 */
async function answerBesideHandover(
  input: RulesInput,
): Promise<RulesResult | null> {
  const lines = input.text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return null;
  const opts = {
    capabilities: input.capabilities,
    shown: input.lastShown.length > 0,
    photosSent: input.photosSent === true,
    deliveryContext: askedForAddress(input.lastReply),
  };
  const rest = lines.filter(
    (l) => routeMessage(l, opts) === null && isQuestion(l),
  );
  if (rest.length === 0) return null;
  const restText = rest.join("\n");
  const answered = await runOne({
    ...input,
    text: restText,
    route: null,
    inList: true,
    focus: {
      text: restText,
      note:
        `Answer only this part of their message: "${restText}". The rest is with a colleague, ` +
        "and the customer is told so in the next line.",
    },
  });
  // Nothing the rules could answer either: one hand-over says it all.
  if (answered.handoff) return null;
  const held = await runOne({ ...input, inList: true });
  return combineResults([answered, held], `${answered.reply}\n\n${held.reply}`);
}

async function runOne(input: RulesInput): Promise<RulesResult> {
  const started = Date.now();
  const { ctx, capabilities } = input;
  const caps = effectiveCapabilities(capabilities);
  const open = storeOpenAt(ctx.now);
  let cost = 0;

  const u = understand(input.text, ctx.now, {
    proposalOpen: input.proposalOpen,
    lastShown: input.lastShown,
  });
  const lang: Lang = u.language;
  const { trace, toolsUsed, shown, bookings, call } = turnKit({
    db: input.db,
    ctx,
    capabilities,
    dispatch: input.dispatch,
    u,
    started,
  });

  // What this reply leaves the conversation in the middle of (2026-11-09):
  // an unfinished booking carries over until it is filed or dropped; an
  // offered search lasts one message.
  // A draft carried past this message without progress grows older, and an
  // old one is dropped (final review, 2026-11-09).
  const carried = input.state?.booking
    ? { ...input.state.booking, age: (input.state.booking.age ?? 0) + 1 }
    : null;
  const prevBooking = carried && carried.age < BOOKING_MAX_AGE ? carried : null;
  let nextBooking: BookingDraft | null = prevBooking;
  let nextSearch: string | null = null;

  const verdict = (escalate: string | null, ops: boolean): RouterVerdict => ({
    language: lang,
    tone: "casual",
    intent: INTENT_OF[u.intent],
    leadScore: leadScoreOf(u),
    needsOperations: ops,
    operationsBrief: u.query ?? "",
    escalate,
  });

  const done = (
    text: string,
    extra: Partial<ConverseResult> & {
      usedAi?: boolean;
      escalate?: string | null;
      /** False for a reply that already asks the one thing that matters now. */
      ask?: boolean;
      watch?: WatchOffer;
    } = {},
  ): RulesResult => {
    const {
      usedAi = false,
      escalate = null,
      ask = true,
      watch,
      ...rest
    } = extra;
    // A reply ends asking what the customer still has not told us — briefly,
    // and only until there is enough to recommend (owner, 2026-10-15,
    // narrowed 2026-10-27). At most ONE question (owner, 2026-11-16: "too
    // demanding"): a reply that already asks something is left alone, and a
    // need asked in the last few replies is not asked again (`nextQuestion`).
    // Beside a hand-over the bot keeps talking instead of leaving the
    // customer to wait (2026-11-16).
    let body = text;
    if (ask && !input.inList && !text.includes("?")) {
      // Never beside a hand-over or an "ok" (owner, 2026-11-18 — REVERSES
      // the 2026-11-16 "keep talking"): asking for something while not
      // answering read as demanding.
      const q = rest.handoff ? null : followUp();
      if (q && !text.includes(q)) body = `${text}\n\n${q}`;
    }
    const message = sanitiseReply(body);
    trace.push({
      agent: "ADVISOR",
      model: usedAi ? "ai" : "template",
      tool: null,
      ok: true,
      ms: 0,
      inputTokens: 0,
      cachedTokens: 0,
      outputTokens: 0,
    });
    return {
      reply: message,
      rawReply: text,
      toolsUsed,
      steps: 1,
      sources: rest.sources ?? (rest.handoff ? [] : ["rules"]),
      ...rest,
      ...(bookings.length ? { bookings } : {}),
      verdict: verdict(escalate, toolsUsed.length > 0),
      trace,
      costMicros: cost,
      latencyMs: Date.now() - started,
      shown,
      usedAi,
      ...(watch ? { watch } : {}),
      ...(() => {
        const state: ThreadState = {
          v: 1,
          booking: nextBooking,
          pendingSearch: nextSearch,
        };
        return hasState(state) ? { state } : {};
      })(),
    };
  };

  const waiting = input.waiting ?? [];
  const recent: readonly string[] =
    input.recentReplies ?? (input.lastReply ? [input.lastReply] : []);
  /** What the profile, and this message, have not told us yet. */
  const lacks = {
    usage: !input.known.usage && u.usage.length === 0,
    preferences: !input.known.preferences && u.preferences.length === 0,
    budget: !input.known.budget && u.budgetMin === null && u.budgetMax === null,
    apps: !input.known.apps && u.apps.length === 0,
  };
  /** One light question that carries the chat on (2026-11-16). */
  /** The customer has already been told a colleague will reply. */
  const told = waiting.length > 0 && saidColleagueWillReply(input.lastReply);

  /**
   * A person takes it: the shop's fixed line, the topic, a note for them.
   * When something is already with a colleague and the customer has just
   * been told so, a short "passed that on too" instead of the same promise.
   */
  const handOver = (
    topic: HandoffTopic,
    summary: string,
    line?: string,
    serial?: string | null,
  ) =>
    done(
      // Each topic's line is said once per conversation; the worker's last
      // step (voice.ts) drops it from a later reply (2026-11-16).
      line ?? holdingMessage(topic, open),
      {
        handoff: {
          topic,
          summary,
          forcedBy: "route",
          ...(serial ? { serial } : {}),
        },
        escalate: topic,
        sources: [],
      },
    );

  /** "Kak?" while a question is with a colleague: say once they are on it. */
  const nudge = (): string | null =>
    waiting.length > 0 && !told
      ? reply.stillWaiting(
          waiting.map((w) => w.topic),
          lang,
        )
      : null;

  const pickSerial = (): string | null =>
    u.serial ??
    (u.pick !== null ? (input.lastShown[u.pick] ?? null) : null) ??
    (input.lastShown.length === 1 ? input.lastShown[0]! : null);

  /**
   * File a reservation REQUEST (2026-10-27) — a person approves it in the
   * POS, so the customer hears "noted, the team will confirm", never a
   * booking code and never "held". A keep also hears the DP rule.
   */
  const fileRequest = async (r: {
    readonly serial: string | null;
    readonly name: string;
    readonly when: string;
    readonly keep: boolean;
  }): Promise<RulesResult> => {
    const out = await call("propose_reservation", {
      ...(r.serial ? { serials: r.serial } : {}),
      when: r.when,
      custName: r.name,
      keep: r.keep,
    });
    if (out["requested"] === true) {
      const units = unitsIn(out);
      shown.push(...units.map((x) => x.serial));
      nextBooking = null;
      bookings.push({
        tool: "propose_reservation",
        code: String(out["requestId"] ?? ""),
        ...(typeof out["when"] === "string" ? { when: out["when"] } : {}),
      });
      const noted = reply.requestNoted(
        {
          units,
          when: String(out["when"] ?? ""),
          custName: String(out["custName"] ?? r.name),
        },
        lang,
      );
      return done(
        r.keep && units.length > 0
          ? `${noted}\n\n${dpKeepLine(input.dp)}\n${reply.dpAsk(lang)}`
          : noted,
        // The line asks the one thing that matters now: nothing more.
        { ask: false },
      );
    }
    if (out["closedThen"] || out["pastDate"] || out["tooFarAhead"])
      return done(
        reply.askForVisit({ unit: false, name: false, when: true }, lang),
        { ask: false },
      );
    if (out["needName"])
      return done(
        reply.askForVisit({ unit: false, name: true, when: false }, lang),
        { ask: false },
      );
    if (out["unavailable"] && r.serial) {
      // The unit they named has gone; the visit can still be to look — but
      // they are told it went (2026-11-06), or "aku catat" reads as a hold.
      const visit = await fileRequest({ ...r, serial: null, keep: false });
      return { ...visit, reply: `${reply.justSold(lang)}\n\n${visit.reply}` };
    }
    return handOver(
      "reservation",
      taskNote("booking", TASK_REASON.notAutomatic, input.text),
    );
  };
  /** The bot's last line was the DP rule: a time now completes a keep. */
  const keepAsked =
    (input.lastReply ?? "").includes("amankan unitnya") ||
    (input.lastReply ?? "").includes("rencananya mau ke toko kapan");
  /** The bot's last line asked "Mau DP sekarang kak?" (2026-11-25). */
  const dpAsked = /Mau DP sekarang|pay the DP now/i.test(input.lastReply ?? "");

  /** What a closing task names: the unit and its price, when known. */
  const closingUnit = async (
    serial: string | null,
  ): Promise<{ unit: string | null; price: string | null }> => {
    let unit = unitSubject(input.text);
    let price: string | null = null;
    if (serial && caps.stock) {
      const out = await call("check_serial", { serial });
      if (out["found"] === true) {
        const name = [out["model"], out["variant"]]
          .filter((x) => typeof x === "string" && x)
          .join(" ");
        if (name) unit = name;
        if (typeof out["price"] === "string") price = out["price"];
      }
    }
    return { unit, price };
  };

  // --- 1. What the code already sends to a person --------------------------
  if (input.route) {
    if (input.route.rule === "keep" && caps.reserve && ctx.reserve) {
      // "Keep it for me" is the DP flow (owner, 2026-11-25): the DP rule and
      // "Mau DP sekarang kak?" at once. A request is filed when the unit, the
      // name and the time are already known (2026-10-27); otherwise they ride
      // on, so a time and a name given later still file one.
      const serial =
        pickSerial() ?? input.lastShown[0] ?? prevBooking?.serial ?? null;
      const name = u.name ?? input.known.name ?? prevBooking?.name ?? null;
      const when = u.when ?? prevBooking?.when ?? null;
      if (!serial || !name || !when) {
        if (serial) shown.push(serial);
        nextBooking = { serial, when, name, keep: true, age: 0 };
        return done(reply.keepDp(dpKeepLine(input.dp), !serial, lang), {
          ask: false,
        });
      }
      return fileRequest({ serial, name, when, keep: true });
    }
    if (input.route.topic === "closing") {
      // Ready to buy, a keep / DP, how to pay (2026-10-27): a person closes,
      // and the task says who, what, which unit and at what price.
      const serial = pickSerial() ?? input.lastShown[0] ?? null;
      const { unit, price } = await closingUnit(serial);
      const how = [
        /\bcod\b/i.test(input.text) ? "mau COD" : null,
        u.when
          ? `datang ${jakartaVisitLabel(new Date(`${u.when}:00+07:00`))}`
          : null,
      ]
        .filter(Boolean)
        .join(" ");
      return handOver(
        "closing",
        closingTask({
          name: u.name ?? input.known.name,
          wants: input.route.rule === "keep" ? "keep" : "buy",
          unit,
          price,
          how: how || null,
          text: input.text,
        }),
        holdingMessage("closing", open, input.route.rule, input.dp),
        serial,
      );
    }
    const summary = routeSummary(
      input.route,
      input.text,
      input.known.name ?? u.name,
    );
    return handOver(
      input.route.topic,
      // A DP proof beside a waiting request is that request's DP: say so, so
      // the colleague approves the request with the DP (2026-10-27).
      input.route.rule === "dp_proof" && input.proposalOpen
        ? `${summary} · ${TASK_REASON.requestWaiting}`
        : summary,
      holdingMessage(input.route.topic, open, input.route.rule, input.dp),
    );
  }

  // A yes to "Mau DP sekarang kak?" (2026-11-25): they want to pay the DP,
  // and where to transfer is a colleague's to send — a closing task.
  if (dpAsked && saysYes(input.text) && !saysNo(input.text)) {
    const serial = pickSerial() ?? input.lastShown[0] ?? null;
    const { unit, price } = await closingUnit(serial);
    return handOver(
      "closing",
      closingTask({
        name: u.name ?? input.known.name,
        wants: "keep",
        unit,
        price,
        how: null,
        text: input.text,
      }),
      reply.dpYes(lang),
      serial,
    );
  }

  // --- 1b. Where the shop is: answered with the Maps link (2026-12-27) -----
  // A stock, price, photo or booking question that also asks where gets its
  // own answer, and the worker adds the address and link under it.
  if (
    asksShopLocation(input.text) &&
    u.query === null &&
    !["reserve", "ask_photo", "ask_price", "ask_stock", "browse"].includes(
      u.intent,
    )
  ) {
    return done(reply.shopLocation(lang), { ask: false, sources: ["store"] });
  }

  // --- 2. Remember what they said about themselves -------------------------
  if (ctx.profile) {
    const facts = profileFactsOf(u, input.text, input.lastReply ?? null);
    if (Object.keys(facts).length > 0) await call("remember_customer", facts);
  }
  /**
   * Their answer to the bot's own question, in words no table here knows
   * ("buat bisnis online" after "Rencananya buat apa kak?"): a `tell`, never
   * a hand-over (owner report 2026-10-27).
   */
  const selfAnswer =
    u.intent === "other" &&
    answersOwnQuestion(input.text, ctx.now, input.lastReply ?? null);

  /**
   * Have they said what they are after (owner, 2026-10-28)? A model, a
   * budget, a question about stock or price, wanting to buy, or something
   * about themselves. Until then a "hi", "ok" or "hmmm" is offered help,
   * never asked what the laptop is for — that read as demanding.
   */
  const interested =
    u.query !== null ||
    u.budgetMin !== null ||
    u.budgetMax !== null ||
    (
      [
        "ask_stock",
        "browse",
        "ask_price",
        "ask_photo",
        "reserve",
        "tell",
      ] as const
    ).some((i) => i === u.intent) ||
    selfAnswer ||
    asksToBuy(input.text) ||
    input.known.usage ||
    input.known.budget ||
    input.lastShown.length > 0 ||
    recent.slice(0, 3).some((r) => askedAboutNeeds(r));

  /**
   * Enough to recommend (owner, 2026-10-27): what it is for OR what they
   * want to spend, and something they are interested in. Past this the bot
   * stops asking and recommends.
   */
  const enough =
    (!lacks.usage || !lacks.budget) &&
    (u.query !== null || input.lastShown.length > 0);
  // Needs are asked BEFORE the first recommendation and never tacked onto
  // one after it (owner, 2026-10-28: "too forcing").
  const followUp = () =>
    enough || input.lastShown.length > 0 || !interested
      ? null
      : reply.nextQuestion(lacks, lang, recent);
  /**
   * An "ok", a "hmm", small talk — answered briefly, and the chat carried on
   * with one light question when there is one to ask (2026-11-16). "Hmm" is
   * hesitation, never agreement: no "Siap kak" to it.
   */
  const carryOn = (): RulesResult => {
    // "Ok" after a hand-over only says they read it: never a reminder that
    // the team is still checking (2026-11-16) — that is for "kak?".
    const waitingLine = isFiller(input.text) ? null : nudge();
    if (waitingLine) return done(waitingLine);
    if (isHesitant(input.text))
      return done(reply.hesitant(lang), { ask: false });
    if (!interested)
      return done(`${reply.ack(lang)} ${reply.offerHelp(lang)}`, {
        ask: false,
      });
    // Past the first recommendation the needs are not chased (2026-10-28),
    // except to carry the chat on while something waits on the team
    // (2026-11-16) — the moment the customer would otherwise just wait.
    if (followUp()) return done(reply.ack(lang));
    if (input.lastShown.length > 0)
      return done(reply.ackShown(lang), { ask: false });
    // Just asked about them and they only said "ok": no second question in
    // a row (owner, 2026-11-16: "not in every reply").
    if (recent.slice(0, 2).some((r) => askedAboutNeeds(r)))
      return done(reply.ack(lang), { ask: false });
    // Never "Mau aku cariin?" (owner, 2026-11-18): an "ok" is answered, not
    // asked for permission.
    return done(reply.ack(lang), { ask: false });
  };

  // A recommendation sends no photos (owner, 2026-11-16: photos only on
  // request — `ask_photo` below). This REVERSES 2026-10-28's "send them".
  const join = (...parts: Array<string | null>) =>
    parts.filter((p): p is string => Boolean(p)).join("\n\n");

  /**
   * A shelf search, answered as three: the best fit, a cheaper one and one
   * step up (2026-10-27). Out of stock, the closest units that are in, and
   * an offer to say when it is back.
   */
  const search = async (
    over: {
      readonly query?: string | null;
      readonly min?: number | null;
      readonly max?: number | null;
    } = {},
  ): Promise<RulesResult> => {
    const query = over.query ?? u.query;
    const min = over.min !== undefined ? over.min : u.budgetMin;
    const max = over.max !== undefined ? over.max : u.budgetMax;
    const hasBudget = min !== null || max !== null;
    // "Yg ramah di kantong dong, budgetnya gk banyak" (owner's chat,
    // 2026-11-16): they said what they want — the cheapest good one. Show
    // it, and ask one gentle thing; never "sebutin aja tipenya".
    const cheap = u.cheap && !query && !hasBudget;
    if (!query && !hasBudget && !cheap) return done(reply.whichUnit(lang));
    // "harga air m2, m3, dan m4" (2026-11-06): searched as ONE name it
    // matched nothing, and two of the three were on the shelf. Each chip is
    // its own search, and the reply says which are in and which are not.
    const chips = (query ?? "").split(" ").filter((w) => /^m[1-5]$/.test(w));
    if (query && chips.length >= 2) {
      const base = query
        .split(" ")
        .filter((w) => !/^m[1-5]$/.test(w))
        .join(" ");
      const found: ShownUnit[] = [];
      const missing: string[] = [];
      for (const chip of chips) {
        const best = unitsIn(
          await call("search_stock", {
            query: `${base} ${chip}`.trim(),
            ...(max !== null ? { maxPrice: max } : {}),
            sort: "cheapest",
          }),
        )[0];
        if (best) found.push(best);
        else missing.push(chip.toUpperCase());
      }
      if (found.length > 0) {
        shown.push(...found.map((x) => x.serial));
        return done(reply.perModel(found, missing, lang), {
          sources: ["stock"],
          ask: false,
        });
      }
    }
    const out = await call("search_stock", {
      query: query ?? "macbook",
      ...(min !== null && min !== max ? { minPrice: min } : {}),
      // "about 15jt" means up to a little over it.
      ...(max !== null
        ? { maxPrice: min === max ? Math.round(max * 1.1) : max }
        : {}),
      // Cheapest first with no budget (2026-11-06: "ada air m2?" led with the
      // newest 14,25jt unit and hid four cheaper ones); with one, the most
      // the budget buys.
      sort: hasBudget ? "priciest" : "cheapest",
    });
    const units = unitsIn(out);
    // One option above the main pick, when the shelf has one (2026-10-27).
    const stepUp = isShownUnit(out["stepUp"]) ? out["stepUp"] : null;
    if (units.length === 0) {
      // Out of stock: the closest units that are in, never a dead end — and
      // the offer to tell them when what they asked for arrives.
      // One first and one more at most (2026-10-27): a list reads like a
      // catalogue, and the template names only these two.
      const alternatives = unitsIn(out, "alternatives").slice(0, 2);
      const watch: WatchOffer | undefined =
        query && ctx.profile !== undefined
          ? {
              query,
              ...(max !== null ? { budget: max } : {}),
            }
          : undefined;
      const watchLine = watch ? reply.offerWatch(lang) : null;
      // "Mau aku cariin yang mirip?" — a yes runs the wider search (2026-11-09).
      if (alternatives.length === 0 && !watchLine && query)
        nextSearch =
          query
            .split(" ")
            .filter((w) => !/^(m[1-5]|i[3579]|\d)/.test(w))
            .join(" ") || "macbook";
      if (alternatives.length === 0)
        return done(
          watchLine
            ? join(reply.outOfStock(lang), watchLine)
            : reply.noStock(lang),
          { ask: !watch, ...(watch ? { watch } : {}) },
        );
      shown.push(...alternatives.map((x) => x.serial));
      if (stepUp) shown.push(stepUp.serial);
      const accessory = accessoryIn(out);
      return done(
        join(
          reply.alternatives(alternatives, lang),
          stepUp ? reply.stepUp(stepUp, lang) : null,
          accessory ? reply.accessory(accessory, lang) : null,
          watchLine ?? reply.afterOffer(lang),
        ),
        { sources: ["stock"], ask: false, ...(watch ? { watch } : {}) },
      );
    }
    // units[0] is the cheapest unit of the lowest grade of the variant that
    // fits, and otherGrades the rest of that variant (owner, 2026-10-28).
    const best = units[0]!;
    // "M1 2020" is an Air and a Pro (owner, 2026-12-22): a question naming
    // no line is answered with the first pick of each product.
    const otherModels = unitsIn(out, "otherModels");
    if (otherModels.length > 0) {
      shown.push(best.serial, ...otherModels.map((x) => x.serial));
      return done(reply.whichOne([best, ...otherModels], lang), {
        sources: ["stock"],
        ask: false,
      });
    }
    const otherGrades = unitsIn(out, "otherGrades");
    shown.push(best.serial);
    shown.push(...otherGrades.map((x) => x.serial));
    if (stepUp) shown.push(stepUp.serial);
    return done(
      join(
        reply.recommend(
          {
            best,
            otherGrades,
            stepUp,
            need:
              u.usage[0] ??
              (cheap ? "low budget" : null) ??
              input.known.usageText ??
              null,
            budgetMax: max ?? input.known.budgetMax ?? null,
            // "Yang paling pas buat kakak" only once there is something to fit.
            fitted:
              hasBudget ||
              u.usage.length > 0 ||
              u.apps.length > 0 ||
              input.known.usage ||
              input.known.budget,
          },
          lang,
        ),
        // Not when the bot asked the budget a moment ago and "yang murah aja"
        // WAS the answer (2026-11-17).
        cheap &&
          lacks.budget &&
          !recent.slice(0, 2).some((r) => askedNeed(r, "budget"))
          ? reply.lowBudgetAsk(lang)
          : otherGrades.length > 0 || stepUp
            ? null
            : reply.afterOffer(lang),
      ),
      { sources: ["stock"], ask: false },
    );
  };

  // --- 2b. Their answer to "Mau saya kabari kalau sudah ready?" -------------
  if (input.watchOffer && caps.stock && u.intent !== "ask_stock") {
    if (saysNo(input.text)) return done(reply.declined(lang), { ask: false });
    if (
      saysYes(input.text) &&
      (u.intent === "ack" || u.intent === "confirm" || u.intent === "other")
    ) {
      const out = await call("watch_stock", {
        query: input.watchOffer.query,
        ...(input.watchOffer.budget ? { budget: input.watchOffer.budget } : {}),
      });
      if (out["saved"] === true) return done(reply.watchSaved(lang));
    }
  }

  // --- 3. The intents rules can answer -------------------------------------
  /**
   * The unit a question is about (2026-10-28): the one picked or named by
   * serial; else, of the units just shown, the one whose name the message
   * mentions ("air m1 yg diatas"), or the only one; else the shelf's first
   * for the model named. Null when it cannot tell which.
   */
  const unitAskedAbout = async (): Promise<ShownUnit | null> => {
    const lookup = async (serial: string) => {
      const out = await call("check_serial", { serial });
      return out["found"] === true ? (out as unknown as ShownUnit) : null;
    };
    const picked = pickSerial();
    if (picked) return lookup(picked);
    if (input.lastShown.length > 0) {
      const words = (u.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const seen: ShownUnit[] = [];
      for (const serial of input.lastShown.slice(0, 6)) {
        const unit = await lookup(serial);
        if (unit) seen.push(unit);
      }
      const named = seen.find((x) => {
        const name = `${x.model ?? ""} ${x.variant ?? ""}`.toLowerCase();
        return words.length > 0 && words.every((w) => name.includes(w));
      });
      if (named) return named;
      if (words.length === 0 && seen.length > 0) return seen[0]!;
    }
    if (u.query)
      return unitsIn(await call("search_stock", { query: u.query }))[0] ?? null;
    return null;
  };

  // --- 2a. What delivery costs (owner follow-up, 2026-11-16) ------------------
  // General info — the approved delivery/COD answer when one fits — "the team
  // estimates it", and the address asked for. Never a figure of its own.
  if (asksDeliveryCost(input.text)) {
    // The owner's own answer about the SAME delivery word the customer used
    // ("cod", "ongkir", "kirim"…), from the closest few.
    const words = (input.text.toLowerCase().match(DELIVERY_WORDS) ?? []).map(
      (w) => w.replace(/nya$/, ""),
    );
    const kb = matchesFor(input.knowledge, input.text)
      .slice(0, 3)
      .find((m) =>
        (m.doc.question.toLowerCase().match(DELIVERY_WORDS) ?? []).some((w) =>
          words.includes(w.replace(/nya$/, "")),
        ),
      );
    const general = kb ? kb.doc.answer : null;
    return done(join(general, reply.deliveryInfo(lang)), {
      ask: false,
      sources: general && kb ? [kb.doc.handle] : ["rules"],
    });
  }

  // --- 2b'. The battery of a unit (owner's chat, 2026-10-28) -----------------
  // "Boleh minta cc battery health untuk unit air m1 yg diatas?" — its own
  // reading, never an approved answer about something else.
  if (caps.stock && asksBattery(input.text)) {
    const unit = await unitAskedAbout();
    if (!unit) return done(reply.whichUnit(lang), { ask: false });
    shown.push(unit.serial);
    const line = reply.batteryDetail(unit, lang);
    if (line) return done(line, { ask: false, sources: ["stock"] });
    return handOver(
      "unit_details",
      taskNote(
        "unit",
        `${unitLine(unit, "id", undefined, { variant: true })} (${unit.serial}), battery health belum dicatat`,
        input.text,
      ),
      reply.batteryCheck(lang),
      unit.serial,
    );
  }

  // --- 2c. How to buy / buy online, and the condition asked about ------------
  // (owner, 2026-10-28) The variant's listing, and what QC wrote.
  if (caps.stock && (asksBuyOnline(input.text) || asksCondition(input.text))) {
    const unit = await unitAskedAbout();
    if (unit) shown.push(unit.serial);
    if (asksBuyOnline(input.text))
      return done(reply.buyOnline(unit?.links, platformIn(input.text), lang), {
        ask: false,
        ...(unit ? { sources: ["stock"] } : {}),
      });
    if (unit)
      return done(reply.conditionDetail(unit, lang), {
        ask: false,
        sources: ["stock"],
      });
  }

  // --- a conversation in the middle of something (threadState, 2026-11-09) --
  // A booking given one detail per message: this one may be the time or the
  // name that was missing — a bare "Rina" answers "atas nama siapa?".
  // Only from a message about the booking: a stock or price question that
  // happens to carry a time is answered as what it is (final review). A
  // bare word is a name only right after the bot asked for one.
  const aboutBooking = ["ack", "confirm", "tell", "other", "reserve"].includes(
    u.intent,
  );
  // "besok jam 2 aku ke toko, air m2 masih ada?" asks about stock first: the
  // time goes on the draft, the question is answered, nothing is filed.
  const stockQuestion = Boolean(u.query) && isQuestion(input.text);
  if (prevBooking && stockQuestion && u.when)
    nextBooking = { ...prevBooking, when: u.when, age: 0 };
  const askedName =
    /\b(atas nama|nama(nya)?|whose name|under (whose|what) name)\b/i.test(
      plainText(input.lastReply),
    );
  if (
    prevBooking &&
    caps.reserve &&
    ctx.reserve &&
    !input.route &&
    aboutBooking &&
    !stockQuestion
  ) {
    const name =
      u.name ?? (prevBooking.name || !askedName ? null : bareName(input.text));
    if (u.when || name) {
      const merged: BookingDraft = {
        serial: prevBooking.serial,
        when: u.when ?? prevBooking.when,
        name: name ?? prevBooking.name ?? input.known.name ?? null,
        keep: prevBooking.keep,
        age: 0,
      };
      if (merged.when && merged.name)
        return fileRequest({
          serial: merged.serial,
          name: merged.name,
          when: merged.when,
          keep: merged.keep && merged.serial !== null,
        });
      nextBooking = merged;
      return done(
        merged.keep
          ? reply.askForKeep(
              { unit: !merged.serial, name: !merged.name, when: !merged.when },
              lang,
            )
          : reply.askForVisit(
              { unit: false, name: !merged.name, when: !merged.when },
              lang,
            ),
        { ask: false },
      );
    }
    if (saysNo(input.text)) nextBooking = null;
  }
  // A yes to "Mau aku cariin yang mirip?": the search that was offered.
  if (
    input.state?.pendingSearch &&
    caps.stock &&
    !input.route &&
    saysYes(input.text)
  )
    return search({ query: input.state.pendingSearch });

  switch (u.intent) {
    case "greeting":
      // Mid-conversation with something waiting, "halo kak?" is a nudge,
      // not a new customer: no second welcome.
      if (waiting.length > 0) return done(nudge() ?? reply.ack(lang));
      // A welcome and an offer to help — nothing asked about their needs
      // yet (owner, 2026-10-28). Never a second welcome in one chat.
      return done(
        input.lastReply
          ? reply.helloAgain(lang, input.lastReply)
          : `${reply.greeting(lang)}\n${reply.offerHelp(lang)}`,
        { ask: false },
      );

    case "thanks":
      return done(reply.thanks(lang));

    case "ack": {
      // A yes to "Mau saya carikan unit yang paling cocok?": do it, from
      // what the profile already says.
      if (
        !nudge() &&
        caps.stock &&
        plainText(input.lastReply).includes(
          plainText(reply.offerSearch(lang)),
        ) &&
        (input.known.budgetMax || input.known.budgetMin)
      )
        return search({
          query: null,
          min: input.known.budgetMin ?? null,
          max: input.known.budgetMax ?? null,
        });
      return carryOn();
    }

    case "tell":
    case "other":
      // "Hmm", "wkwk", "oh gitu" — nothing asked: answered here, never by
      // the AI and never handed over (2026-11-16).
      if (u.intent === "other" && isFiller(input.text)) return carryOn();
      if (u.intent === "other" && !selfAnswer) break;
      // "Mau macbook pro buat edit video" — a product AND a use: enough to
      // recommend, not "Mau aku cariin?" (2026-11-17).
      if (u.intent === "tell" && u.query && enough && caps.stock)
        return search();
      // Something to go on and nothing left to ask: recommend, never ask
      // permission to search (owner, 2026-11-18).
      if (!followUp() && caps.stock && (!lacks.usage || !lacks.budget))
        return search();
      return done(reply.noted(lang), followUp() ? {} : { ask: false });

    case "confirm": {
      // A yes while a request waits (2026-10-27): a person confirms it, never
      // the bot — `confirm_reservation` is not called any more.
      if (!caps.reserve || !ctx.reserve || !input.proposalOpen) break;
      return done(reply.requestPending(lang), { ask: false });
    }

    case "decline":
      return done(reply.declined(lang));

    case "ask_photo": {
      // Only words that ask for PHOTOS send them (2026-11-16): "liat
      // unitnya" may be a visit, and the worker sends no photo otherwise.
      // "Ada yang lain?" right after a unit was shown is a photo ask too —
      // `understand` makes it one only then.
      if (
        !caps.photos ||
        !(
          asksForPhotos(input.text, {
            unitInFocus: input.lastShown.length > 0,
          }) || u.another
        )
      )
        break;
      const serial = pickSerial();
      // "Ada yang lain?" (owner, 2026-11-12): a different unit of the model
      // they named, or of the one just shown — never the same pictures.
      const like = serial ?? input.lastShown[0] ?? null;
      const out = u.another
        ? u.query
          ? await call("find_unit_photos", { query: u.query, another: true })
          : like
            ? await call("find_unit_photos", { serial: like, another: true })
            : null
        : serial
          ? await call("unit_photos", { serial })
          : u.query
            ? await call("find_unit_photos", { query: u.query })
            : input.lastShown[0]
              ? await call("unit_photos", { serial: input.lastShown[0] })
              : null;
      if (!out) return done(reply.whichUnit(lang));
      if (out["onlyOne"] === true) {
        const model = typeof out["model"] === "string" ? out["model"] : "";
        const options = unitsIn(out, "alternatives").slice(0, 2);
        const withinBudget =
          u.budgetMax !== null || u.budgetMin !== null || input.known.budget;
        if (options.length === 0)
          return handOver(
            "recommendation",
            taskNote(
              "recommend",
              [
                shortName(model) || model,
                "cuma tinggal 1",
                withinBudget
                  ? "tidak ada pilihan lain dalam budget"
                  : "tidak ada pilihan lain",
              ]
                .filter(Boolean)
                .join(", "),
              input.text,
            ),
            join(reply.onlyThatLeft(model, lang), reply.findingOptions(lang)),
          );
        shown.push(...options.map((x) => x.serial));
        const stepUp = isShownUnit(out["stepUp"]) ? out["stepUp"] : null;
        if (stepUp) shown.push(stepUp.serial);
        const first = (
          out["alternatives"] as Array<Record<string, unknown>>
        )[0];
        const firstPhotos = Array.isArray(first?.["photoIds"])
          ? (first["photoIds"] as unknown[]).filter(
              (x): x is string => typeof x === "string",
            )
          : [];
        return done(
          join(
            reply.onlyThatLeft(model, lang),
            reply.otherOptions(options, withinBudget, lang),
            stepUp ? reply.stepUp(stepUp, lang) : null,
            reply.afterOffer(lang),
          ),
          {
            sources: ["stock"],
            ask: false,
            ...(firstPhotos.length > 0 ? { photos: firstPhotos } : {}),
          },
        );
      }
      const ids = Array.isArray(out["photoIds"])
        ? (out["photoIds"] as unknown[]).filter(
            (x): x is string => typeof x === "string",
          )
        : [];
      if (ids.length === 0)
        return handOver(
          "photos",
          taskNote(
            "photos",
            [serial ?? unitSubject(input.text), TASK_REASON.noPhotos]
              .filter(Boolean)
              .join(", "),
            input.text,
          ),
          reply.noPhotos(lang),
        );
      const unit: ShownUnit | null =
        typeof out["serial"] === "string"
          ? (out as unknown as ShownUnit)
          : null;
      if (unit) shown.push(unit.serial);
      return done(join(reply.photos(unit, lang), reply.afterOffer(lang)), {
        photos: ids,
        ask: false,
      });
    }

    case "reserve": {
      if (!caps.reserve || !ctx.reserve) break;
      // A time beside a stock question is the stock question (final review).
      if (stockQuestion && caps.stock) return search();
      // A REQUEST (2026-10-27): the units are what they want to see — or,
      // right after the DP rule was given, to keep — and a person approves.
      const serial =
        pickSerial() ?? input.lastShown[0] ?? prevBooking?.serial ?? null;
      const name = u.name ?? input.known.name ?? prevBooking?.name ?? null;
      const when = u.when ?? prevBooking?.when ?? null;
      const keep = (keepAsked || prevBooking?.keep === true) && serial !== null;
      const missing = { unit: false, name: !name, when: !when };
      if (missing.name || missing.when) {
        nextBooking = { serial, when, name, keep, age: 0 };
        return done(reply.askForVisit(missing, lang), { ask: false });
      }
      return fileRequest({ serial, name: name!, when: when!, keep });
    }

    case "ask_price": {
      if (!caps.stock) break;
      // "Berapa harganya?" right after a recommendation is the price of the
      // unit it led with (2026-11-17), not the whole shelf's range.
      // Not "jam berapa?" or "berapa lama?" — "berapa" alone asks those too.
      const aboutTime =
        /\b(jam|lama|hari|minggu|bulan|tahun|kali|siklus|persen|cycle)\b/i.test(
          input.text,
        );
      const serial =
        pickSerial() ??
        (u.query || aboutTime ? null : (input.lastShown[0] ?? null));
      if (serial) {
        const out = await call("check_serial", { serial });
        if (out["found"] === true && out["available"] === true) {
          shown.push(serial);
          if (typeof out["price"] !== "string")
            return handOver(
              "price",
              taskNote(
                "price",
                `${unitLine(out as unknown as ShownUnit, "id") || serial} (${serial}), ${TASK_REASON.noPrice}`,
                input.text,
              ),
            );
          return done(
            join(
              reply.price(out as unknown as ShownUnit, lang),
              reply.afterOffer(lang),
            ),
            { ask: false },
          );
        }
        return done(reply.noStock(lang));
      }
      if (!u.query) {
        // No model named (owner's chat, 2026-10-28: "rata rata harga brpan
        // si kak"): the shelf's own range, cheapest and dearest, then the
        // one question that narrows it.
        const out = await call("search_stock", {
          query: "macbook",
          sort: "cheapest",
        });
        const priced = [...unitsIn(out), ...unitsIn(out, "otherGrades")].filter(
          (x) => typeof x.price === "string" && x.price !== "",
        );
        const value = (x: ShownUnit) =>
          Number(String(x.price).replace(/\D/g, ""));
        if (priced.length === 0) return done(reply.whichUnit(lang));
        const cheapest = priced.reduce((a, b) => (value(b) < value(a) ? b : a));
        const dearest = unitsIn(
          await call("search_stock", { query: "macbook", sort: "priciest" }),
        )
          .filter((x) => typeof x.price === "string" && x.price !== "")
          .reduce<ShownUnit>((a, b) => (value(b) > value(a) ? b : a), cheapest);
        return done(reply.priceRange(cheapest, dearest, lang), {
          sources: ["stock"],
        });
      }
      return search();
    }

    case "ask_stock":
    case "browse":
      if (!caps.stock) break;
      // "Mau cari macbook" names no model and says nothing about what it is
      // for or what they can spend (owner, 2026-11-17: "too know it all"):
      // the cheapest unit on the shelf is not an answer to that. Ask, once
      // each, what it is for and then the budget — the owner's "usage →
      // budget, then stop" — and only then recommend. A model ("ada air
      // m2?") is a stock question and is answered at once.
      if (
        genericQuery(u.query) &&
        input.lastShown.length === 0 &&
        lacks.budget &&
        !input.known.budget
      ) {
        const ask = reply.nextQuestion(lacks, lang, recent);
        if (ask) return done(`${reply.ack(lang)}\n\n${ask}`, { ask: false });
      }
      return search();

    default:
      break;
  }

  // --- 4. The owner's own answer, word for word -----------------------------
  // Objections — warranty, condition, COD, payment, trade-in — are answered
  // from here and nowhere else (2026-10-27).
  // Only when it is the SAME question (2026-10-28): a strong match alone
  // pasted the spare-parts answer under a battery question.
  const [best] = matchesFor(input.knowledge, input.text);
  if (
    best &&
    isStrongMatch(best) &&
    sameQuestion(best.doc.question, input.text)
  )
    return done(best.doc.answer, { sources: [best.doc.handle] });

  // --- 5. What no rule covers: AI if configured, else a person --------------
  if (input.ai) {
    const { result, calls } = await input.ai(input.focus);
    for (const c of calls) {
      cost += costMicros(c);
      trace.push({
        agent: "ADVISOR",
        model: c.model,
        tool: null,
        ok: result !== null,
        ms: c.ms,
        inputTokens: c.inputTokens + c.cachedTokens + c.cacheWriteTokens,
        cachedTokens: c.cachedTokens,
        outputTokens: c.outputTokens,
      });
    }
    if (result) {
      const { reply: text, ...rest } = result;
      return done(text, {
        ...rest,
        usedAi: true,
        escalate: result.handoff?.topic ?? null,
      });
    }
  }
  // No rule, no approved answer, no AI (2026-10-27, owner: *"it escalates
  // too much"*): a statement or small talk ("wkwk", "oh gitu", "lagi liat2
  // aja") keeps the conversation going with the next discovery question. Only
  // a QUESTION nothing here can answer goes to a person.
  if (!isQuestion(input.text)) return carryOn();
  return handOver("other", taskNote("reply", TASK_REASON.noAnswer, input.text));
}
