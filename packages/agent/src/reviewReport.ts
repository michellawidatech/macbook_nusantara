/**
 * The nightly review's report (2027-01-01): what the reporter is told, the
 * shape it answers in, and how that answer is read. Pure. Chats go in as
 * c1…cn and never as phone numbers.
 */

import { clip, codeOf, oneLine, parseAnswer } from "./review.js";

export const REVIEW_ITEM_KINDS = [
  "INSIGHT",
  "GOOD",
  "WRONG",
  "PROPOSAL",
] as const;
export type ReviewItemKindCode = (typeof REVIEW_ITEM_KINDS)[number];

export const PROPOSAL_KINDS = ["KB", "RULE", "POS"] as const;
export type ProposalKindCode = (typeof PROPOSAL_KINDS)[number];

const SUMMARY_MAX = 2_000;
const ITEM_MAX = 500;
const ANSWER_MAX = 2_000;

export interface ReportInput {
  readonly flags: readonly {
    readonly from: string;
    readonly messageId: string | null;
    readonly category: string;
    readonly severity: string;
    readonly quote: string;
    readonly suggestion: string;
  }[];
  /** `handle` is K1…, the key of `readReport`'s knowledge map. */
  readonly knowledge: readonly {
    readonly handle: string;
    readonly question: string;
    readonly answer: string;
  }[];
  readonly earlierItems: readonly {
    readonly id: string;
    readonly kind: ProposalKindCode;
    readonly text: string;
  }[];
}

export interface ReportChat {
  readonly from: string;
  readonly messageId: string | null;
}

export interface ReportPrompt {
  readonly system: string;
  readonly user: string;
  /** c1… → the chat, for `readReport`. */
  readonly chats: ReadonlyMap<string, ReportChat>;
}

/** A number a customer typed into a line the reviewer quoted. */
const PHONE = /(?:\+?62|\b0)[\s.-]?8(?:[\s.-]?\d){7,11}/g;
const noPhone = (s: string) => oneLine(s).replace(PHONE, "[number]");

const REPORT_SYSTEM = [
  "You write the nightly report on the WhatsApp chatbot of Macbook Nusantara, a shop in Indonesia selling second-hand and new Apple laptops (MacBook) and iPads. You are given what a review of the day's chats found: faults (BAD, IMPROVE) and good replies (GOOD). The shop's owner reads the report and decides what changes tomorrow. Write in plain English, short and concrete, and only what the findings support.",
  "",
  "insights: the day's themes, with counts. wentWell: what the bot did well. wentWrong: what it did wrong.",
  "",
  "items: the lines of the report. Each has a kind (INSIGHT, GOOD, WRONG or PROPOSAL), a text, and the chats it rests on (c1, c2, …).",
  "A PROPOSAL is one change for tomorrow and has a proposalKind:",
  "- KB: a knowledge-base answer. Give question and answer, in the Indonesian the shop writes to customers. To change an existing answer, name it in knowledge (K1, …) instead of adding a near-duplicate. State no fact, price or term the findings and the knowledge base do not give.",
  "- RULE: a change to how the bot behaves, which a developer must make.",
  "- POS: a record in the shop's system that looks wrong.",
  "",
  "recurred: for each earlier change listed, its id as item, and recurred true when today's findings show the same problem again.",
  "",
  "Answer in the JSON format given.",
].join("\n");

export function buildReportPrompt(input: ReportInput): ReportPrompt {
  const handles = new Map<string, string>();
  const chats = new Map<string, ReportChat>();
  const findings = input.flags.map((f) => {
    const h = handles.get(f.from) ?? `c${handles.size + 1}`;
    handles.set(f.from, h);
    // A chat links to the first of its lines a finding names.
    if (!chats.get(h)?.messageId)
      chats.set(h, { from: f.from, messageId: f.messageId });
    return `${h} [${f.category}, ${f.severity}] "${noPhone(f.quote)}" — ${noPhone(f.suggestion)}`;
  });
  const knowledge = input.knowledge.map(
    (k) => `${k.handle}: Q: ${oneLine(k.question)} A: ${oneLine(k.answer)}`,
  );
  const earlier = input.earlierItems.map(
    (i) => `${i.id} [${i.kind}] ${noPhone(i.text)}`,
  );
  const user = [
    findings.length
      ? `Findings:\n${findings.join("\n")}`
      : "The review found nothing to report.",
    knowledge.length ? `Knowledge base:\n${knowledge.join("\n")}` : null,
    earlier.length
      ? `Earlier changes now in place:\n${earlier.join("\n")}`
      : null,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { system: REPORT_SYSTEM, user, chats };
}

const text = { type: "string" } as const;

/** The JSON shape the reporter answers in (`output_config.format`). */
export const REPORT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["insights", "wentWell", "wentWrong", "items", "recurred"],
  properties: {
    insights: text,
    wentWell: text,
    wentWrong: text,
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["kind", "text", "chats"],
        properties: {
          kind: { type: "string", enum: [...REVIEW_ITEM_KINDS] },
          proposalKind: { type: "string", enum: [...PROPOSAL_KINDS] },
          text,
          question: text,
          answer: text,
          knowledge: text,
          chats: { type: "array", items: text },
        },
      },
    },
    recurred: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["item", "recurred"],
        properties: { item: text, recurred: { type: "boolean" } },
      },
    },
  },
} as const;

