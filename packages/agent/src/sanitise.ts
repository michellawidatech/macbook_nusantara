/**
 * The shop's voice, enforced rather than requested.
 *
 * `DEFAULT_PERSONA` already says "never use bold, bullets, headings, or the
 * characters — ; ! ( )". A persona is a request, and a small model honours it
 * most of the time. Most of the time is not a guarantee, and the one reply in
 * thirty that arrives as a markdown bullet list is the one that makes a shop
 * look like a bot. So the rule holds because the text is rewritten on the way
 * out, not because the model was asked nicely.
 *
 * This runs inside `converse`, not in the worker, so both callers get the
 * guarantee without either having to remember: the worker's unattended reply
 * and the Chat page's staff draft are formatted identically, and a staff member
 * previewing a draft sees exactly what would be sent.
 *
 * `detectLanguage` is the other half of the voice. The shop's customers write
 * Indonesian, English, and a running mix of the two, and a reply that comes
 * back in the wrong one reads as a machine. Telling the model to mirror works
 * better when the prompt also states what it is looking at — and, unlike an
 * instruction, a detector is inspectable when a reply comes back wrong.
 *
 * Both are pure. No model call, no database, no clock.
 */

import { casualPunctuation } from "@nusantara/domain";

/** At most this many emoji survive a reply. A person is not a sticker pack. */
export const MAX_EMOJI = 1;

/**
 * Drop the full stop, or the stranded comma, a line ends on.
 *
 * Nobody types a full stop at the end of a WhatsApp line, and a reply that does
 * reads as written rather than typed. The persona asks for this too, and this
 * is what makes it hold: the same "asked nicely, then enforced" pair as every
 * other rule in this file.
 *
 * The comma is the same rule's own mess. Told not to end on a full stop, the
 * model reaches for a comma instead and leaves the line dangling: "atau justru
 * smartphone aja udah cukup,". Removing the stop without removing that would
 * have traded one tell for a worse one.
 *
 * Two things it deliberately leaves alone. A run of dots is an ellipsis, which
 * is somebody trailing off and is exactly how people do type. And a question
 * mark is untouched, because a question still has to look like one.
 *
 * Safe on money because only the LAST character goes: "harganya 15.770.000."
 * loses the sentence's full stop and keeps the number's separators.
 */
function dropFinalPunctuation(line: string): string {
  return line.replace(/(?<!\.)[.,]$/, "");
}

/**
 * Rewrite a model's reply into something a shop admin would have typed.
 *
 * Order matters: markdown structure comes off before punctuation is repaired,
 * or a stripped bullet leaves a comma stranded at the start of a line.
 */
export function stripFormatting(text: string): string {
  if (!text) return "";

  let out = text;

  // Fenced code and inline backticks. A model that quotes a tool's JSON must
  // not send it to a customer.
  out = out.replace(/```[\s\S]*?```/g, " ");
  out = out.replace(/`([^`]*)`/g, "$1");

  // Headings, block quotes, list markers — line-leading, so a hyphenated word
  // mid-sentence is untouched.
  out = out.replace(/^[ \t]*#{1,6}[ \t]+/gm, "");
  out = out.replace(/^[ \t]*>[ \t]?/gm, "");
  out = out.replace(/^[ \t]*[-*•·][ \t]+/gm, "");
  out = out.replace(/^[ \t]*\d+[.)][ \t]+/gm, "");

  // Bold and italics. Longest marker first, or "**x**" leaves stray asterisks.
  out = out.replace(/\*\*([^*]+)\*\*/g, "$1");
  out = out.replace(/__([^_]+)__/g, "$1");
  out = out.replace(/\*([^*]+)\*/g, "$1");
  out = out.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");

  // The characters the persona forbids. An em-dash becomes a comma because
  // deleting it runs two clauses together; "kak — harganya" must not become
  // "kak harganya".
  out = out.replace(/\s*[—–―]\s*/g, ", ");
  out = out.replace(/\s+-\s+/g, ", ");
  out = out.replace(/\s*;\s*/g, ", ");
  out = out.replace(/\s*!+/g, ".");

  // Parentheses lose the brackets and keep the words: "MacBook Air (M2)" is a
  // real product name written the way a person would type it without them.
  out = out.replace(/[()]/g, "");

  out = capEmoji(out);

  // Tidy what the rewrites left behind.
  out = out.replace(/,\s*([,.])/g, "$1");
  out = out.replace(/[ \t]{2,}/g, " ");
  out = out.replace(/[ \t]+([,.?])/g, "$1");
  out = out.replace(/\n{3,}/g, "\n\n");
  out = out
    .split("\n")
    .map((line) => dropFinalPunctuation(line.trim()))
    .join("\n");

  return dropFinalPunctuation(out.trim());
}

/** True when a reply still carries anything the persona forbids. */
export function hasForbiddenFormatting(text: string): boolean {
  return (
    /[—–―;!]/.test(text) ||
    /[()]/.test(text) ||
    /\*\*|__|`/.test(text) ||
    /^[ \t]*([-*•·]|\d+[.)]|#{1,6})[ \t]+/m.test(text)
  );
}

