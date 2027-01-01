/**
 * Who answers a chat right now: the bot or a person (owner, 2026-12-28: *"make
 * sure we separate handled by human and the chatbot so human knows which one
 * they should answer"*).
 *
 * One reading for the inbox list, the conversation header and their tests.
 * A chat is the STAFF's when any of these holds, checked in this order so the
 * reason shown is the one somebody can act on:
 *
 * - `AB_STAFF` — the A/B test put it in the staff group (or past the day's cap);
 * - `BOT_OFF` — a colleague switched the bot off for this customer;
 * - `INSTAGRAM_OFF` — an Instagram DM while the Instagram bot is off;
 * - `HUMAN_WINDOW` — Instagram past 24 hours: only a person may reply;
 * - `HANDED_OVER` — the bot handed a message to a person and nobody answered;
 * - `LIMIT` — the bot has sent its replies for this conversation (24 h),
 *   unless the chat is in the A/B test's bot group, which has no limit;
 * - `TASK` — an open task (negotiation, closing, a DP to verify…);
 * - `STAFF_ACTIVE` — a colleague replied in the last 15 minutes, so the bot
 *   stays out.
 *
 * Otherwise the bot answers it. Pure: no clock, no I/O — the caller passes
 * what it read.
 */
export type ChatHandler = "BOT" | "STAFF";

export type StaffReason =
  | "AB_STAFF"
  | "BOT_OFF"
  | "INSTAGRAM_OFF"
  | "HUMAN_WINDOW"
  | "HANDED_OVER"
  | "LIMIT"
  | "TASK"
  | "STAFF_ACTIVE";

export interface ChatHandlerFacts {
  /** The A/B test keeps the bot out of this chat. */
  readonly abStaff: boolean;
  /** An active BOT-group chat (`botGroupActive`): no reply limit. */
  readonly botGroup: boolean;
  /** `WaThreadMemory.autoReply` read through `botSwitchedOff`; true when no row. */
  readonly autoReply: boolean;
  readonly instagram: boolean;
  /** The Instagram switch on Chatbot → Settings. */
  readonly instagramBotOn: boolean;
  /** Instagram past its 24-hour window. */
  readonly humanAgentOnly: boolean;
  readonly handedOver: boolean;
  /** Bot replies in this conversation's limit window. */
  readonly botTurns: number;
  /** `BOT_REPLY_LIMIT`. */
  readonly replyLimit: number;
  readonly openTasks: number;
  /** A colleague replied within the bot's stand-back window. */
  readonly staffActive: boolean;
}

export interface ChatHandlerReading {
  readonly handler: ChatHandler;
  readonly reason: StaffReason | null;
}

export function chatHandler(f: ChatHandlerFacts): ChatHandlerReading {
  const reason: StaffReason | null = f.abStaff
    ? "AB_STAFF"
    : !f.autoReply
      ? "BOT_OFF"
      : f.instagram && !f.instagramBotOn
        ? "INSTAGRAM_OFF"
        : f.humanAgentOnly
          ? "HUMAN_WINDOW"
          : f.handedOver
            ? "HANDED_OVER"
            : !f.botGroup && f.botTurns >= f.replyLimit
              ? "LIMIT"
              : f.openTasks > 0
                ? "TASK"
                : f.staffActive
                  ? "STAFF_ACTIVE"
                  : null;
  return { handler: reason ? "STAFF" : "BOT", reason };
}
