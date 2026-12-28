/**
 * The conversation loop: a few Claude tool-use round trips per customer turn,
 * ending in exactly one of two ways — an answer with its sources, or a person.
 *
 * ## The shape of a turn (2026-09-18)
 *
 * The shop runs this app in parallel with B2Soft, and production does not
 * hold the real stock or prices (policy.ts says why and what follows). So the
 * bot answers only from the owner's approved answers, the shop's own facts and
 * the catalogue, and every turn must END with a tool:
 *
 *  - `reply` — the words, and the sources they rest on (`K7`, `store`,
 *    `catalog`, or `greeting` for a hello with no facts in it);
 *  - `handoff_to_staff` — a topic, a note for the colleague, and a short line
 *    for the customer.
 *
 * `tool_choice: any` makes the model pick one of the tools every step, so a
 * free-text answer with nothing behind it cannot happen by accident. The
 * lookups (`search_knowledge`, `lookup_catalog`) run in between.
 *
 * ## Haiku 5.5 (2026-10-22)
 *
 * The model is `claude-haiku-5-5` unless `CHATBOT_MODEL` says otherwise
 * (`AnthropicEnv.model`). What moving off Haiku 4.5 changed here:
 *
 *  - Forced `tool_choice: any` is KEPT. Haiku 5.5 accepts it; the price is
 *    that a forced call skips thinking. That is the trade wanted: "every turn
 *    ends in reply or handoff_to_staff" is a guarantee the API keeps, where
 *    `auto` would turn it into a prompt instruction plus a plain-text fallback
 *    (the Sonnet path below). The facts come from the sources and the checks
 *    in `checkReply`, not from reasoning, so thinking buys this loop little.
 *  - Thinking is adaptive and on by default, so a response may still START
 *    with `thinking` blocks (an `auto` caller, or a future model): content is
 *    read by `type`, never `content[0]`, and the assistant turn is pushed
 *    back with its blocks unmodified before the tool results.
 *  - Thinking counts toward `max_tokens`, hence 4,096 rather than 1,024, and
 *    `effort: low` on every call — the guide's level for chat.
 *  - No `temperature` (Haiku 5.5 refuses anything but the default), no
 *    prefill, no `budget_tokens`.
 *  - The same text is ~30% more tokens on its tokenizer; `costMicros`
 *    (agents.ts) prices it at $0.10 / $0.50 per MTok, ten times less.
 *
 * Two checks sit outside the model, and neither trusts it:
 *
 *  - A message `routeMessage` already sent to a person (the stock or price of
 *    a named machine, a battery-health question, a booking…) is offered no
 *    `reply` tool at all: the only way to end that turn is a hand-over.
 *  - A reply is checked against what it cites (`checkReply`): no source, a
 *    source that does not exist, a rupiah figure or an availability claim the
 *    source does not contain — and the reply becomes a hand-over instead,
 *    with a fixed holding line rather than the model's words.
 *
 * The loop is dormant without a credential and fail-soft on any error: it
 * returns `null`, the caller reports why, and the inbox keeps working with a
 * human answering. A chat page that shows a stack trace when the API key
 * expires is worse than one that says "the bot is off, reply yourself".
 */

import type Anthropic from "@anthropic-ai/sdk";
import type { PrismaClient } from "@nusantara/db";
import { formatRupiah } from "@nusantara/domain";
import type { KnowledgeBase } from "./knowledge.js";
import type { ToolDispatch } from "./agentApi.js";
import {
  asksBattery,
  asksForPerson,
  asksForPhotos,
  checkHoldingMessage,
  covers,
  effectiveCapabilities,
  deliveryFigureUnvouched,
  checkReply,
  TRIMMABLE,
  trimToVouched,
  mentionsAdmin,
  withoutAdminMention,
  claimPhrase,
  dpKeepLine,
  holdingMessage,
  isHandoffTopic,
  modelTokens,
  offersPhotos,
  PARALLEL_CAPABILITIES,
  withoutPhotoOffer,
  type AgentCapabilities,
  type DpTerms,
  type HandoffTopic,
  isClosingAck,
  type ReplyProblem,
  type Route,
  type StockFact,
} from "./policy.js";
import type { AgentPrompt } from "./prompt.js";
import {
  detectLanguage,
  photoLineHandles,
  sanitiseReply,
  unleakToolInput,
  withoutShopTags,
} from "./sanitise.js";
import { reply as ruleReply, shortPrice } from "./rules/replies.js";
import { calculate } from "./calc.js";
import {
  isFiller,
  isHesitant,
  profileFactsOf,
  understand,
} from "./rules/understand.js";
import {
  dispatchTool,
  storeOpenAt,
  toolsFor,
  visitRequestGate,
  type ToolContext,
} from "./tools.js";
import {
  TASK_REASON,
  clipQuote,
  heldReplyTask,
  needOfTopic,
  routeSummary,
  taskNote,
  unitSubject,
} from "./tasks.js";

/**
 * The client, structurally.
 *
 * `apps/worker` has no `@anthropic-ai/sdk` dependency and should not grow one
 * just to name a type in a test. This is the whole surface `converse` uses, so
 * a fake is a bare object literal — the same shape the fetch stubs elsewhere
 * take, and the reason none of these tests need a module mock.
 */
export interface AgentClient {
  readonly messages: {
    /**
     * `options` is the SDK's own request options, of which the guard
     * (liveness.ts `guardClient`) passes a signal, a timeout and no retries
     * of its own. A fake may ignore it.
     */
    create(
      args: CreateArgs,
      options?: {
        signal?: AbortSignal;
        timeout?: number;
        maxRetries?: number;
      },
    ): Promise<{
      content: Anthropic.ContentBlock[];
      stop_reason?: string | null;
      /** Absent from a test's fake; read as zeros. */
      usage?: Partial<{
        input_tokens: number;
        output_tokens: number;
        cache_read_input_tokens: number | null;
        cache_creation_input_tokens: number | null;
      }> | null;
    }>;
  };
}

/** What every call to the model looks like. Recorded verbatim by the tests. */
export interface CreateArgs {
  model: string;
  max_tokens: number;
  system: string | Anthropic.TextBlockParam[];
  messages: Anthropic.MessageParam[];
  tools?: Anthropic.Tool[];
  tool_choice?: Anthropic.ToolChoice;
  /**
   * Chatbot v2: effort for the Sonnet 5.5 agents, and the Router's JSON
   * schema. Absent on every v1 call.
   */
  output_config?: {
    effort?: "low" | "medium" | "high";
    format?: { type: "json_schema"; schema: Record<string, unknown> };
  };
}

/** One model call's cost and time, for the run's trace (`AgentRunStep`). */
export interface CallUsage {
  readonly model: string;
  readonly ms: number;
  readonly inputTokens: number;
  readonly cachedTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
}

/** Read a response's usage, tolerating a fake with none. */
export function usageOf(
  model: string,
  ms: number,
  usage: Awaited<ReturnType<AgentClient["messages"]["create"]>>["usage"],
): CallUsage {
  return {
    model,
    ms,
    inputTokens: usage?.input_tokens ?? 0,
    cachedTokens: usage?.cache_read_input_tokens ?? 0,
    cacheWriteTokens: usage?.cache_creation_input_tokens ?? 0,
    outputTokens: usage?.output_tokens ?? 0,
  };
}

/**
 * The model behind the conversation. Haiku: the facts come from the owner's
 * answers and the shop's own records, not from the model's memory, so the job
 * here is choosing the right answer, phrasing it and knowing when to hand
 * over — which the small model does well and cheaply.
 *
 * The default only: `CHATBOT_MODEL` in the environment overrides it without a
 * release (`readAnthropicEnv`), and the worker and the API pass it as `model`.
 */
export const AGENT_MODEL = "claude-haiku-5-5";

/** Lookup round-trips allowed before the turn is handed to a person. */
export const MAX_STEPS = 4;

/**
 * Room for the owner's longest answer (the app list) plus the tool wrapper —
 * and for thinking, which counts toward the cap on Haiku 5.5. A forced tool
 * call skips thinking, but a cap sized for Haiku 4.5 would cut off the same
 * answer: the newer tokenizer spends ~30% more tokens on the same words.
 */
export const MAX_TOKENS = 4_096;

/**
 * How hard the model thinks. `low` is the migration guide's level for chat,
 * and this loop's quality lives in its sources and its checks.
 */
export const EFFORT = "low" as const;

/**
 * `output_config.effort` for a model that takes it, nothing for one that
 * does not. Haiku 4.5 answers the parameter with a 400 ("This model does not
 * support the effort parameter"), and Haiku 4.5 is what an OAuth token runs
 * on (`OAUTH_MODEL`, anthropic.ts) — so sending it unconditionally turned
 * every turn of an OAuth-run bot into a hand-over.
 */
export function effortConfig(model: string): {
  output_config?: { effort: typeof EFFORT };
} {
  return /^claude-(?:(?:opus|sonnet|haiku|fable)-5|opus-4-[5-9]|sonnet-4-6)/.test(
    model,
  )
    ? { output_config: { effort: EFFORT } }
    : {};
}

export interface ConverseTurn {
  readonly role: "user" | "assistant";
  readonly text: string;
}

