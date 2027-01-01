/**
 * The A/B test's report (owner, 2026-12-28): the same questions the
 * 2026-12-18 before/after analysis asked, asked of the two groups on the
 * SAME days, so ad volume and season cancel out.
 *
 * Per group: how many new chats, how many got any answer, how fast, whether
 * the customer wrote again, how many sent one message and left, how many
 * messages staff typed, and — the question the test exists for — how many
 * bought within 14 days at the POS (matched by phone) and for how much.
 *
 * It also lists every sale since the test began, with the group of the chat
 * that bought and whether the bot converted it.
 *
 * Only Gading Serpong's sales and customers are read: the chatbot is that
 * store's, and it may see no other.
 *
 * `summarise` is pure so a test can read the arithmetic; `loadAbReport`
 * fetches the rows.
 */
import {
  CHATBOT_STORE,
  SOURCE_OF_PLATFORM,
  type PrismaClient,
  type SaleSource,
} from "@nusantara/db";
import type { AbConfig, ChatArm } from "@nusantara/domain";
import { loadAbState } from "@nusantara/agent";

export const SALE_WINDOW_DAYS = 14;
const DAY_MS = 86_400_000;
const FAST_MS = 5 * 60_000;

export interface ThreadFacts {
  readonly from: string;
  readonly arm: ChatArm;
  readonly firstAt: Date;
  /** Every inbound message's time. */
  readonly inbound: readonly Date[];
  /** Every reply's time, from the bot or a person. */
  readonly replies: readonly Date[];
  readonly botReplies: number;
  readonly staffReplies: number;
  readonly handedOver: boolean;
  readonly switchedOn: boolean;
  /** POS sales to this number within the window: their totals, in rupiah. */
  readonly sales: readonly bigint[];
}

/** A sale counts for a chat from its first message to 14 days after. */
export function withinSaleWindow(firstAt: Date, at: Date): boolean {
  return (
    at >= firstAt &&
    at.getTime() <= firstAt.getTime() + SALE_WINDOW_DAYS * DAY_MS
  );
}

export interface AbPurchase {
  readonly code: string;
  readonly at: string;
  /** Rupiah, as a string. */
  readonly total: string;
  readonly platform: SaleSource;
  readonly group: ChatArm | "NOT_IN_TEST" | "NO_PHONE";
  /** Whole days from the chat's first message; null outside the test. */
  readonly daysFromFirstMessage: number | null;
  readonly botReplied: boolean;
  readonly handedOver: boolean;
  /** Bot group, and bought within the sale window. */
  readonly convertedByBot: boolean;
}

export interface ArmSummary {
  readonly arm: ChatArm;
  readonly chats: number;
  readonly answeredPct: number | null;
  readonly firstReplyMedianS: number | null;
  readonly within5MinPct: number | null;
  readonly wroteAgainPct: number | null;
  readonly oneMessagePct: number | null;
  readonly botRepliesPerChat: number | null;
  readonly staffRepliesPerChat: number | null;
  readonly handedOverPct: number | null;
  readonly switchedOn: number;
  /** Chats with at least one sale in the window. */
  readonly buyers: number;
  readonly buyerPct: number | null;
  /** Rupiah, as a string (CLAUDE.md: money is never a JS number). */
  readonly revenue: string;
}

