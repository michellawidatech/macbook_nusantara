/**
 * The bot answers the first few messages of a conversation and then hands
 * the chat to a person (owner, 2026-12-20: *"the chatbot will need to answer
 * for the first 2-3 chat … then escalate to staff"*), and a hand-over nobody
 * answers in ten minutes goes to Ko Ersen (*"if the staff have not answer in
 * 10 minutes, then it will escalate to Ko Ersen"*). Pure, apart from the one
 * count `botTurnsSince` reads.
 */

import type { PrismaClient } from "@nusantara/db";

/** Replies the bot sends in one conversation before a person takes over. */
export const BOT_REPLY_LIMIT = 3;

/**
 * A conversation, for the limit: the last 24 hours, and nothing before a
 * `/new` or a Clear chat (`resetPointFor`). A customer who comes back
 * tomorrow is greeted by the bot again.
 */
export const BOT_LIMIT_WINDOW_MS = 24 * 60 * 60_000;

/** What the customer hears when the bot's replies are used up. */
export const LIMIT_LINE =
  "Kak, aku sambungin ke tim kami ya biar dibantu langsung 🙏";

/** A hand-over waiting this long with no staff reply goes to the owner. */
export const ESCALATE_AFTER_MS = 10 * 60_000;

/**
 * A hand-over older than this is not escalated: the pass looks back this far
 * and no further, so a deploy does not wake the owner for last week's chats.
 */
export const ESCALATE_LOOKBACK_MS = 2 * 60 * 60_000;

/** Ko Ersen's WhatsApp (owner, 2026-12-20). `CHATBOT_ESCALATION_NUMBER` overrides. */
export const ESCALATION_NUMBER = "6281399996795";

/** The number escalations go to: `CHATBOT_ESCALATION_NUMBER`, else Ko Ersen. */
export function escalationNumber(
  env: Record<string, string | undefined> = process.env,
): string {
  const set = env["CHATBOT_ESCALATION_NUMBER"]?.replace(/\D/g, "");
  return set && set.length >= 6 ? set : ESCALATION_NUMBER;
}

/** Where the limit counts from: the later of 24 h ago and the reset point. */
export function limitWindowStart(now: Date, resetAt: Date | null): Date {
  const dayAgo = new Date(now.getTime() - BOT_LIMIT_WINDOW_MS);
  return resetAt && resetAt > dayAgo ? resetAt : dayAgo;
}

/**
 * Replies the bot sent in this thread since `since` — one per turn, however
 * many lines the turn answered (a turn stamps one `answeredAt` on them all).
 * A reply a colleague typed is not the bot's and does not count.
 */
export async function botTurnsSince(
  db: Pick<PrismaClient, "waMessage">,
  from: string,
  since: Date,
): Promise<number> {
  const rows = await db.waMessage.findMany({
    where: {
      from,
      direction: "IN",
      answeredByAgent: true,
      answeredAt: { gt: since },
    },
    distinct: ["answeredAt"],
    select: { answeredAt: true },
  });
  return rows.length;
}

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** The WhatsApp line the owner gets for a hand-over nobody has answered. */
export function escalationText(input: {
  readonly phone: string;
  readonly name: string | null;
  readonly customerText: string;
  readonly minutes: number;
  readonly url: string;
}): string {
  const who = input.name ? `${input.name} (${input.phone})` : input.phone;
  const said = clip(input.customerText, 160);
  return [
    `⚠️ Belum dibalas staf ${input.minutes} menit — ${who}`,
    said ? `"${said}"` : null,
    `Buka: ${input.url}`,
  ]
    .filter(Boolean)
    .join("\n");
}