export interface ConverseInput {
  /**
   * Tasks open for a colleague on this thread (the worker's `waitingTasks`).
   * Present, a reply promising the team's work with none open is refused.
   */
  readonly openTasks?: number;
  /** Their topics (`staf:photos` → "photos"), when known. */
  readonly openTopics?: readonly string[];
  readonly client: AgentClient;
  readonly db: PrismaClient;
  /**
   * Who is talking and what this caller may do. The sender's identity lives
   * here rather than in any tool's arguments, so nothing a customer writes can
   * retarget a lookup.
   */
  readonly ctx: ToolContext;
  /** `buildAgentPrompt`'s two parts: the cached one, then the per-turn one. */
  readonly prompt: AgentPrompt;
  /** The thread so far, oldest first. The last turn is the customer's. */
  readonly turns: readonly ConverseTurn[];
  /** The pass's approved answers, so a cited `K7` resolves and is checked. */
  readonly knowledge: KnowledgeBase;
  /** The shop facts text the prompt carries, so a `store` citation is checked. */
  readonly storeFacts: string;
  /**
   * The DP rule from the shop's settings (2026-10-27) — what a keep is told,
   * and the one figure a hand-over line may name without a source.
   */
  readonly dp?: DpTerms;
  /** Set when policy.ts routed this message to a person before the model saw it. */
  readonly route?: Route | null;
  /** A note for the model beside the customer's latest message — the likeliest answers. */
  readonly hint?: string;
  /**
   * What the bot may do for itself (policy.ts). Defaults to the 2026-09-18
   * design, so a caller that has not thought about it gets the cautious one.
   */
  readonly capabilities?: AgentCapabilities;
  /**
   * Called with whatever the SDK threw before this loop gives up.
   *
   * The loop still fails soft — the caller gets `null` and the inbox keeps
   * working — but "fail soft" and "fail silently" are not the same thing. A
   * 401 from an expired token and a 429 from a rate limit would otherwise
   * produce the identical blank screen.
   */
  readonly onError?: (err: unknown) => void;
  /**
   * Where a tool call goes. Absent, `dispatchTool` runs it here against `db`.
   * The worker passes `agentApiDispatch` (agentApi.ts) when the agent API is
   * configured, so the POS tools run behind `/api/agent/v1` under a token
   * that names this thread's customer and nobody else (chatbot v2 step 3).
   */
  readonly dispatch?: ToolDispatch;
  /**
   * Chatbot v2 — the Sales Advisor is this loop with these set. All absent,
   * the loop is the v1 agent, unchanged.
   */
  /** The model. Defaults to `AGENT_MODEL`. */
  readonly model?: string;
  /**
   * `tool_choice: any` (the default). Sonnet 5.5 refuses a forced tool
   * choice, so the Advisor runs on `auto` with effort low; a turn that ends
   * in plain text is then read as a reply citing only `greeting`, which
   * `checkReply` still holds to — no figure, no stock claim.
   */
  readonly forcedToolUse?: boolean;
  /** Tools this caller may not see, whatever the switches say. */
  readonly excludeTools?: ReadonlySet<string>;
  /** What the Operations agent found, so a reply may cite `stock` and send its photos. */
  readonly preloaded?: {
    readonly stockFacts: readonly StockFact[];
    readonly stockLooked: boolean;
    readonly photoIds: readonly string[];
    readonly bookings: readonly BookingWrite[];
    /** Put beside the customer's message, fenced like every shop note. */
    readonly note: string;
  };
  /** Called after every model call with its tokens and time. */
  readonly onCall?: (usage: CallUsage) => void;
  /**
   * Something of this customer's is already with a colleague and the bot's
   * last reply told them so (2026-10-27). ⚠️ Read by nothing since
   * 2026-11-16: a topic's line is said once per conversation and the worker's
   * last step (voice.ts) drops a repeat, which replaced the shorter "passed
   * that on too". Kept so a caller that still passes it compiles.
   */
  readonly alreadyTold?: boolean;
  /**
   * The customer's message only tells the bot about themselves — what it is
   * for, a budget, a preference — in answer to its own question
   * (`answersOwnQuestion`, 2026-10-27). It is saved by code, the model is
   * told to carry on, a hand-over is pushed back once, and a turn that would
   * still end with a person ends with a short "noted" and a yes-question
   * instead: "Buat nyatet aja sih" and "Kuliah" went to a colleague as "Not
   * in the answers".
   */
  readonly selfAnswer?: boolean;
  /** The bot's previous reply, so a short answer to "buat apa?" is kept as the use case. */
  readonly lastReply?: string | null;
  /** A unit was shown in this chat just before: "liat dong" means its photos. */
  readonly unitInFocus?: boolean;
}

export interface ConverseHandoff {
  readonly topic: HandoffTopic;
  /** For the colleague, from the model or from the refusal that forced it. */
  readonly summary: string;
  /** The unit it is about, when the model named one (a stock lookup's serial). */
  readonly serial?: string;
  /** Why the code, not the model, handed it over — for the log. */
  readonly forcedBy?: "route" | ReplyProblem | "no_terminal_tool";
}

export interface ConverseResult {
  /** Sanitised — exactly what will be sent. */
  readonly reply: string;
  /** What the model wrote before sanitising, or the fixed line that replaced it. */
  readonly rawReply: string;
  /** Which tools ran, in order. Surfaced in the UI so staff can see the grounding. */
  readonly toolsUsed: string[];
  readonly steps: number;
  /** What the answer rests on: approved-answer handles, `store`, `catalog`, `stock`, `greeting`. */
  readonly sources: string[];
  /**
   * Photo handles the answer asked to send (`UnitNotePhoto.id`), in order.
   *
   * The worker turns each into its own outbox row after the text. They are
   * never fetched here: an image in this loop would be an image in the prompt
   * cache, and the model has no business seeing one it is only forwarding.
   */
  readonly photos?: string[];
  /** Set when the turn ended with a person. The caller stamps PERLU_STAF. */
  readonly handoff?: ConverseHandoff;
  /**
   * Serials of the units this reply named, in order (2026-10-27) — what
   * "yang kedua", the visit reminder and the lead nudge read back
   * (`lastShownUnits`). A unit counts when its price, or failing that its
   * model, is in the words sent.
   */
  readonly shown?: readonly string[];
  /**
   * The bookings this turn committed, whatever became of the reply. A hold is
   * its own transaction, so it stands even when the words that would have
   * announced it are refused — and the caller must be able to see it.
   */
  readonly bookings?: readonly BookingWrite[];
}

/** A booking write that succeeded this turn. */
export interface BookingWrite {
  /** `book_visit` since 2026-10-27: a visit, which holds nothing. */
  readonly tool:
    | "book_visit"
    | "reschedule_reservation"
    | "cancel_reservation"
    // A reservation REQUEST (2026-10-27): `code` is the request's id, never
    // shown — the customer is told it is noted, not given a code.
    | "propose_reservation";
  readonly code: string;
  readonly when?: string;
}

const str = (v: unknown): v is string => typeof v === "string" && v !== "";
const digitsOf = (price: unknown): string[] =>
  str(price) ? [price.replace(/\D/g, "")].filter(Boolean) : [];

/**
 * What a stock lookup said, as facts (policy.ts `StockFact`) rather than as
 * text. `checkReply` used to search the JSON for the word "available", which
 * `{"available": false}` contains (audit 2026-09-29).
 */
export function stockFactsOf(tool: string, output: unknown): StockFact[] {
  if (output === null || typeof output !== "object") return [];
  const o = output as Record<string, unknown>;
  const unit = (u: unknown, available: boolean): StockFact[] => {
    if (u === null || typeof u !== "object") return [];
    const r = u as Record<string, unknown>;
    const name = [r["model"], r["variant"]].filter(str).join(" ");
    const left = r["left"];
    const photos = r["photos"];
    const links = Object.values(
      (r["links"] ?? {}) as Record<string, unknown>,
    ).filter(str);
    return name
      ? [
          {
            label: name,
            ...(str(r["serial"]) ? { serial: r["serial"] } : {}),
            available,
            prices: digitsOf(r["price"]),
            // "Tinggal 1 unit" may rest on this and on nothing else.
            ...(typeof left === "number" ? { count: left } : {}),
            // "Mau lihat fotonya?" only where there is something to show.
            ...(typeof photos === "number" ? { photos } : {}),
            ...(links.length > 0 ? { links } : {}),
          },
        ]
      : [];
  };
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  switch (tool) {
    case "search_stock":
      // The closest units in stock when nothing matched, the one step up,
      // and a fitting accessory (2026-10-27) are all on the shelf too: a
      // reply may quote them, and only at the price this lookup gave.
      return [
        ...list(o["units"]),
        ...list(o["otherGrades"]),
        ...list(o["otherModels"]),
        ...list(o["otherModels"]),
        ...list(o["alternatives"]),
        ...(o["stepUp"] ? [o["stepUp"]] : []),
        ...(o["accessory"] ? [o["accessory"]] : []),
      ]
        .flatMap((u) => unit(u, true))
        .concat(
          // The broad search's per-model lines (2026-11-23): there, and from
          // what price — never how many are left.
          list(o["models"]).flatMap((m) => {
            const r = (m ?? {}) as Record<string, unknown>;
            if (!str(r["model"])) return [];
            return [
              {
                label: String(r["model"]),
                available:
                  typeof r["available"] === "number" && r["available"] > 0,
                prices: [
                  ...digitsOf(r["priceFrom"]),
                  ...digitsOf(r["priceTo"]),
                ],
              },
            ];
          }),
        );
    case "check_serial":
      return o["found"] === true ? unit(o, o["available"] === true) : [];
    case "find_unit_photos":
      // "Ada yang lain?" on the last of a model (2026-11-12) answers with the
      // closest units in stock and a step up: on the shelf, at these prices.
      return [
        ...(str(o["serial"]) ? [o] : []),
        ...list(o["alternatives"]),
        ...(o["stepUp"] ? [o["stepUp"]] : []),
      ].flatMap((u) => unit(u, true));
    case "browse_catalog":
      return list(o["categories"]).flatMap((c) => {
        const cat = (c ?? {}) as Record<string, unknown>;
        return list(cat["models"]).flatMap((m) => {
          const r = (m ?? {}) as Record<string, unknown>;
          if (!str(r["model"])) return [];
          return [
            {
              label:
                `${str(cat["category"]) ? cat["category"] : ""} ${r["model"]}`.trim(),
              available:
                typeof r["available"] === "number" && r["available"] > 0,
              prices: [...digitsOf(r["priceFrom"]), ...digitsOf(r["priceTo"])],
            },
          ];
        });
      });
    default:
      return [];
  }
}

/**
 * A request has no code the customer sees, so the code test above never
 * matches it; a reply that already says it was noted has told them
 * (2026-11-06: "aku catat" went out twice in one message).
 */
function announcesRequest(b: BookingWrite, message: string): boolean {
  return (
    b.tool === "propose_reservation" &&
    /\b(catat|dicatat|noted)\b/i.test(message)
  );
}