const pct = (n: number, d: number) =>
  d === 0 ? null : Math.round((1000 * n) / d) / 10;

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export function summariseArm(
  arm: ChatArm,
  threads: readonly ThreadFacts[],
): ArmSummary {
  const ts = threads.filter((t) => t.arm === arm);
  const firstReply = ts.map((t) => {
    const r = t.replies
      .filter((x) => x >= t.firstAt)
      .sort((a, b) => a.getTime() - b.getTime())[0];
    return r ? r.getTime() - t.firstAt.getTime() : null;
  });
  const answered = firstReply.filter((x): x is number => x !== null);
  const wroteAgain = ts.filter((t, i) => {
    const r = firstReply[i];
    if (r === null || r === undefined) return false;
    const at = t.firstAt.getTime() + r;
    return t.inbound.some((x) => x.getTime() > at);
  }).length;
  const buyers = ts.filter((t) => t.sales.length > 0);
  const revenue = buyers.reduce(
    (sum, t) => sum + t.sales.reduce((a, b) => a + b, 0n),
    0n,
  );
  const per = (n: number) =>
    ts.length === 0 ? null : Math.round((10 * n) / ts.length) / 10;
  return {
    arm,
    chats: ts.length,
    answeredPct: pct(answered.length, ts.length),
    firstReplyMedianS: (() => {
      const m = median(answered);
      return m === null ? null : Math.round(m / 1000);
    })(),
    within5MinPct: pct(answered.filter((x) => x <= FAST_MS).length, ts.length),
    wroteAgainPct: pct(wroteAgain, ts.length),
    oneMessagePct: pct(
      ts.filter((t) => t.inbound.length <= 1).length,
      ts.length,
    ),
    botRepliesPerChat: per(ts.reduce((a, t) => a + t.botReplies, 0)),
    staffRepliesPerChat: per(ts.reduce((a, t) => a + t.staffReplies, 0)),
    handedOverPct: pct(ts.filter((t) => t.handedOver).length, ts.length),
    switchedOn: ts.filter((t) => t.switchedOn).length,
    buyers: buyers.length,
    buyerPct: pct(buyers.length, ts.length),
    revenue: revenue.toString(),
  };
}

/**
 * The difference in buying rate, BOT minus STAFF, with a 95% interval
 * (normal approximation). `conclusive` only when the interval leaves zero
 * out — until then the honest reading is "not enough chats yet".
 */
export function buyerDifference(
  bot: ArmSummary,
  staff: ArmSummary,
): {
  diffPct: number;
  lowPct: number;
  highPct: number;
  conclusive: boolean;
} | null {
  if (bot.chats === 0 || staff.chats === 0) return null;
  const p1 = bot.buyers / bot.chats;
  const p2 = staff.buyers / staff.chats;
  const se = Math.sqrt(
    (p1 * (1 - p1)) / bot.chats + (p2 * (1 - p2)) / staff.chats,
  );
  const d = p1 - p2;
  const r = (x: number) => Math.round(x * 1000) / 10;
  const low = d - 1.96 * se;
  const high = d + 1.96 * se;
  return {
    diffPct: r(d),
    lowPct: r(low),
    highPct: r(high),
    conclusive: se > 0 && (low > 0 || high < 0),
  };
}

/** A phone in the one form WhatsApp sends it: digits, country code 62. */
export function normalisePhone(raw: string | null | undefined): string | null {
  const d = (raw ?? "").replace(/\D/g, "");
  if (d.length < 8) return null;
  if (d.startsWith("62")) return d;
  if (d.startsWith("0")) return `62${d.slice(1)}`;
  if (d.startsWith("8")) return `62${d}`;
  return d;
}

export interface AbReport {
  readonly config: {
    readonly start: string;
    readonly end: string | null;
    readonly pct: number;
    readonly cap: number;
  } | null;
  readonly running: boolean;
  readonly asOf: string;
  readonly saleWindowDays: number;
  readonly arms: readonly ArmSummary[];
  readonly difference: ReturnType<typeof buyerDifference>;
  /** Every sale since the test began, newest first. */
  readonly purchases: readonly AbPurchase[];
}

function configOut(cfg: AbConfig | null): AbReport["config"] {
  return cfg
    ? {
        start: cfg.start.toISOString(),
        end: cfg.end?.toISOString() ?? null,
        pct: cfg.pct,
        cap: cfg.cap,
      }
    : null;
}