export interface ReportItemDraft {
  readonly kind: ReviewItemKindCode;
  readonly proposalKind: ProposalKindCode | null;
  readonly text: string;
  readonly question: string | null;
  readonly answer: string | null;
  readonly knowledgeId: string | null;
  readonly threads: readonly ReportChat[];
}

export interface ParsedReport {
  readonly insights: string;
  readonly wentWell: string;
  readonly wentWrong: string;
  readonly items: readonly ReportItemDraft[];
  readonly recurred: readonly {
    readonly itemId: string;
    readonly recurred: boolean;
  }[];
}

/** Keeps its line breaks: a summary and an answer are read as written. */
const block = (v: unknown, n: number) =>
  typeof v === "string" ? v.trim().slice(0, n) : "";

/** `c2`, however it was written back: `C2`, `[c2]`. */
const handleIn = (v: unknown, letter: "c" | "k") => {
  const n = new RegExp(`${letter}(\\d+)`, "i").exec(String(v ?? ""))?.[1];
  return n ? `${letter === "k" ? "K" : "c"}${n}` : "";
};

const records = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.map((x) => (x ?? {}) as Record<string, unknown>) : [];

/**
 * Read the reporter's answer. A handle outside the maps is dropped, as is a
 * proposal of no known kind and a knowledge proposal without both its question
 * and answer; null when the text is not the report at all. `recurred` names
 * ids as the model wrote them — the caller updates only the ones it sent.
 */
export function readReport(
  answer: string,
  chats: ReadonlyMap<string, ReportChat>,
  knowledge: ReadonlyMap<string, string>,
): ParsedReport | null {
  const parsed = parseAnswer(answer) as Record<string, unknown> | null;
  if (!Array.isArray(parsed?.["items"])) return null;
  const items: ReportItemDraft[] = [];
  for (const r of records(parsed["items"])) {
    const kind = codeOf(r["kind"]);
    if (!(REVIEW_ITEM_KINDS as readonly unknown[]).includes(kind)) continue;
    const proposalKind =
      kind === "PROPOSAL" &&
      (PROPOSAL_KINDS as readonly unknown[]).includes(codeOf(r["proposalKind"]))
        ? (codeOf(r["proposalKind"]) as ProposalKindCode)
        : null;
    if (kind === "PROPOSAL" && !proposalKind) continue;
    const isKb = proposalKind === "KB";
    const question = isKb ? clip(r["question"], ITEM_MAX) : "";
    const reply = isKb ? block(r["answer"], ANSWER_MAX) : "";
    const line = clip(r["text"], ITEM_MAX);
    if (!line || (isKb && (!question || !reply))) continue;
    const handles = Array.isArray(r["chats"]) ? r["chats"] : [];
    items.push({
      kind: kind as ReviewItemKindCode,
      proposalKind,
      text: line,
      question: question || null,
      answer: reply || null,
      knowledgeId: isKb
        ? (knowledge.get(handleIn(r["knowledge"], "k")) ?? null)
        : null,
      threads: [...new Set(handles.map((h) => handleIn(h, "c")))].flatMap(
        (h) => chats.get(h) ?? [],
      ),
    });
  }
  return {
    insights: block(parsed["insights"], SUMMARY_MAX),
    wentWell: block(parsed["wentWell"], SUMMARY_MAX),
    wentWrong: block(parsed["wentWrong"], SUMMARY_MAX),
    items,
    recurred: records(parsed["recurred"]).flatMap((r) =>
      typeof r["item"] === "string" && typeof r["recurred"] === "boolean"
        ? [{ itemId: r["item"].trim(), recurred: r["recurred"] }]
        : [],
    ),
  };
}