/** The fixed line that tells a customer about a booking the bot made. */
function bookingLine(b: BookingWrite): string {
  if (b.tool === "propose_reservation")
    return "Siap kak, aku catat ya. Nanti tim kami konfirmasi.";
  if (b.tool === "cancel_reservation")
    return `Booking ${b.code} sudah kami batalkan ya kak.`;
  const when = b.when ? ` untuk ${b.when} WIB` : "";
  return b.tool === "reschedule_reservation"
    ? `Booking ${b.code} sudah kami pindahkan${when} ya kak.`
    : // A visit holds nothing (2026-10-27): never "unitnya kami tahan".
      `Jadwal datangnya sudah kami catat dengan kode booking ${b.code}${when} ya kak.`;
}

/**
 * The shop's note for a "keep it for me" while bookings are on (2026-10-27):
 * not a hand-over any more, but a reservation REQUEST the bot files and a
 * person approves. The DP rule is said word for word.
 */
export function keepRequestNote(dp?: DpTerms): string {
  return (
    "They want a unit KEPT for them. This is not a hand-over: file a reservation request with " +
    "propose_reservation (keep: true) for the unit they mean, once you know when they will come " +
    "or pay and the name it is under — ask for whichever is missing, never invent one. Then say " +
    "it is noted and the team will confirm, and give the DP rule exactly: " +
    `"${dpKeepLine(dp)}". Never say the unit is held or booked.`
  );
}

const TERMINAL = new Set(["reply", "handoff_to_staff"]);

/**
 * The only things a person must take (owner, 2026-10-27: *"it escalates too
 * much, it is not smart enough to make the decision"*): a payment or DP
 * proof, a real offer or bargain, committing to a unit or asking to keep one,
 * a complaint or warranty claim, a photo or file the customer sent — and a
 * customer who insists on a person. A unit with no price in the POS is the
 * one more (topic price WITH its serial): nobody can quote it.
 */
const HANDOVER_CASES = new Set<string>([
  "order_payment",
  "negotiation",
  "closing",
  "complaint",
  "warranty_claim",
  "media",
  "human",
  // The owner's list of 2026-11-16: a video or phone call, servicing and
  // past purchases, and a unit's defects or more detailed photos than the
  // ones sent. Not shipping_quote (follow-up the same day): the cost question
  // is the bot's, and the ADDRESS is routed by code; a model hand-over of
  // one the code missed is sent back once, and stands if it insists.
  "video_call",
  "service",
  "unit_details",
]);

/**
 * Hand-over topics where a person adds nothing the bot cannot say itself, so
 * a second hand-over of one gets a forced reply instead (MR01 re-test,
 * 2026-11-23). Others — a trade-in valuation, a shipping quote — keep the
 * model's judgement when it insists.
 */
const FORCEABLE = new Set<string>([
  "other",
  "stock",
  "price",
  "recommendation",
  "human",
]);

/** What a hand-over outside those cases is told, once. */
const NOT_THESE_CASES =
  "Not handed over: a person takes only a payment or DP proof, a real offer or bargain on a " +
  "unit, committing to buy or keep a unit, a complaint, warranty, servicing or a past purchase, " +
  "a video or phone call, a delivery address they gave (a delivery cost QUESTION is yours: " +
  "general info, the team estimates it, ask for the address), a unit's defects or more " +
  "detailed photos, a photo " +
  "or file the customer sent, or a customer who asks for a person. Answer this yourself from " +
  "the shelf, the approved " +
  "answers, the shop facts or the conversation; if their meaning is unclear, reply with ONE " +
  "short question to find out. Hand over again only if it truly is one of those cases.";

/** What a hand-over of an answer to the bot's own question is told (2026-10-27). */
const NOT_A_HANDOFF =
  "Not a hand-over: the customer is answering your own question about what they need. It is " +
  "saved. Use reply — recommend from search_stock if you know enough, otherwise ask the next " +
  'question — citing "chat" (and "stock" if you looked).';

/** A unit a stock lookup returned this turn: its serial, name and price digits. */
interface SeenUnit {
  readonly serial: string;
  readonly label: string;
  readonly price: string | null;
}

/** Every unit a stock tool's output names, in the order it names them. */
function unitsSeen(tool: string, output: unknown): SeenUnit[] {
  if (output === null || typeof output !== "object") return [];
  const o = output as Record<string, unknown>;
  const one = (u: unknown): SeenUnit[] => {
    if (u === null || typeof u !== "object") return [];
    const r = u as Record<string, unknown>;
    if (!str(r["serial"])) return [];
    return [
      {
        serial: r["serial"],
        label: [r["model"], r["variant"]].filter(str).join(" "),
        price: digitsOf(r["price"])[0] ?? null,
      },
    ];
  };
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  if (tool === "search_stock")
    return [
      ...list(o["units"]),
      ...list(o["otherGrades"]),
      ...list(o["otherModels"]),
      ...list(o["alternatives"]),
      ...(o["stepUp"] ? [o["stepUp"]] : []),
    ].flatMap(one);
  if (tool === "check_serial" || tool === "find_unit_photos") return one(o);
  return [];
}

/** The units a reply actually names, out of those the lookups returned. */
function shownIn(message: string, seen: readonly SeenUnit[]): string[] {
  const digits = amountSpansDigits(message);
  const words = new Set(modelTokens(message));
  const out: string[] = [];
  for (const u of seen) {
    if (out.includes(u.serial)) continue;
    const byPrice = u.price !== null && digits.has(u.price);
    const own = modelTokens(u.label);
    const byName =
      u.price === null && own.length > 0 && own.every((t) => words.has(t));
    if (byPrice || byName) out.push(u.serial);
  }
  return out.slice(0, 6);
}

/** Every run of digits in a text, separators removed — "Rp11.900.000" → 11900000. */
function amountSpansDigits(text: string): Set<string> {
  return new Set(
    [...text.matchAll(/\d[\d.,]*/g)].map((m) => m[0].replace(/[.,]/g, "")),
  );
}

/** The handles a `unit_photos` result offered, read back defensively. */
export function photoIdsIn(output: unknown): string[] {
  if (output === null || typeof output !== "object") return [];
  const o = output as {
    photoIds?: unknown;
    alternatives?: unknown;
    stepUp?: unknown;
  };
  const own = (v: unknown): string[] => {
    const ids = (v as { photoIds?: unknown } | null)?.photoIds;
    return Array.isArray(ids)
      ? ids.filter((x): x is string => typeof x === "string" && x !== "")
      : [];
  };
  // The last of a model answers with other units, each with its own handles
  // (find_unit_photos, 2026-11-12): any of them may be sent this turn.
  return [
    ...own(o),
    ...(Array.isArray(o.alternatives) ? o.alternatives.flatMap(own) : []),
    ...(o.stepUp ? own(o.stepUp) : []),
  ];
}

/** One short line, trimmed, for the colleague's note. */
const note = (v: unknown, fallback: string): string => {
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  return (s || fallback).slice(0, 240);
};

/**
 * What the model may cite for a reply that rests on the conversation itself —
 * small talk, a thank-you, what the customer told us in this chat — rather
 * than on a source with facts in it (2026-10-27). The owner's "masih ingat gk
 * aku siapa" was handed to a person because no source fitted. `chat` is the
 * word the prompt teaches; the rest are what a model reaches for instead.
 */
const CHAT_SOURCES = new Set([
  "chat",
  "conversation",
  "percakapan",
  "smalltalk",
  "small_talk",
  "profile",
  "customer",
  "memory",
  "history",
  "none",
]);

/** A battery hand-over, sent back once (2026-11-20). */
const BATTERY_ON_SHELF =
  "Not handed over: a unit's battery health and cycle count are in its search_stock / " +
  "check_serial result (batteryHealth, cycleCount). Look the unit up and answer with its " +
  "reading. Only a request for a PHOTO of the battery screen goes to a colleague.";

/**
 * Words saying somebody is on it: checking, confirming, asking, passing it
 * on. A hand-over line without one tells the customer nothing.
 */
const NEXT_STEP =
  /\b(cek|cekin|cekkan|dicek|ngecek|konfirmasi|dikonfirmasi|tanya(?:in|kan)?|ditanya(?:in|kan)?|nanya|mintain|dimintain|sambung\w*|kabar(?:in|i|kan)?|dikabarin|bantu|dibantu|siap(?:in|kan)|disiapin|teruskan|terusin|diteruskan|proses|tim|owner|teknisi|admin|team|check|confirm|ask|pass)\b/i;

/** The first word of an answer: yes, no, there is, not yet, already… */
const ANSWER_START =
  /^\s*(?:(?:halo|hai|oke|okee|okay|ok|siap|siapp)\s+)?(?:kak|ka|kakak)?[\s,!]*(?:iya+|ya|yap|yup|yes|no|bisa|ada|tidak|tdk|gak|ga|nggak|enggak|belum|blm|sudah|udah|ready|betul|benar|bener|boleh(?!\s+minta)|oke|okee|okay|ok|siap|harganya|stoknya|baterainya)\b/i;

const ECHO_STOP = new Set(
  "kak kakak ka min ya yaa yg yang untuk utk buat dan atau di ke dari ini itu nya aku saya kami kita dong deh sih ga gak nggak ada mau boleh bisa udah sudah".split(
    " ",
  ),
);
const echoWords = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !ECHO_STOP.has(w));

/**
 * Is a message mostly the customer's own words back to them (2026-11-20)?
 * Four content words or more, at least `share` of them theirs, and no figure
 * they did not give — a reply carrying a new number is an answer.
 */
export function echoesCustomer(
  message: string,
  customerText: string,
  share = 0.6,
): boolean {
  const mine = echoWords(message);
  if (mine.length < 5) return false;
  // "Iya kak, buka tiap hari" to "tokonya buka tiap hari?" is an answer that
  // happens to reuse their words (worker tests, 2026-11-20): one that opens
  // with an answer word is never an echo.
  // …unless it is itself a question: "Bisa dibantu pindahin data dari
  // laptop lama kak?" is their question asked back (MR01 re-test row 181).
  if (ANSWER_START.test(message) && !/\?\s*$/.test(message.trim()))
    return false;
  const theirDigits = new Set(customerText.match(/\d+/g) ?? []);
  if ((message.match(/\d+/g) ?? []).some((d) => !theirDigits.has(d)))
    return false;
  const theirs = new Set(echoWords(customerText));
  return mine.filter((w) => theirs.has(w)).length / mine.length >= share;
}

