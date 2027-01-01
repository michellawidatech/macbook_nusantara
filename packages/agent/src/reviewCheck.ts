/**
 * The nightly review's second reader (2027-01-01): a checker told to find
 * where the reviewer is wrong, and the code check that settles a flagged price
 * without a model. Pure — apps/worker/src/reviewPass.ts feeds it.
 */

import { moneyAmounts, priceFigures } from "./policy.js";
import {
  CATEGORY_MEANING,
  REVIEW_CATEGORIES,
  SUGGESTION_MAX,
  clip,
  codeOf,
  maskPhones,
  oneLine,
  parseAnswer,
  renderChat,
  shopContext,
  type ReviewCategoryCode,
  type ReviewLine,
  type ReviewUnit,
} from "./review.js";

export const CHECK_VERDICTS = ["CONFIRMED", "REJECTED"] as const;
export type CheckVerdictCode = (typeof CHECK_VERDICTS)[number];

export interface CheckInput {
  /** The summary from before this window, as the reviewer saw it. */
  readonly earlier?: string;
  readonly lines: readonly ReviewLine[];
  readonly units: readonly ReviewUnit[];
  readonly flags: readonly {
    readonly id: string;
    readonly category: ReviewCategoryCode;
    readonly severity: "BAD" | "IMPROVE";
    readonly quote: string;
    readonly suggestion: string;
  }[];
}

export function buildCheckPrompt(input: CheckInput): {
  system: string;
  user: string;
} {
  const system = [
    "A reviewer read one WhatsApp conversation of the chatbot of Macbook Nusantara, a shop in Indonesia selling second-hand and new Apple laptops (MacBook) and iPads, and flagged what the bot did wrong or could do better. Your job is to find where the reviewer is WRONG. Test every flag against the conversation, the unit records and the shop's rules, and try to prove it false.",
    "",
    "REJECTED when the flag does not hold: the quoted words are not the bot's, the conversation or the records do not support it, the bot did answer or was right to do what it did, the rules do not ask for what the reviewer asks, or it is only a matter of taste. CONFIRMED only when you tried and could not prove it wrong.",
    "",
    "Categories the reviewer used:",
    ...REVIEW_CATEGORIES.map((c) => `- ${c}: ${CATEGORY_MEANING[c]}`),
    "",
    ...shopContext(),
    "",
    "Units: the records listed are as they are NOW. A price or status may have changed since the bot spoke, so a difference from today's record alone does not prove the bot wrong.",
    "",
    "Give one verdict per flag (f1, f2, …) with one short reason in English. Answer in the JSON format given.",
  ].join("\n");
  const { chat, units } = renderChat({
    units: input.units,
    lines: input.lines.map((l) => ({ ...l, text: maskPhones(l.text) })),
  });
  const flags = input.flags.map(
    (f, i) =>
      `f${i + 1} [${f.category}, ${f.severity}] quote: "${maskPhones(f.quote)}" — suggestion: ${maskPhones(f.suggestion)}`,
  );
  const user = [
    input.earlier
      ? `Earlier in this chat (summary): ${maskPhones(oneLine(input.earlier))}`
      : null,
    units,
    chat,
    `The reviewer's flags:\n${flags.join("\n")}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { system, user };
}

/** The JSON shape the checker answers in (`output_config.format`). */
export const CHECK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["verdicts"],
  properties: {
    verdicts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["flag", "verdict", "reason"],
        properties: {
          flag: { type: "string" },
          verdict: { type: "string", enum: [...CHECK_VERDICTS] },
          reason: { type: "string" },
        },
      },
    },
  },
} as const;

/**
 * Read the checker's answer, keyed by the flag ids in the order the prompt
 * listed them. A flag with no readable verdict is absent; an answer that is
 * not JSON is an empty map.
 */
export function readCheck(
  text: string,
  ids: readonly string[],
): Map<string, { verdict: CheckVerdictCode; reason: string }> {
  const out = new Map<string, { verdict: CheckVerdictCode; reason: string }>();
  const list = (parseAnswer(text) as { verdicts?: unknown } | null | undefined)
    ?.verdicts;
  if (!Array.isArray(list)) return out;
  for (const v of list) {
    const r = (v ?? {}) as Record<string, unknown>;
    const n = /\d+/.exec(String(r["flag"] ?? ""))?.[0];
    const id = n ? ids[Number(n) - 1] : undefined;
    const verdict = codeOf(r["verdict"]);
    if (
      id === undefined ||
      out.has(id) ||
      !(CHECK_VERDICTS as readonly unknown[]).includes(verdict)
    )
      continue;
    out.set(id, {
      verdict: verdict as CheckVerdictCode,
      reason: clip(r["reason"], SUGGESTION_MAX),
    });
  }
  return out;
}

/**
 * True when the reply states at least one price, every figure in it could be
 * read, and every price is one the bot's own lookup showed — a flag calling it
 * wrong is then wrong. Anything less is the checker's to judge.
 */
export function figureBackedByLookup(
  reply: string,
  shown: readonly { readonly price?: string | null }[],
): boolean {
  const said = priceFigures(reply);
  if (!said?.length) return false;
  const known = new Set(
    shown.flatMap((u) => (u.price ? moneyAmounts(u.price) : [])),
  );
  return said.every((v) => known.has(v));
}