export async function loadAbReport(
  db: PrismaClient,
  now: Date = new Date(),
): Promise<AbReport> {
  const state = await loadAbState(db, now);
  const froms = [...state.arms.keys()];
  const empty: AbReport = {
    config: configOut(state.cfg),
    running: state.running,
    asOf: now.toISOString(),
    saleWindowDays: SALE_WINDOW_DAYS,
    arms: (["BOT", "STAFF", "OVERFLOW"] as const).map((a) =>
      summariseArm(a, []),
    ),
    difference: null,
    purchases: [],
  };
  if (!state.cfg) return empty;

  const [messages, phoneSends, orders] = await Promise.all([
    db.waMessage.findMany({
      where: {
        from: { in: froms },
        direction: "IN",
        ts: { gte: state.cfg.start },
      },
      select: {
        from: true,
        ts: true,
        status: true,
        intent: true,
        replyText: true,
        answeredAt: true,
        answeredByAgent: true,
        answeredById: true,
      },
    }),
    // Replies a colleague sent from the shop's phone (coexistence): the
    // webhook records each echo as an already-SENT outbox row.
    db.outbox.findMany({
      where: {
        status: "SENT",
        sentAt: { gte: state.cfg.start },
        payload: { path: ["source"], equals: "phone" },
      },
      select: { payload: true, sentAt: true },
    }),
    db.order.findMany({
      where: {
        storeId: CHATBOT_STORE,
        status: { not: "BATAL" },
        ts: { gte: state.cfg.start },
      },
      orderBy: [{ ts: "desc" }, { code: "desc" }],
      select: {
        code: true,
        ts: true,
        total: true,
        platform: true,
        customer: { select: { phone: true } },
      },
    }),
  ]);

  const sold = orders.map((o) => ({
    ...o,
    phone: normalisePhone(o.customer?.phone),
  }));
  const ordersOf = new Map<string, typeof sold>();
  for (const o of sold)
    if (o.phone) ordersOf.set(o.phone, [...(ordersOf.get(o.phone) ?? []), o]);

  const facts: ThreadFacts[] = [];
  const firstOf = new Map<string, Date>();
  for (const m of messages) {
    const f = firstOf.get(m.from);
    if (!f || m.ts < f) firstOf.set(m.from, m.ts);
  }
  for (const [from, arm] of state.arms) {
    const firstAt = firstOf.get(from);
    if (!firstAt) continue;
    const mine = messages.filter((m) => m.from === from);
    const answered = mine.filter((m) => m.replyText && m.answeredAt);
    // One reply per turn: a turn stamps one answeredAt on every line it covers.
    const turns = new Map<number, (typeof answered)[number]>();
    for (const m of answered) turns.set(m.answeredAt!.getTime(), m);
    const phone = phoneSends
      .filter((o) => (o.payload as { to?: string } | null)?.to === from)
      .map((o) => o.sentAt!)
      .filter(Boolean);
    facts.push({
      from,
      arm,
      firstAt,
      inbound: mine.map((m) => m.ts),
      replies: [...[...turns.values()].map((m) => m.answeredAt!), ...phone],
      botReplies: [...turns.values()].filter((m) => m.answeredByAgent).length,
      staffReplies:
        [...turns.values()].filter((m) => !m.answeredByAgent && m.answeredById)
          .length + phone.length,
      // A staff reply moves the row off PERLU_STAF; the worker's `staf:`
      // intent stays, so a hand-over staff have closed still counts.
      handedOver: mine.some(
        (m) => m.status === "PERLU_STAF" || m.intent?.startsWith("staf:"),
      ),
      switchedOn: state.switchedOn.has(from),
      sales: (ordersOf.get(from) ?? [])
        .filter((o) => withinSaleWindow(firstAt, o.ts))
        .map((o) => o.total),
    });
  }
  const arms = (["BOT", "STAFF", "OVERFLOW"] as const).map((a) =>
    summariseArm(a, facts),
  );
  const factsOf = new Map(facts.map((f) => [f.from, f]));
  const purchases = sold.map((o): AbPurchase => {
    const found = o.phone ? factsOf.get(o.phone) : undefined;
    // A chat that only wrote in after the sale had nothing to do with it.
    const chat = found && found.firstAt <= o.ts ? found : undefined;
    return {
      code: o.code,
      at: o.ts.toISOString(),
      total: o.total.toString(),
      platform: SOURCE_OF_PLATFORM[o.platform],
      group: chat ? chat.arm : o.phone ? "NOT_IN_TEST" : "NO_PHONE",
      daysFromFirstMessage: chat
        ? Math.floor((o.ts.getTime() - chat.firstAt.getTime()) / DAY_MS)
        : null,
      // Before this sale: what the bot said afterwards sold nothing.
      botReplied:
        !!chat &&
        messages.some(
          (m) =>
            m.from === chat.from &&
            m.answeredByAgent &&
            m.replyText &&
            m.answeredAt &&
            m.answeredAt <= o.ts,
        ),
      handedOver: chat?.handedOver ?? false,
      convertedByBot:
        chat?.arm === "BOT" && withinSaleWindow(chat.firstAt, o.ts),
    };
  });
  return {
    ...empty,
    arms,
    difference: buyerDifference(arms[0]!, arms[1]!),
    purchases,
  };
}