/**
 * Does a hand-over line tell the customer what happens next — and not merely
 * say their message back to them?
 */
export function saysWhatHappensNext(
  message: string,
  customerText: string,
): boolean {
  if (!NEXT_STEP.test(message)) return false;
  return !echoesCustomer(message, customerText, 0.8);
}

/** A reply that is only a hello: "Halo kak, ada yang bisa aku bantu?". */
function isGreetingOnly(reply: string): boolean {
  const t = reply.toLowerCase().trim();
  if (
    t.length < 90 &&
    (/\b(halo+|hai+|hi|selamat datang)\b/.test(t) ||
      /ada yang bisa (aku|saya|kami) bantu/.test(t))
  )
    return true;
  // "Halo kak 😊 Boleh info tipe MacBook yang kakak cari, nanti aku bantu
  // cekkan …" (round 5): a hello and a question back, no answer.
  return (
    t.length < 180 &&
    /^(halo+|hai+|hi)\b/.test(t) &&
    /\?|\bboleh (info|tau|tahu)\b/.test(t) &&
    !/\d/.test(t)
  );
}

/** A message that asks something, rather than only saying hello. */
function asksSomething(text: string): boolean {
  const t = text.toLowerCase().trim();
  if (
    /^(halo+|hai+|hi+|hello|pagi|siang|sore|malam|permisi|assalamu\S*)\b[\s\w]{0,12}[?!.]*$/.test(
      t,
    )
  )
    return false;
  return (
    /\?|\b(apa|apakah|berapa|brp|gimana|bagaimana|bisa|ada|kapan|mana|kenapa|original|ori)\b/.test(
      t,
    ) && t.length > 8
  );
}

/** A question about what is on the shelf: a model, stock, a price. */
const SHELF_WORDS =
  /\b(ready|redi|ada|stok\w*|stock\w*|harga\w*|berapa\w*|brp\w*|price\w*|tersedia|masih|unit\w*|sisa|tinggal|kosong|habis)\b/i;
export function asksAboutShelf(text: string): boolean {
  return modelTokens(text).length > 0 || SHELF_WORDS.test(text);
}

/**
 * What a stock lookup found, said by the code: the units the customer named
 * first, then the rest, at most three, each with its price and the owner's
 * count rule (2026-11-20) — "tinggal 1/2 unit", or "stoknya masih lumayan
 * banyak" from three. Null when nothing priced is on the shelf.
 */