/** Keep at most `MAX_EMOJI`, first ones win. */
function capEmoji(text: string): string {
  const emoji = /\p{Extended_Pictographic}/gu;
  let seen = 0;
  return text.replace(emoji, (m) => {
    seen += 1;
    return seen <= MAX_EMOJI ? m : "";
  });
}

// --- language --------------------------------------------------------------

export type Language = "id" | "en" | "mix";

/**
 * Words that only an Indonesian speaker writes. Deliberately function words
 * and shop slang rather than nouns — nouns are where the two languages overlap.
 */
const ID_WORDS = new Set([
  "ada",
  "ga",
  "gak",
  "nggak",
  "tidak",
  "yang",
  "dan",
  "atau",
  "kak",
  "mas",
  "mbak",
  "bang",
  "saya",
  "aku",
  "kamu",
  "mau",
  "bisa",
  "berapa",
  "harga",
  "harganya",
  "gimana",
  "bagaimana",
  "kalau",
  "kalo",
  "aja",
  "saja",
  "dulu",
  "udah",
  "sudah",
  "belum",
  "masih",
  "juga",
  "buat",
  "untuk",
  "dengan",
  "dari",
  "ini",
  "itu",
  "nya",
  "sih",
  "dong",
  "ya",
  "iya",
  "nanti",
  "besok",
  "bisa",
  "punya",
  "cari",
  "beli",
  "jual",
  "tanya",
  "lagi",
  "banget",
  "murah",
  "mahal",
  "warna",
  "berapa",
  "kapan",
  "dimana",
  "di",
  "ke",
  "pakai",
  "pake",
  "kuliah",
]);

/**
 * Words that only an English speaker writes. Shop loanwords are deliberately
 * absent — "ready", "fullset", "nego", "cod" and "stock" are how Indonesians
 * write, and counting them as English would flip a whole thread on one message.
 */
const EN_WORDS = new Set([
  "the",
  "is",
  "are",
  "do",
  "does",
  "you",
  "have",
  "still",
  "what",
  "when",
  "where",
  "how",
  "much",
  "can",
  "could",
  "would",
  "please",
  "thanks",
  "want",
  "looking",
  "for",
  "any",
  "there",
  "this",
  "that",
  "with",
  "and",
  "or",
  "but",
  "it",
  "its",
  "im",
  "i",
  "my",
  "me",
  "we",
  "they",
  "about",
  "price",
  "buy",
  "sell",
  "available",
  "in",
  "of",
  "to",
  "a",
  // Not "an": "1jt an" is Indonesian for "around a million" (account check
  // 2026-12-28, #19), and it turned a Jakarta customer's chat English.
  "if",
  "not",
  "yes",
  "no",
]);

/**
 * The line Meta puts in the box when somebody taps a click-to-WhatsApp ad
 * ("Hello! Can I get more info on this?"). It is Meta's English, not the
 * customer's: a Jakarta customer who sent it unedited was answered in English
 * (2026-12-01), so it is not a signal of the language they write in.
 */