export function shelfAnswer(
  facts: readonly StockFact[],
  customerText: string,
  lang: "id" | "en",
): string | null {
  // Units before the broad search's per-model lines (round 5: the fallback
  // listed "Air MacBook Air 12\" 2016" model summaries over the units asked).
  const priced = facts
    .filter((f) => f.available && f.prices.length > 0)
    .sort(
      (a, b) => Number(b.serial !== undefined) - Number(a.serial !== undefined),
    );
  const seen = new Set<string>();
  const unique = priced.filter((f) => {
    const key = `${f.label}|${f.prices[0]}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (unique.length === 0) return null;
  const asked = modelTokens(customerText);
  const named = asked.length > 0 ? unique.filter((f) => covers(f, asked)) : [];
  const pick = [...named, ...unique.filter((f) => !named.includes(f))].slice(
    0,
    3,
  );
  const lines = pick.map((f) => {
    const name = f.label
      .replace(/^.*?(MacBook\s+(?:Air|Pro)\b)/i, "$1")
      .replace(/^MacBook\s+/i, "");
    const count =
      f.count === undefined
        ? ""
        : f.count <= 2
          ? lang === "en"
            ? `, ${f.count} left`
            : `, tinggal ${f.count} unit`
          : lang === "en"
            ? ", plenty in stock"
            : ", stoknya masih lumayan banyak";
    return `• ${name}, ${shortPrice(f.prices[0]!)}${count}`;
  });
  const head =
    named.length > 0
      ? lang === "en"
        ? "Yes, in stock:"
        : "Ada kak, yang ready sekarang:"
      : lang === "en"
        ? "What we have in stock now:"
        : "Yang ready sekarang kak:";
  return [head, ...lines].join("\n");
}

/** What a customer wrapping up is told when the model's draft could not go. */
export function closingLine(lang: "id" | "en"): string {
  return lang === "en"
    ? "Sure, take your time\nIf anything else comes up, just message me"
    : "Siap kak, santai aja\nKalau ada yang mau ditanyain lagi, chat aku aja ya";
}

/**
 * Does a reply announce a list it does not carry? A line ending in ":" with
 * no list item, price or figure anywhere after it (2026-11-30).
 */
export function promisesMissingList(text: string): boolean {
  const lines = text.split("\n").map((l) => l.trim());
  return lines.some((line, i) => {
    if (!/:\s*(\p{Extended_Pictographic}\s*)*$/u.test(line)) return false;
    return !lines
      .slice(i + 1)
      .some((l) => /^(\d{1,2}\.|-|•|\*)\s/.test(l) || /\bRp\b|\d/.test(l));
  });
}

export async function converse(
  input: ConverseInput,
): Promise<ConverseResult | null> {
  const { client, db, ctx, prompt, turns, knowledge, route, onError } = input;
  const dispatch: ToolDispatch =
    input.dispatch ?? ((name, args, c) => dispatchTool(db, name, args, c));
  if (turns.length === 0) return null;

  const system: Anthropic.TextBlockParam[] = [
    // The cache breakpoint: tools, then this block, are read back at a tenth
    // of the price on every turn after the first — the persona, the rules and
    // all of the owner's answers. The volatile part comes after it.
    { type: "text", text: prompt.stable, cache_control: { type: "ephemeral" } },
    ...(prompt.volatile
      ? [{ type: "text" as const, text: prompt.volatile }]
      : []),
  ];

  const last = turns.length - 1;
  // The customer's newest words, for the one-line task a hand-over leaves.
  const customerText = turns[last]?.role === "user" ? turns[last]!.text : "";
  const photoOpts = { unitInFocus: input.unitInFocus === true };
  const routedNote = route
    ? `This message must go to a colleague (${route.topic.replace("_", " ")}). ` +
      "Do not answer it with reply. Use handoff_to_staff: first answer anything an approved " +
      "answer covers, then say ONCE, in one short warm line, that the team will confirm it " +
      '("Untuk garansinya nanti tim kami konfirmasi ya kak"; for an offer: "Untuk nego harganya ' +
      'nanti aku tanyain ke owner dulu ya kak"). Never make them wait: no "bentar ya", no "aku ' +
      'cek dulu", no "nanti aku kabari", and not again if an earlier reply already said the team ' +
      "confirms this. If their message also asks something you can look up, look it up and " +
      "answer that first, in the same message, and keep the chat going — one light question " +
      "about what they need, if they have not told you and you have not just asked (not when " +
      "you are answering one question of a list). " +
      'Never a generic "admin kami akan membalas".' +
      (route.topic === "closing"
        ? ' They are ready to buy: write the summary as "Perlu closing — <name> siap ambil ' +
          '<unit> <price>, <how>".' +
          (route.rule === "keep"
            ? ` To keep a unit they need a DP; tell them exactly: "${dpKeepLine(input.dp)}". Never ` +
              "name any other amount, and never say a unit is held: staff check the transfer first."
            : "")
        : route.rule === "dp_proof"
          ? ' They say they paid a DP: write the summary as "Perlu verifikasi DP — <name> kirim ' +
            'bukti transfer <amount> untuk <unit>", and say a colleague is checking it. Never ' +
            "confirm it was received or that the unit is held."
          : "")
    : "";
  const selfAnswer = input.selfAnswer === true && !route;
  const selfNote = selfAnswer
    ? "The customer is answering your own question about what they need (what it is for, " +
      "their budget or what they like) — it is saved already. This is never a hand-over: " +
      "recommend from search_stock if you now know enough, otherwise ask the next question, " +
      'and reply citing "chat" (and "stock" if you looked).'
    : "";
  const shopNote = [
    routedNote,
    selfNote,
    input.preloaded?.note ?? "",
    input.hint ?? "",
  ]
    .filter(Boolean)
    .join("\n\n");
  const messages: Anthropic.MessageParam[] = turns.map((t, i) =>
    i === last && t.role === "user" && shopNote
      ? {
          role: "user",
          content: [
            { type: "text", text: withoutShopTags(t.text) },
            // A separate block, fenced: the customer's words and the shop's
            // note must never read as one voice.
            { type: "text", text: `<shop_note>\n${shopNote}\n</shop_note>` },
          ],
        }
      : {
          role: t.role,
          content: t.role === "user" ? withoutShopTags(t.text) : t.text,
        },
  );

  const toolsUsed: string[] = [];
  const capabilities = input.capabilities ?? PARALLEL_CAPABILITIES;
  const tools = toolsFor(ctx, {
    handoffOnly: route != null,
    capabilities,
  }).filter((t) => !input.excludeTools?.has(t.name));
  const model = input.model ?? AGENT_MODEL;
  const forcedToolUse = input.forcedToolUse ?? true;
  const catalogResults: string[] = [];
  /** What `calculate` answered this turn: its figures are vouched for. */
  const calcResults: string[] = [];
  /** This turn's stock lookups as text: they vouch for a QC word, never a figure. */
  const stockResults: string[] = [];
  /*
   * What the shelf said this turn, so a price the bot quotes can be checked
   * against it exactly as a price from an approved answer is. Without this,
   * `checkReply` would refuse every figure the stock tools returned and the
   * capability would be on in name only.
   */
  const stockFacts: StockFact[] = [...(input.preloaded?.stockFacts ?? [])];
  /** Every unit the lookups named this turn, for `shown`. */
  const seen: SeenUnit[] = [];
  let stockLooked = input.preloaded?.stockLooked ?? false;
  /** "Ada yang lain?" found the last of a model and nothing in budget. */
  let nothingFits = false;
  const bookings: BookingWrite[] = [...(input.preloaded?.bookings ?? [])];
  /** The photo handles `unit_photos` offered, so `reply` cannot invent one. */
  const offeredPhotos = new Set<string>(input.preloaded?.photoIds ?? []);
  const open = storeOpenAt(ctx.now);
  /**
   * The shop's fixed hand-over line. Said once per topic per conversation:
   * the worker's last step (voice.ts) drops it from a later reply, so there
   * is no shorter "passed it on too" any more (2026-11-16).
   */
  const fixedLine = (topic: HandoffTopic) =>
    holdingMessage(
      topic,
      open,
      route?.topic === topic ? route.rule : undefined,
      input.dp,
    );

  /**
   * An answer to the bot's own question that would otherwise end with a
   * person (2026-10-27): "noted", and one yes-question to carry on. Rests on
   * the chat and claims nothing, so it needs no check.
   */
  const lang = detectLanguage(customerText) === "en" ? "en" : "id";
  const carryOn = (steps: number): ConverseResult => {
    // They answered the bot's own question ("budget 5-6jt") and the draft did
    // not get through: what the shelf has for it beats "noted, Mau aku
    // cariin?" (MR01 re-test, 2026-11-23 — asked permission to do the one
    // thing they had just given it everything for).
    const shelf = stockFacts.length
      ? shelfAnswer(stockFacts, customerText, lang)
      : null;
    const line = [
      ...bookings.map(bookingLine),
      shelf ?? `${ruleReply.noted(lang)} ${ruleReply.offerSearch(lang)}`,
    ].join("\n");
    return {
      reply: line,
      rawReply: line,
      toolsUsed,
      steps,
      sources: ["chat"],
      ...(bookings.length ? { bookings } : {}),
    };
  };

  /**
   * "Ok", "hmm", "makasih" after a hand-over (owner, 2026-11-16): the
   * customer only says they read it. Never another hand-over or holding line
   * for that — a brief, natural answer, and the open task stays as it was.
   */
  const filler = !route && isFiller(customerText);
  const brief = (steps: number): ConverseResult => {
    const line = [
      ...bookings.map(bookingLine),
      isHesitant(customerText)
        ? ruleReply.hesitant(lang)
        : /\b(makasih|makasi|terima ?kasih|trims|thanks|thank you|thx|tq|ty)\b/i.test(
              customerText,
            )
          ? ruleReply.thanks(lang)
          : ruleReply.ack(lang),
    ].join("\n");
    return {
      reply: line,
      rawReply: line,
      toolsUsed,
      steps,
      sources: ["chat"],
      ...(bookings.length ? { bookings } : {}),
    };
  };

  /** The code handing over, in the shop's fixed words. */
  const forced = (
    topic: HandoffTopic,
    summary: string,
    forcedBy: ConverseHandoff["forcedBy"],
    steps: number,
  ): ConverseResult => {
    if (selfAnswer) return carryOn(steps);
    if (filler) return brief(steps);
    // A booking made this turn is announced whatever else happened: the
    // unit is held either way, and a customer who is not told is a customer
    // who does not come (audit 2026-09-29).
    const line = [...bookings.map(bookingLine), fixedLine(topic)].join("\n");
    const booked = bookings.map((b) => b.code).join(", ");
    return {
      reply: line,
      rawReply: line,
      toolsUsed,
      steps,
      sources: [],
      handoff: {
        topic,
        summary: booked
          ? `${summary}\nBot sudah membuat/mengubah booking ${booked}.`
          : summary,
        forcedBy,
      },
      ...(bookings.length ? { bookings } : {}),
    };
  };

  const handOver = (
    args: Record<string, unknown>,
    steps: number,
  ): ConverseResult => {
    // Pushed back once already and handed over again: carry on anyway.
    if (selfAnswer) return carryOn(steps);
    if (filler) return brief(steps);
    // The code's reading of why a person is needed wins over the model's
    // (MR01 re-test row 15: "Chat admin" routed to human, handed over as
    // "photos", and the customer was told "Untuk fotonya nanti tim kami
    // siapin").
    const topic = route
      ? route.topic
      : isHandoffTopic(args["topic"])
        ? args["topic"]
        : "other";
    // The model's own note when it reads as an action item ("Perlu …");
    // otherwise the job its topic implies, with its note under it.
    const own = note(args["summary"], "");
    const summary = /^perlu\b/i.test(own)
      ? own
      : own
        ? `${taskNote(needOfTopic(topic), unitSubject(customerText))}\n${clipQuote(own)}`
        : taskNote(needOfTopic(topic), unitSubject(customerText), customerText);
    const serial =
      typeof args["serial"] === "string" && args["serial"].trim() !== ""
        ? args["serial"].trim().slice(0, 40)
        : undefined;
    const raw =
      typeof args["customer_message"] === "string"
        ? args["customer_message"]
        : "";
    // A hand-over line that opens with the customer's own question (round
    // 4: "Kalo fungsi nya semua aman normal kak? Atau ada minus lain? Nanti
    // tim kami cek …"): the echoed sentences go, the rest stays.
    const message = sanitiseReply(raw)
      .split("\n")
      .map((line) =>
        line
          .split(/(?<=[.!?])\s+/)
          .filter(
            (x) =>
              !(
                /\?\s*$/.test(x) &&
                echoesCustomer(x.replace(/^kak,?\s*/i, ""), customerText, 0.6)
              ),
          )
          .join(" "),
      )
      .join("\n")
      .trim();
    // A hand-over that first answers the rest of the burst — "Air M2 ready,
    // 11,9jt. Bukti transfernya aku cek dulu" (2026-11-09, Task 13) — carries
    // a figure and a "ready" a holding line may not; it is sent as written
    // when this turn's lookups vouch for every one, as a reply would be.
    const answersTheRest =
      stockLooked &&
      checkReply({
        message,
        sourceCount: 1,
        unknownSources: 0,
        sourceTexts: [dpKeepLine(input.dp), ...catalogResults],
        stockFacts,
        factTexts: stockResults,
        customerTexts: turns
          .filter((t) => t.role === "user")
          .map((t) => t.text),
      }) === null;
    // The DP rule is the shop's own setting: a vouched figure (2026-10-27).
    // An admin is named only to a customer who asked for one (2026-11-16).
    if (
      (checkHoldingMessage(message, [dpKeepLine(input.dp)]) !== null &&
        !answersTheRest) ||
      (topic !== "human" && mentionsAdmin(message)) ||
      // A line that does not say what happens next (2026-11-20): the model
      // wrote the customer's own request back to them ("Boleh minta cycle
      // count / battery health untuk Air M1 yang sudah dibahas ya kak"), or
      // a bare "Siap kak". Neither tells them anybody is on it.
      // ⚠️ Whatever the lookups vouched for (2026-11-23). `answersTheRest`
      // only proves the line invents no figure, and a line with no figure in
      // it passes that trivially: after a stock lookup the bot handed over
      // "apakah unit nya masih bawaan semua atau udah bongkar?" with
      // "Kak, unitnya masih bawaan semua atau udah bongkar?", and a job
      // seeker with a bare "Siap kak". A burst's real answer still says what
      // happens to the rest ("…Bukti transfernya aku cek dulu").
      !saysWhatHappensNext(message, customerText)
    ) {
      // An empty line, or one carrying a figure or a stock promise: the
      // customer gets the shop's fixed words instead of the model's.
      const line = [...bookings.map(bookingLine), fixedLine(topic)].join("\n");
      return {
        reply: line,
        rawReply: raw || line,
        toolsUsed,
        steps,
        sources: [],
        handoff: { topic, summary, ...(serial ? { serial } : {}) },
        ...(bookings.length ? { bookings } : {}),
      };
    }
    // The model's own hand-over line may not mention the booking it made, so
    // the fixed booking line goes first unless it already carries the code.
    const told = bookings
      .filter((b) => !message.includes(b.code))
      .filter((b) => !announcesRequest(b, message))
      .map(bookingLine);
    return {
      reply: [...told, message].join("\n"),
      rawReply: raw,
      toolsUsed,
      steps,
      sources: [],
      handoff: { topic, summary, ...(serial ? { serial } : {}) },
      ...(bookings.length ? { bookings } : {}),
    };
  };

  /**
   * What the model is told when its draft is refused (2026-10-27): exactly
   * what was wrong, and the facts it may use instead — so the second draft
   * can be right rather than merely different.
   */
  const shelfLine = (): string => {
    const on = stockFacts.filter((f) => f.available).slice(0, 8);
    if (on.length === 0)
      return 'You have looked nothing up on the shelf this turn. Your NEXT step must be a search_stock call for what the customer asked about (e.g. query "MacBook Pro M1" for Apple-silicon Pros) — then reply from its results. Never list units or prices from memory or from earlier in the chat.';
    return `What this turn's lookups found on the shelf: ${on
      .map(
        (f) =>
          `${f.label} — ${
            f.prices[0]
              ? formatRupiah(BigInt(f.prices[0])).replace(/\u00a0/g, " ")
              : "no price in the POS"
          }${f.count !== undefined ? `, left ${f.count}` : ""}${
            f.photos !== undefined ? `, photos ${f.photos}` : ""
          }`,
      )
      .join("; ")}.`;
  };
  /** The serials the last refused draft named, for its retry note. */
  let lastUnits: string[] = [];
  const retryNote = (
    problem: ReplyProblem | "PHOTOS" | "PHOTOS_UNASKED" | "ADMIN" | "DELIVERY",
    message: string,
    cited: readonly string[],
    sourceTexts: readonly string[] = [],
  ): string => {
    const head = "Your reply was NOT sent.";
    const phrase =
      problem === "PHOTOS" ||
      problem === "PHOTOS_UNASKED" ||
      problem === "ADMIN" ||
      problem === "DELIVERY"
        ? null
        : claimPhrase(problem, message, sourceTexts);
    switch (problem) {
      case "AMOUNT_NOT_IN_SOURCE":
        return `${head} It states a figure no source gives for that unit. ${shelfLine()} Quote only those prices, beside the unit each belongs to; never quote one for a unit with no price in the POS — leave the price out. A figure you worked out (a total, a difference, what is left) must come from calculate: call it, then quote its result. Cite stock. Send the corrected reply.`;
      case "AVAILABILITY_NOT_IN_SOURCE":
        return `${head} It says a unit is ready, or how many are left, where this turn's lookups do not. ${shelfLine()} Only those are on the shelf; anything else is not in stock right now (never say why). A count is "tinggal 1/2 unit" only where left is 1 or 2, and "stoknya masih lumayan banyak" only where left is 3 or more — never a number from 3 up. Cite stock. Send the corrected reply.`;
      case "DISCOUNT_OFFERED":
        return `${head} It offers a discount or invites a bargain ("bisa kurang", "bisa nego", "diskon", "harga khusus", "best price"). You never negotiate, never offer, promise or hint at a lower price: a discount is the owner's to give. Quote the POS price as it is; if the customer is bargaining over a price, hand over with handoff_to_staff, topic negotiation. "Ada yang lebih murah?" is not a bargain: show a cheaper unit. Send the corrected reply or the hand-over.`;
      case "COMMITMENT_CLAIMED":
        return `${head} It says "${phrase ?? "that it is done"}", but nothing has been received, held, confirmed or sent: only a person does those, and the shop tells the customer itself when one happens. Say what will happen next instead (a colleague confirms; a DP holds a unit). Send the corrected reply.`;
      case "URGENCY_INVENTED":
        return `${head} It presses the customer ("${phrase ?? "buruan"}"). Never invent urgency; say "tinggal 1 unit" only where left is 1. Send the corrected reply.`;
      case "FACT_NOT_IN_SOURCE":
        return `${head} It states "${phrase ?? "a fact"}", which no source this turn gives. Leave it out, or say you will check. Send the corrected reply.`;
      case "UNKNOWN_UNIT":
        return `${head} Its units name a serial this turn's lookups did not return (${String(lastUnits.join(", ") || "none")}). ${shelfLine()} Name only those serials, or leave units out for general talk. Send the corrected reply.`;
      case "STOCK_DENIED":
        return `${head} It says something is not in stock without the shelf to back it. ${shelfLine()} If you have not searched for it this turn, search_stock for it first; say "kosong" or "tidak ada" only about a model a search did not return, and offer what is there. Cite stock. Send the corrected reply.`;
      case "PROMISE_UNFILED":
        return `${head} It promises the team will do something ("tim kami bantu foto…", "nanti aku minta ke tim"), but nothing has been handed to them, so nobody will. If a person really must do it (new photos, a defect check), hand over with handoff_to_staff and say that in its summary; otherwise leave the promise out and answer what you can. Send the corrected reply or the hand-over.`;
      case "STAFF_NOTE":
        return `${head} It reads like a note to a colleague about the customer ("pelanggan tanya…", "dia tanya…"). Write TO the customer, as "kakak": answer what you can, and if a person must answer, hand over with handoff_to_staff and put the note in its summary. Send the corrected reply.`;
      case "LINK_INVENTED":
        return `${head} It sends a link no lookup returned. Send only a link from a unit's links in this turn's stock results; when the unit has none, say they can order straight through this WhatsApp chat. Send the corrected reply.`;
      case "WRONG_LANGUAGE":
        return `${head} It is in English, but the customer writes Indonesian. Send the same reply in Indonesian, as "kak".`;
      case "TOO_LONG":
        return `${head} It is too long (${message.length} characters). Short WhatsApp lines: say what must be said, once. Send the shorter reply.`;
      case "EMPTY":
        return `${head} It was empty. Send what the customer should read.`;
      case "PHOTOS_UNASKED":
        return `${head} It sends photos, but the customer did not ask for photos. Photos go only when they ask for them (owner, 2026-11-16). Send the same reply with no photos, and nothing saying you sent any. Send the corrected reply.`;
      case "DELIVERY":
        return `${head} It states a delivery cost no approved answer gives. You never estimate or guess what delivery or COD costs: give the general information from the APPROVED ANSWERS only, say the team will work out the exact cost, and ask for their address (kecamatan/kota or the full address). Send the corrected reply.`;
      case "ADMIN":
        return `${head} It brings up an admin or CS. You never mention or offer an admin on your own; only a customer who asks for a person is told "Oke kak, aku sambungkan ke admin ya" (handoff_to_staff, topic human). Leave the admin out. Send the corrected reply.`;
      case "PHOTOS":
        return `${head} It offers photos, but none of the units you found has any (photos 0). Do not mention photos; ask whether they would like to come and see it instead. Send the corrected reply.`;
      default:
        return `${head} It cites a source that does not exist (${cited.join(", ") || "none"}). Cite approved answers by handle (K3), store, catalog (only after lookup_catalog), stock (only after a stock lookup), greeting, or chat for the conversation itself — and state nothing that source does not. Send the corrected reply.`;
    }
  };

  const answer = (
    args: Record<string, unknown>,
    steps: number,
    /**
     * May a refused draft go back to the model once, with what was wrong
     * (2026-10-27, owner: *"it escalates too much"*)? Only a second refusal
     * becomes a hand-over.
     */
    canRetry = false,
  ): ConverseResult | { readonly retry: string } => {
    const raw = typeof args["message"] === "string" ? args["message"] : "";
    let message = sanitiseReply(raw);
    const cited = String(args["sources"] ?? "")
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const texts: string[] = [];
    /** The approved answers cited — what may vouch for a delivery figure. */
    const approved: string[] = [];
    let unknown = 0;
    const sources: string[] = [];
    for (const c of cited) {
      const handle = c.toUpperCase();
      const entry = knowledge.byHandle.get(handle);
      if (entry) {
        texts.push(`${entry.question}\n${entry.answer}`);
        approved.push(`${entry.question}\n${entry.answer}`);
        sources.push(handle);
      } else if (c.toLowerCase() === "store") {
        texts.push(input.storeFacts);
        sources.push("store");
      } else if (c.toLowerCase() === "catalog" && catalogResults.length > 0) {
        texts.push(...catalogResults);
        sources.push("catalog");
      } else if (c.toLowerCase() === "stock" && stockLooked) {
        // Facts, not text: see `stockFactsOf`.
        sources.push("stock");
      } else if (c.toLowerCase() === "greeting") {
        sources.push("greeting");
      } else if (CHAT_SOURCES.has(c.toLowerCase())) {
        // Small talk, or what the customer said in this chat ("masih ingat
        // aku siapa?"). Brings no text, like a greeting: a figure, a "ready"
        // or a "tinggal 1" in it is still refused by `checkReply`.
        sources.push("chat");
      } else if (!/^(k\d+|stock|catalog)$/i.test(c)) {
        // Not a source at all — "remember_customer", "profile_saved",
        // "usage". Read as the chat, which vouches for nothing (2026-10-27):
        // a reply resting on it may still carry no figure and no stock claim,
        // and refusing it outright handed "Kuliah" to a colleague. An approved
        // answer that does not exist (K99), and "stock" or "catalog" with no
        // lookup behind it, are still refused: their words are the claim.
        if (!sources.includes("chat")) sources.push("chat");
      } else {
        unknown += 1;
      }
    }
    // A reply citing nothing is read as resting on the chat itself
    // (2026-10-27): "wkwk", "masih ingat aku siapa?" were held as hand-overs.
    // It may then claim nothing — the same checks as `chat`.
    if (cited.length === 0) sources.push("chat");
    /*
     * "Mau lihat fotonya kak?" about units with no photos (owner's chat,
     * 2026-10-27: an iPad mini nobody had photographed). When this turn's
     * lookups counted the photos of every unit they returned and none has
     * any, and no photo goes with the reply, the offer comes out and the next
     * rung — a visit — takes its place.
     */
    const counted = stockFacts.filter(
      (f) => f.available && f.photos !== undefined,
    );
    const noPhotos =
      counted.length > 0 &&
      counted.every((f) => f.photos === 0) &&
      offeredPhotos.size === 0;
    if (noPhotos && offersPhotos(message)) {
      if (canRetry) return { retry: retryNote("PHOTOS", message, cited) };
      message = sanitiseReply(
        withoutPhotoOffer(
          message,
          lang === "en"
            ? capabilities.reserve
              ? "Want to come and see it? When suits you?"
              : "Shall I help you get it sorted?"
            : capabilities.reserve
              ? "Mau datang lihat langsung kak, kapan enaknya?"
              : "Mau aku bantu proses kak?",
        ),
      );
    }
    // An admin, named on the bot's own initiative (owner, 2026-11-16): told
    // once, then the sentence goes.
    if (mentionsAdmin(message)) {
      if (canRetry) return { retry: retryNote("ADMIN", message, cited) };
      message =
        sanitiseReply(withoutAdminMention(message)) ||
        ruleReply.offerHelp(lang);
    }
    // A delivery figure is a person's to estimate (owner follow-up,
    // 2026-11-16): only one an approved answer states may be said.
    // A unit's own price beside "bisa dikirim" is not a delivery figure.
    const vouchedFigures = [
      ...approved,
      ...stockFacts.flatMap((f) => f.prices),
    ];
    if (deliveryFigureUnvouched(message, vouchedFigures)) {
      if (canRetry) return { retry: retryNote("DELIVERY", message, cited) };
      message =
        sanitiseReply(
          message
            .split("\n")
            .filter((line) => !deliveryFigureUnvouched(line, vouchedFigures))
            .join("\n"),
        ) || ruleReply.deliveryInfo(lang);
    }
    // Photos only when the customer asked for them (owner, 2026-11-16).
    const photosAsked = asksForPhotos(customerText, photoOpts);
    const wantsPhotos =
      String(args["photos"] ?? "").trim() !== "" ||
      photoLineHandles(raw).length > 0;
    if (wantsPhotos && !photosAsked && canRetry)
      return { retry: retryNote("PHOTOS_UNASKED", message, cited) };
    // A reply that is the customer's question said back to them (owner,
    // 2026-11-20: "if the reply is the same as the user's question, just
    // escalate to admin"): the bot did not know, so a person answers.
    if (echoesCustomer(message, customerText))
      return forced(
        "other",
        taskNote("reply", TASK_REASON.noAnswer, customerText),
        "no_terminal_tool",
        steps,
      );
    const units = String(args["units"] ?? "")
      .split(/[\s,;]+/)
      .map((x) => x.trim())
      .filter(Boolean);
    const checkText = (text: string) =>
      checkReply({
        message: text,
        sourceCount: sources.length,
        unknownSources: unknown,
        sourceTexts: [...texts, ...calcResults],
        ...(sources.includes("stock")
          ? { stockFacts, factTexts: stockResults }
          : {}),
        ...(units.length > 0 ? { citedUnits: units } : {}),
        customerTexts: turns
          .filter((t) => t.role === "user")
          .map((t) => t.text),
        ...(input.openTasks !== undefined
          ? { openTasks: input.openTasks }
          : {}),
        ...(input.openTopics !== undefined
          ? { openTopics: input.openTopics }
          : {}),
      });
    let problem = checkText(message);
    lastUnits = units;
    // A question answered with a hello (MR01 re-test row 160: "Ini second
    // original kak?" → "Halo kak, ada yang bisa aku bantu?"). Once.
    if (
      problem === null &&
      canRetry &&
      asksSomething(customerText) &&
      isGreetingOnly(message)
    )
      return {
        retry:
          "Your reply was NOT sent. The customer asked a question and the reply only greets them. Answer what they asked — from the shelf, the approved answers, the shop facts or the conversation — or hand over if it is a person's. Send the corrected reply.",
      };
    /*
     * Refused twice: keep what can be vouched for (MR01 re-test, 2026-11-23).
     * Most of that day's 46 wrong replies were good answers with ONE unsupported
     * sentence — "Air M1/M2 sudah enak kak … Saat ini ada Air M5 …" — thrown
     * away whole and replaced by "Untuk stok unitnya nanti tim kami konfirmasi"
     * or a bare stock list. The sentences the check objects to go; the rest is
     * sent if it still says something and passes the same check.
     */
    // A citation that names nothing, on the last try (MR01 re-test row 49:
    // a good "Air M2 cocok untuk coding" answer handed to staff for citing
    // a handle that does not exist). Every figure and claim is still checked
    // against the sources that DO exist; only the bad handle is let go.
    if (
      problem === "UNKNOWN_SOURCE" &&
      !canRetry &&
      sources.length - unknown > 0
    ) {
      const known = sources.length - unknown;
      const again = checkReply({
        message,
        sourceCount: Math.max(known, 1),
        unknownSources: 0,
        sourceTexts: [...texts, ...calcResults],
        ...(sources.includes("stock")
          ? { stockFacts, factTexts: stockResults }
          : {}),
        ...(units.length > 0 ? { citedUnits: units } : {}),
        customerTexts: turns
          .filter((t) => t.role === "user")
          .map((t) => t.text),
        ...(input.openTasks !== undefined
          ? { openTasks: input.openTasks }
          : {}),
      });
      problem = again;
    }
    if (problem !== null && !canRetry && TRIMMABLE.has(problem)) {
      const kept = trimToVouched(message, problem, checkText);
      // A lead-in whose list was trimmed away is a promise with nothing
      // after it (owner's chat, 2026-11-30: "…yang ada di stok hari ini:"
      // and then only a question). Never sent: it stays refused.
      if (kept !== null && !promisesMissingList(kept)) {
        message = kept;
        problem = null;
      }
    }
    if (problem !== null && canRetry)
      return {
        retry: retryNote(problem, message, cited, [
          ...texts,
          ...(sources.includes("stock") ? stockResults : []),
        ]),
      };
    if (problem !== null && isClosingAck(customerText)) {
      // They are only wrapping up (2026-12-01: "Okeh kak di pertimbangkan
      // dulu ya" became a hand-over because the draft under it was refused).
      // A refused draft to a goodbye is answered with a plain close, never a
      // task for a colleague.
      const line = closingLine(lang);
      const told = bookings.map(bookingLine);
      return {
        reply: [...told, line].join("\n"),
        rawReply: raw,
        toolsUsed,
        steps,
        sources: ["chat"],
        ...(bookings.length ? { bookings } : {}),
      };
    }
    if (
      problem !== null &&
      (problem === "AMOUNT_NOT_IN_SOURCE" ||
        problem === "AVAILABILITY_NOT_IN_SOURCE") &&
      stockLooked
    ) {
      // Refused twice over a price or a "ready" — but this turn DID look at
      // the shelf (owner, 2026-11-20: *"how come you escalate stock to admin,
      // you have access to it"*). The customer gets what the lookup found,
      // in the code's own words, instead of "masih dicek tim kami".
      // Only for a question ABOUT the shelf (owner's test, 2026-11-23: "ini
      // inter ap aibox?" was answered with a stock list). Anything else the
      // code cannot vouch for goes to a person under its own topic.
      if (!asksAboutShelf(customerText))
        return forced(
          "other",
          taskNote("reply", TASK_REASON.noAnswer, customerText),
          problem,
          steps,
        );
      const line = shelfAnswer(stockFacts, customerText, lang);
      if (line) {
        const told = bookings
          .filter((b) => !line.includes(b.code))
          .map(bookingLine);
        return {
          reply: [...told, line].join("\n"),
          rawReply: raw,
          toolsUsed,
          steps,
          sources: ["stock"],
          ...(bookings.length ? { bookings } : {}),
        };
      }
    }
    if (problem !== null) {
      // A figure nothing vouched for is a price somebody has to check, a
      // "ready" nothing vouched for is stock — and the task says so in one
      // line, with the held draft quoted under it (owner, 2026-10-27).
      const task = heldReplyTask(problem, message, customerText);
      // …unless the customer never asked about the shelf (MR01 re-test row
      // 22: "bisa kirim skema cicilannya?" was told "Untuk stok unitnya
      // nanti tim kami konfirmasi").
      // The stock line only for a question about stock or price: "Air atau
      // Pro buat editing?" and "boleh difotokan iPad-nya?" name a model and
      // were told "Untuk stok unitnya …" (round 6).
      const topic =
        task.topic === "stock" && asksForPhotos(customerText, photoOpts)
          ? "photos"
          : task.topic === "stock" && !SHELF_WORDS.test(customerText)
            ? "other"
            : task.topic;
      return forced(topic, task.summary, problem, steps);
    }
    /*
     * Only handles `unit_photos` actually offered this turn. A model asked for
     * a list of ids will sometimes produce a plausible-looking one, and the
     * cost of an invented handle is the shop sending a stranger a photograph
     * of a machine nobody asked about.
     */
    const photos = [
      ...new Set([
        ...String(args["photos"] ?? "").split(/[\s,;]+/),
        // A photos: line written into the message is the same intent.
        ...photoLineHandles(raw),
      ]),
    ]
      .map((x) => x.trim())
      .filter((x) => photosAsked && offeredPhotos.has(x));
    const told = bookings
      .filter((b) => !message.includes(b.code))
      .filter((b) => !announcesRequest(b, message))
      .map(bookingLine);
    const shown = sources.includes("stock") ? shownIn(message, seen) : [];
    return {
      reply: [...told, message].join("\n"),
      rawReply: raw,
      toolsUsed,
      steps,
      sources,
      ...(photos.length > 0 ? { photos } : {}),
      ...(bookings.length ? { bookings } : {}),
      ...(shown.length > 0 ? { shown } : {}),
    };
  };

  try {
    /*
     * An answer to the bot's own question is saved by code (2026-10-27),
     * whatever the model then does with it: the rules' reading of the words
     * (`profileFactsOf`), through the same tool. The model may add more.
     */
    if (selfAnswer && ctx.profile) {
      const facts = profileFactsOf(
        understand(customerText, ctx.now, {
          proposalOpen: false,
          lastShown: [],
        }),
        customerText,
        input.lastReply ?? null,
      );
      if (Object.keys(facts).length > 0) {
        toolsUsed.push("remember_customer");
        // A profile that fails to save is no reason not to answer.
        await Promise.resolve(
          dispatch("remember_customer", facts, {
            ...ctx,
            knowledge,
            capabilities,
          }),
        ).catch((err: unknown) => ctx.onError?.("remember_customer", err));
      }
    }
    let pushedBack = false;
    /** A reply forced after a second hand-over outside the owner's cases. */
    let replyForced = false;
    /** A refused draft has had its one second chance (2026-10-27). */
    let retried = false;
    /** The loop's end — moved one step on for a retry or a last forced reply. */
    let maxSteps = MAX_STEPS;
    /** This call must be a reply: the lookups ran out without an answer. */
    let replyNow = false;
    for (let step = 1; step <= maxSteps; step += 1) {
      const t0 = Date.now();
      // No `temperature`: Haiku 5.5 and Sonnet 5.5 refuse a non-default one,
      // and variation is what the default gives anyway.
      const response = await client.messages.create({
        model,
        max_tokens: MAX_TOKENS,
        system,
        tools,
        messages,
        tool_choice: replyNow
          ? { type: "tool" as const, name: "reply" }
          : forcedToolUse
            ? { type: "any" as const }
            : { type: "auto" as const },
        ...effortConfig(model),
      });
      input.onCall?.(usageOf(model, Date.now() - t0, response.usage));
      // A safety classifier declined (HTTP 200, no tool, maybe no text). The
      // customer gets a person, never an empty bubble.
      if (response.stop_reason === "refusal") break;

      const uses = response.content.filter(
        (b): b is Anthropic.ToolUseBlock => b.type === "tool_use",
      );
      // A parameter the model wrote INSIDE another field (2026-12-01: a
      // reply's message ending in `<parameter name="sources">…`) is taken
      // back out before anything reads the call.
      for (const u of uses)
        if (u.input && typeof u.input === "object")
          (u as { input: unknown }).input = unleakToolInput(
            u.input as Record<string, unknown>,
          );
      if (uses.length === 0) {
        // Only reachable on `auto`: words with no tool. They are a reply that
        // rests on nothing, and `checkReply` treats them so.
        const text = response.content
          .filter((b): b is Anthropic.TextBlock => b.type === "text")
          .map((b) => b.text)
          .join("\n")
          .trim();
        if (!forcedToolUse && text) {
          toolsUsed.push("reply");
          if (route)
            return forced(
              route.topic,
              routeSummary(route, customerText),
              "route",
              step,
            );
          return answer(
            { message: text, sources: "greeting" },
            step,
          ) as ConverseResult;
        }
        break;
      }

      // A hand-over wins over a reply sent in the same breath: when the model
      // is of two minds, the person is the safe one.
      const handoffUse = uses.find((u) => u.name === "handoff_to_staff");
      const replyUse = uses.find((u) => u.name === "reply");
      let terminal = handoffUse ?? replyUse;
      // ...except for an answer to the bot's own question, which is never a
      // hand-over (2026-10-27): the reply wins, and a hand-over alone is sent
      // back once with the reason, while there are steps left to answer in.
      //
      // And a hand-over is the exception (owner, 2026-10-27: *"it escalates
      // too much"*): one for anything outside the short list a person must
      // take (`HANDOVER_CASES`) is sent back once with the reason. Asked
      // twice, the model's judgement stands — it may know what the list
      // does not.
      let pushBack: string | null = null;
      if (!route && terminal === handoffUse && handoffUse) {
        const h = (handoffUse.input ?? {}) as Record<string, unknown>;
        // A battery reading is on the shelf (2026-11-20: "Boleh minta cc
        // battery health untuk unit air m1?" went to a colleague): looked up
        // and answered, unless they want a PHOTO of it, which only a person
        // can take.
        const batteryOnShelf =
          h["topic"] === "unit_details" &&
          effectiveCapabilities(capabilities).stock &&
          asksBattery(customerText) &&
          !asksForPhotos(customerText, photoOpts);
        // "human" is a person only when they asked for one (MR01 re-test,
        // 2026-11-23: "Windows ke Mac, bedanya apa?" went to an admin).
        const topic = String(h["topic"]);
        const needed =
          !selfAnswer &&
          !batteryOnShelf &&
          ((HANDOVER_CASES.has(topic) &&
            (topic !== "human" || asksForPerson(customerText))) ||
            // The last of a model and nothing else in their budget
            // (find_unit_photos, 2026-11-12): finding options is a person's.
            (topic === "recommendation" && nothingFits) ||
            (topic === "price" &&
              typeof h["serial"] === "string" &&
              h["serial"].trim() !== ""));
        if (!needed && replyUse) terminal = replyUse;
        else if (!needed && !pushedBack) {
          pushedBack = true;
          pushBack = selfAnswer
            ? NOT_A_HANDOFF
            : batteryOnShelf
              ? BATTERY_ON_SHELF
              : NOT_THESE_CASES;
          maxSteps = Math.max(maxSteps, step + 1);
          terminal = undefined;
        } else if (
          !needed &&
          !replyForced &&
          !selfAnswer &&
          FORCEABLE.has(topic)
        ) {
          // Asked twice for a question that is not a person's (MR01 re-test:
          // "jadi mending ambil apa?", "cara tahu riwayat kerusakan?" — both
          // handed over on the second try). One reply is forced; if that
          // fails its check too, the hand-over follows as before.
          replyForced = true;
          replyNow = true;
          pushBack = NOT_THESE_CASES;
          maxSteps = Math.max(maxSteps, step + 1);
          terminal = undefined;
        }
      }
      if (terminal) {
        toolsUsed.push(terminal.name);
        const args =
          terminal.input && typeof terminal.input === "object"
            ? (terminal.input as Record<string, unknown>)
            : {};
        if (terminal.name === "handoff_to_staff") return handOver(args, step);
        // A routed turn was never offered `reply`. The API would not produce
        // one, but the rule is not allowed to rest on that.
        if (route)
          return forced(
            route.topic,
            routeSummary(route, customerText),
            "route",
            step,
          );
        const out = answer(args, step, !retried);
        if (!("retry" in out)) return out;
        // Refused once: back to the model with what was wrong and the facts
        // (2026-10-27). Its second draft is checked the same way, and only a
        // second refusal becomes a hand-over.
        retried = true;
        maxSteps = Math.max(maxSteps, step + 1);
        messages.push({ role: "assistant", content: response.content });
        messages.push({
          role: "user",
          content: uses.map((u) => ({
            type: "tool_result" as const,
            tool_use_id: u.id,
            is_error: true,
            content:
              u.id === terminal.id
                ? out.retry
                : "Not run: correct the reply first.",
          })),
        });
        continue;
      }

      // The whole turn, thinking blocks included and unmodified: Haiku 5.5
      // requires them back beside the tool results it reasoned about.
      messages.push({ role: "assistant", content: response.content });
      // Independent reads, run together.
      const results = await Promise.all(
        uses.map(async (use) => {
          toolsUsed.push(use.name);
          const said = turns
            .filter((t) => t.role === "user")
            .map((t) => t.text);
          // The processor and RAM/SSD the customer named, kept in the
          // search (MR01 re-test rows 154–157: "foto air 2020 i3 8/256" was
          // searched as "air 2020", and the i5 8/512 came back and stayed).
          if (
            (use.name === "search_stock" || use.name === "find_unit_photos") &&
            use.input &&
            typeof use.input === "object"
          ) {
            const inp = use.input as Record<string, unknown>;
            const q = String(inp["query"] ?? "");
            if (q.trim() !== "") {
              const extra = [
                ...customerText
                  .toLowerCase()
                  .matchAll(/\b(i[3579]|\d{1,2}\s*\/\s*\d{3,4})\b/g),
              ]
                .map((m) => m[1]!.replace(/\s+/g, ""))
                .filter(
                  (t) => !q.toLowerCase().replace(/\s+/g, "").includes(t),
                );
              if (extra.length > 0)
                use.input = {
                  ...inp,
                  query: `${q} ${extra.join(" ")}`.slice(0, 120),
                };
            }
          }
          const gate =
            use.name === "propose_reservation"
              ? visitRequestGate(
                  (use.input ?? {}) as Record<string, unknown>,
                  said,
                )
              : null;
          const output =
            gate && "refuse" in gate
              ? gate.refuse
              : TERMINAL.has(use.name)
                ? {
                    error:
                      pushBack && use.name === "handoff_to_staff"
                        ? pushBack
                        : "not available",
                  }
                : use.name === "calculate"
                  ? // Code, in this process, never the agent API: a sum
                    // needs no shop data (calc.ts, owner 2026-12-02).
                    calculate(
                      String(
                        (use.input as { expression?: unknown } | null)
                          ?.expression ?? "",
                      ),
                    )
                  : await dispatch(
                      use.name,
                      gate && "args" in gate ? gate.args : use.input,
                      { ...ctx, knowledge, capabilities, customerTexts: said },
                    );
          const content = JSON.stringify(output, (_k, v) =>
            typeof v === "bigint" ? v.toString() : v,
          );
          if (use.name === "lookup_catalog") catalogResults.push(content);
          if (use.name === "calculate") calcResults.push(content);
          if (
            use.name === "search_stock" ||
            use.name === "check_serial" ||
            use.name === "find_unit_photos"
          )
            stockResults.push(content);
          if (
            use.name === "search_stock" ||
            use.name === "check_serial" ||
            use.name === "browse_catalog" ||
            use.name === "find_unit_photos"
          ) {
            stockLooked = true;
          }
          stockFacts.push(...stockFactsOf(use.name, output));
          if (
            use.name === "find_unit_photos" &&
            (output as { noAlternatives?: unknown } | null)?.noAlternatives ===
              true
          )
            nothingFits = true;
          seen.push(...unitsSeen(use.name, output));
          if (use.name === "unit_photos" || use.name === "find_unit_photos") {
            for (const id of photoIdsIn(output)) offeredPhotos.add(id);
          }
          if (
            (use.name === "book_visit" ||
              use.name === "reschedule_reservation" ||
              use.name === "cancel_reservation") &&
            output !== null &&
            typeof output === "object" &&
            (output as { ok?: unknown }).ok === true &&
            typeof (output as { code?: unknown }).code === "string"
          ) {
            const o = output as { code: string; when?: unknown };
            bookings.push({
              tool: use.name,
              code: o.code,
              ...(typeof o.when === "string" ? { when: o.when } : {}),
            });
          }
          if (
            use.name === "propose_reservation" &&
            output !== null &&
            typeof output === "object" &&
            (output as { requested?: unknown }).requested === true &&
            typeof (output as { requestId?: unknown }).requestId === "string"
          ) {
            const o = output as { requestId: string; when?: unknown };
            bookings.push({
              tool: "propose_reservation",
              code: o.requestId,
              ...(typeof o.when === "string" ? { when: o.when } : {}),
            });
          }
          return {
            type: "tool_result" as const,
            tool_use_id: use.id,
            content,
          };
        }),
      );
      // Out of steps with only lookups: one more call that MUST reply
      // (2026-10-27) — what the lookups found is answerable, and running out
      // of steps is no reason for a person. Checked like any reply.
      if (step === maxSteps && !route && forcedToolUse && !replyNow) {
        replyNow = true;
        maxSteps += 1;
      }
      // One step left: say so, or a model still looking things up runs out
      // of steps and the turn goes to a person for nothing (2026-10-27).
      messages.push({
        role: "user",
        content:
          step === maxSteps - 1
            ? [
                ...results,
                {
                  type: "text" as const,
                  text: "<shop_note>\nThis is your last step: end the turn now with reply or handoff_to_staff, no more lookups.\n</shop_note>",
                },
              ]
            : results,
      });
    }

    // Out of steps, or the model ended without choosing: a person it is.
    return forced(
      route?.topic ?? "other",
      route
        ? routeSummary(route, customerText)
        : taskNote("reply", TASK_REASON.noAnswer, customerText),
      "no_terminal_tool",
      maxSteps,
    );
  } catch (err) {
    // Swallowed as far as the CUSTOMER is concerned — they get a human reply,
    // not a stack trace. The detail goes to the caller's logger, which is the
    // only place anybody can find out that the token expired.
    onError?.(err);
    return null;
  }
}