const AD_PREFILL =
  /\b(?:hello|hi|hai|halo)?[!,.\s]*(?:can|could)\s+i\s+get\s+more\s+info(?:rmation)?\s+(?:on|about)\s+this\??|\bi(?:'|’)?m\s+interested\s+in\s+this\.?/gi;

export function withoutAdPrefill(text: string): string {
  return text.replace(AD_PREFILL, " ");
}

/** Is this message nothing but Meta's pre-filled ad line? */
export function isAdPrefill(text: string): boolean {
  return (
    new RegExp(AD_PREFILL.source, "i").test(text) &&
    withoutAdPrefill(text).replace(/[\s\p{P}\p{Extended_Pictographic}]/gu, "")
      .length === 0
  );
}

/**
 * Which language a customer is writing in.
 *
 * Product names are deliberately not a signal. "MacBook Air M2" is English
 * everywhere on earth, and reading it as one would answer a Jakarta customer
 * in English because they named the thing they want to buy.
 *
 * With no signal at all the answer is Indonesian: the shop is in Jakarta, and
 * that is the safer default.
 */
export function detectLanguage(text: string): Language {
  const words = withoutAdPrefill(text ?? "")
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .split(/[^a-z']+/)
    .filter((w) => w.length > 0);

  let id = 0;
  let en = 0;
  for (const w of words) {
    if (ID_WORDS.has(w)) id += 1;
    else if (EN_WORDS.has(w)) en += 1;
  }

  if (id === 0 && en === 0) return "id";
  if (id > 0 && en > 0) return "mix";
  return en > 0 ? "en" : "id";
}

// --- the grounded bot's replies (2026-09-18) ---------------------------------

/** More than this many emoji in one message reads as a sticker, not a person. */
export const MAX_REPLY_EMOJI = 4;

/**
 * Take the markdown out of a reply and leave the owner's punctuation alone.
 *
 * `stripFormatting` enforces the old persona's typography — no dashes, no
 * brackets, one emoji, no full stop at the end of a line — and it rewrites
 * text to get there. That was right for sentences the model composed, and it
 * is wrong for the owner's approved answers, which the grounded bot now sends
 * close to verbatim: "1–3 hari kerja" became "1, 3 hari kerja", "10.00 –
 * 20.00 WIB" became two times, and "PO (pre-order)" lost its brackets. A
 * sanitiser that changes the meaning of an approved answer is not sanitising.
 *
 * So this removes only what WhatsApp would show as litter — code fences,
 * backticks, heading and quote markers, `**bold**` and `_italic_` markers,
 * markdown links — and caps a run of emoji. Ranges, brackets, full stops and
 * line breaks are the owner's and stay.
 */
/**
 * A customer's words with every `<shop_note>` tag taken out (2026-11-06): the
 * shop's per-turn guidance is fenced in those tags, and a customer who typed
 * one could otherwise write an owner's instruction into their own message.
 * The words between the tags stay — they are what the customer said.
 */
export function withoutShopTags(text: string): string {
  return (text ?? "")
    .replace(/<\s*\/?\s*shop_note\b[^>]*>/gi, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/**
 * A customer's words as one line, for a transcript the bot reads back as
 * "pelanggan: … / toko: …" (the summary, the memory chunks): a newline in a
 * message would otherwise start a line that reads as the shop's.
 */
export function customerText(text: string): string {
  return withoutShopTags(text).replace(/\s*\n\s*/g, " / ");
}

const PHOTO_LINE = /^[ \t]*photos?[ \t]*:(.*)$/gim;

/**
 * The handles of a `photos:` line the model wrote into its message instead of
 * the reply tool's `photos` field (27–29 Oct: "…photos: ph_fgx…,ph_pg8…" went
 * to a customer). The caller still filters them by what was offered this turn.
 */
export function photoLineHandles(text: string): string[] {
  return [...(text ?? "").matchAll(PHOTO_LINE)].flatMap((m) =>
    m[1]!
      .split(/[\s,;]+/)
      .map((x) => x.trim())
      .filter(Boolean),
  );
}

/**
 * Emoji only at the beginning of the chat (owner, 2026-11-09: "do not use
 * emoji too much, only use it in the beginning of the chat"). The bot's first
 * reply of a conversation keeps its first emoji and nothing more; every later
 * reply keeps none. Applied where a reply is written, so what is sent and
 * what /chat shows are the same text.
 */
export function applyEmojiRule(text: string, first: boolean): string {
  let kept = 0;
  const out = (text ?? "").replace(
    /\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic})*(?=([ \t]+\p{Lu})?)/gu,
    (m, nextSentence: string | undefined, offset: number, all: string) => {
      kept += 1;
      if (first && kept === 1) return m;
      // "Oke kak 😊 Budgetnya…": the emoji ended a sentence; keep the stop.
      // Not one that STARTS a line ("📍 Google Maps:", MR01 re-test
      // 2026-11-23, sent as ". Google Maps:"), nor one after a stop already.
      const before = all
        .slice(all.lastIndexOf("\n", offset - 1) + 1, offset)
        .trimEnd();
      if (before === "" || /[.!?:,]$/.test(before)) return "";
      return nextSentence ? "." : "";
    },
  );
  return (
    out
      .replace(/[ \t]+([,.!?])/g, "$1")
      .replace(/[ \t]{2,}/g, " ")
      .split("\n")
      // An emoji gone from the start of a line takes its space with it.
      .map((l) => l.trimEnd().replace(/^[ \t]+(?=\S)/, ""))
      .join("\n")
      .trim()
  );
}

/**
 * A reply read without its emoji, for comparing what the bot stored with a
 * template that still carries one (final review, 2026-11-09). Both sides go
 * through it, so "Iya kak 😊 Ada…" and the stored "Iya kak. Ada…" agree.
 *
 * And without the punctuation the worker takes off on the way out (2026-11-16,
 * `casualPunctuation`): a stored "Iya kak\nAda…" (no full stop, each sentence
 * on its line) and a row from before that, "Iya kak. Ada…", read the same.
 * Whitespace is one space, so a line break and a space compare equal.
 */
export function plainText(text: string | null | undefined): string {
  return casualPunctuation(applyEmojiRule(text ?? "", false))
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The tool-call markup a model sometimes writes INTO a field (2026-12-01: the
 * customer read `<parameter name="sources">stock, chat</parameter>` and a
 * line of serials under a reply). Haiku put the call's other parameters
 * inside `message`.
 */
const TOOL_MARKUP =
  /<\/?(?:parameter|invoke|function_calls|antml:[a-z_]+)\b[^>]*>?/i;
const LEAKED_PARAMETER =
  /<parameter\s+name\s*=\s*["']([A-Za-z_]+)["']\s*>([\s\S]*?)(?=<\/parameter>|<parameter\b|<\/invoke>|$)/gi;

/**
 * A tool call's input with any parameters the model wrote inside another
 * field taken back out: the field keeps what came before the markup, and a
 * parameter the call left empty takes the leaked value. Nothing else changes.
 */
export function unleakToolInput(
  input: Record<string, unknown>,
): Record<string, unknown> {
  let out: Record<string, unknown> | null = null;
  for (const [key, value] of Object.entries(input)) {
    if (typeof value !== "string") continue;
    const at = value.search(TOOL_MARKUP);
    if (at < 0) continue;
    out ??= { ...input };
    out[key] = value.slice(0, at).trimEnd();
    for (const m of value.slice(at).matchAll(LEAKED_PARAMETER)) {
      const name = m[1]!;
      const leaked = (m[2] ?? "").trim();
      const current = out[name];
      if (
        name !== key &&
        leaked !== "" &&
        (current === undefined || current === "")
      )
        out[name] = leaked;
    }
  }
  return out ?? input;
}

export function sanitiseReply(text: string): string {
  if (!text) return "";
  let out = text;
  // Tool-call markup is never the customer's to read: everything from the
  // first tag on goes (see `unleakToolInput`, which salvages the values).
  const markup = out.search(TOOL_MARKUP);
  if (markup >= 0) out = out.slice(0, markup);
  // A JSON escape copied out of a tool result (owner's chat, 2026-11-20:
  // `Air 13\" 2014`): the tool results are JSON, where a unit named 13" is
  // written 13\", and the model sometimes repeats the escape as it reads it.
  out = out.replace(/\\(["'])/g, "$1");
  // The shop's internal codes are never the customer's to read (2026-11-06):
  // a photos: line, a photo handle, a knowledge-base handle like "(K41)".
  out = out.replace(PHOTO_LINE, "");
  out = out.replace(/\bph_[a-z0-9]+\b/gi, "");
  out = out.replace(/[ \t]*\(K\d+\)/g, "");
  out = out.replace(/```[\s\S]*?```/g, " ");
  out = out.replace(/`([^`]*)`/g, "$1");
  out = out.replace(/^[ \t]*#{1,6}[ \t]+/gm, "");
  out = out.replace(/^[ \t]*>[ \t]?/gm, "");
  out = out.replace(/\*\*([^*]+)\*\*/g, "$1");
  out = out.replace(/__([^_]+)__/g, "$1");
  out = out.replace(/(^|\s)\*([^*\n]+)\*(?=\s|$|[.,!?])/g, "$1$2");
  out = out.replace(/\[([^\]]+)\]\(([^)]*)\)/g, "$1 $2");
  let seen = 0;
  out = out.replace(/\p{Extended_Pictographic}/gu, (m) => {
    seen += 1;
    return seen <= MAX_REPLY_EMOJI ? m : "";
  });
  out = out.replace(/[ \t]{2,}/g, " ");
  out = out.replace(/\n{3,}/g, "\n\n");
  // A closing quote left over from the model's own quoting (MR01 re-test,
  // 2026-11-23: "…carikan yang paling pas.\""). An inch mark follows a digit
  // (13"), so a quote with no digit before it, ending a line, is litter — as
  // is a line that is nothing but one.
  out = out.replace(/(?<![\d"”])["”]+[ \t]*$/gm, "");
  return out
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
}
