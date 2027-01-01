/**
 * Following up once, politely (owner, 2026-10-27): *"the goal of this chatbot
 * is to convert the casual chatter to a lead and even customer."* Three
 * messages the worker sends by itself, each at most once:
 *
 *  - **The visit reminders** (owner, 2026-11-23: *"following up a visit 1
 *    day before that or 1 hour before the appointment"* — this REPLACES the
 *    2026-10-27 single reminder at 09:00 on the day). The day before, at the
 *    visit's own clock time, *"… besok jam 15.00 kakak ada jadwal ke toko
 *    kami untuk lihat {unit}. Apakah jadi datang kak?"* — the answer is read
 *    by code (`visitReplyTurn`): yes keeps it and leaves a colleague "Perlu
 *    sambut", no closes it, a new time moves it. Then an hour before, the
 *    time and the shop's address. Each at most once per visit; a visit booked
 *    less than 6 hours before its day-before moment gets only the hour one.
 *  - **The quiet hot lead.** A 🔥 lead whose last message was the bot's and
 *    who has been quiet about twenty hours, with no visit booked, no task
 *    open and no "no" said, is nudged ONCE about the unit they asked about —
 *    *"… masih ready ya"* only while the shelf says so, else the closest unit
 *    that is. Never more than once a week.
 *  - **The DP reminder** (2026-10-27). A day before a DP hold runs out —
 *    *"Halo kak 😊 unit {unit} masih kami tahan sampai {tanggal} ya. Kalau
 *    mau dilunasi atau datang ambil, kabari kami aja kak 🙏"* — once per hold.
 *
 * ## Never to the A/B test's STAFF group
 *
 * *"Staff is completely by human"* (owner): while a test runs, a STAFF or
 * OVERFLOW chat gets no reminder and no nudge.
 *
 * ## Never twice, never inside a transaction with the network
 *
 * Each message is an `Outbox` WA_REPLY whose payload carries `followUp` (and
 * the visit's `reservationId`) — the marker every later pass reads, so a row
 * is never written twice. The check and the insert run under a per-thread
 * advisory lock inside one transaction, so two workers cannot both pass it.
 * The send pass delivers it like any reply; nothing here touches the network.
 *
 * ## Never on top of a reply (2026-10-27)
 *
 * Nothing is queued while the customer has a line waiting (BARU): the draft
 * pass is about to answer it — or is answering it right now, since the batch
 * stays BARU until its reply commits — and a reminder or a nudge landing
 * beside that reply is the double message the draft pass itself refuses to
 * send. Checked inside the queueing transaction, so a line committed before
 * the check holds the follow-up back to a later tick; one committed after it
 * arrived after the follow-up was decided, and is an ordinary next turn.
 *
 * ## The 24-hour window
 *
 * A free-form message reaches a customer only within 24 hours of their last
 * one (06 §11). The nudge is always inside it — it is sent at hour twenty.
 * The reminder may fall outside it, and is then sent ONLY through the linked
 * device (`WHATSAPP_TRANSPORT=baileys`), which has no window; on the Cloud API
 * it would need an approved template, so it is skipped and the reason logged.
 *
 * Runs as `nusantara_agent` (apps/worker/test/agentRole.test.ts).
 */

import {
  abGroups,
  finishReply,
  followUps,
  isInstagramThread,
  isLead,
  jakartaDayLabel,
  lastShownUnits,
  loadInstagramBot,
  phoneForms,
  resetPointFor,
  saysNo,
} from "@nusantara/agent";
import {
  CHATBOT_STORE,
  Prisma,
  TXN_TIMEOUTS,
  enqueueOutbox,
  type PrismaClient,
} from "@nusantara/db";
import type { Logger } from "@nusantara/logging";
import { WINDOW_MS } from "@nusantara/whatsapp";
import {
  botSwitchedOff,
  isIgThread,
  jakartaClock,
  jakartaDay,
  REPLY_KINDS,
} from "@nusantara/domain";

export type FollowUpKind =
  "visit_reminder" | "visit_reminder_hour" | "lead_nudge" | "dp_reminder";

export interface FollowUpDeps {
  readonly db: PrismaClient;
  readonly logger: Logger;
  /** How the worker sends: only the linked device may go past the window. */
  readonly transport: "cloud" | "baileys" | "chakra";
  readonly now?: () => Date;
  /** Messages one pass may queue, of each kind. */
  readonly maxPerTick?: number;
  /** How long a lead must have been quiet. Default 20 hours. */
  readonly quietMs?: number;
}

export interface FollowUpPassResult {
  readonly reminded: number;
  readonly nudged: number;
  /** DP holds reminded a day before they run out (2026-10-27). */
  readonly dpReminded?: number;
}

/** The A/B test's groups, as one pass read them. */
interface Groups {
  readonly staff: ReadonlySet<string>;
  readonly botGroup: ReadonlySet<string>;
}

/** Every visit, hold and unit a follow-up reads is Gading Serpong's (2026-12-04). */
const GS = { storeId: CHATBOT_STORE } as const;

/** A DP hold is reminded this long before `heldUntil`. */
export const DP_REMIND_BEFORE_MS = 24 * 3_600_000;

/** A lead is nudged after this long without a word. */
export const LEAD_QUIET_MS = 20 * 3_600_000;
/** And never again within this. */
export const NUDGE_EVERY_MS = 7 * 86_400_000;
/** A nudge leaves at least this much window for the send pass. */
const WINDOW_MARGIN_MS = 15 * 60_000;
/** The first visit reminder: a day before, at the visit's own time. */
export const DAY_BEFORE_MS = 24 * 3_600_000;
/** The second: an hour before. */
export const HOUR_BEFORE_MS = 3_600_000;
/**
 * A visit booked this close to its day-before moment needs no "besok"
 * reminder — they booked it a few hours ago — and gets only the hour one.
 */
export const DAY_BEFORE_NOTICE_MS = 6 * 3_600_000;

/**
 * Which reminder a visit is due now, if any (owner, 2026-11-23): the hour
 * one from an hour before; before that, the day-before one from a day
 * before. Never one whose moment came before the visit was booked.
 */
export function dueReminder(
  visit: Date,
  bookedAt: Date,
  now: Date,
): "visit_reminder" | "visit_reminder_hour" | null {
  if (now >= visit) return null;
  const hourAt = visit.getTime() - HOUR_BEFORE_MS;
  if (now.getTime() >= hourAt)
    return bookedAt.getTime() < hourAt ? "visit_reminder_hour" : null;
  const dayAt = visit.getTime() - DAY_BEFORE_MS;
  if (
    now.getTime() >= dayAt &&
    bookedAt.getTime() <= dayAt - DAY_BEFORE_NOTICE_MS
  )
    return "visit_reminder";
  return null;
}

/** The thread a reservation's E.164 phone belongs to. */
const waIdOf = (phone: string) => phone.replace(/^\+/, "");

const skuLabel = (sku: { name: string; variantLabel: string | null }) =>
  [sku.name, sku.variantLabel].filter(Boolean).join(" ");

/** Reminders skipped on the Cloud API, logged once per process each. */
const skippedOutsideWindow = new Set<string>();

/**
 * Queue one follow-up, unless one of this kind (for this visit) already
 * exists — checked under a per-thread advisory lock in the same transaction
 * as the insert, so two workers queue it once.
 */
async function queueOnce(
  db: PrismaClient,
  input: {
    readonly to: string;
    readonly body: string;
    readonly followUp: FollowUpKind;
    readonly reservationId?: string;
    /** For the nudge: only one in this many milliseconds. */
    readonly sinceMs?: number;
    readonly now: Date;
  },
): Promise<boolean> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`followup:${input.to}`}))`;
    // A line of theirs is waiting for the draft pass: answer that first.
    const waiting = await tx.waMessage.count({
      where: { from: input.to, direction: "IN", status: "BARU" },
    });
    if (waiting > 0) return false;
    const already = await tx.outbox.findFirst({
      where: {
        kind: { in: [...REPLY_KINDS] },
        AND: [
          { payload: { path: ["to"], equals: input.to } },
          { payload: { path: ["followUp"], equals: input.followUp } },
          ...(input.reservationId
            ? [
                {
                  payload: {
                    path: ["reservationId"],
                    equals: input.reservationId,
                  },
                },
              ]
            : []),
        ],
        ...(input.sinceMs
          ? { createdAt: { gt: new Date(input.now.getTime() - input.sinceMs) } }
          : {}),
      },
      select: { id: true },
    });
    if (already) return false;
    await enqueueOutbox(tx, {
      kind: "WA_REPLY",
      payload: {
        to: input.to,
        // A follow-up never opens a chat: no emoji (owner, 2026-11-09), and
        // no full stop at a line's end (2026-11-16).
        body: finishReply(input.body, { first: false }),
        followUp: input.followUp,
        ...(input.reservationId ? { reservationId: input.reservationId } : {}),
      } satisfies Prisma.InputJsonValue,
    });
    return true;
  }, TXN_TIMEOUTS);
}

/** The thread's newest inbound message, if it has one. */
async function lastInbound(db: PrismaClient, from: string) {
  return db.waMessage.findFirst({
    where: { from, direction: "IN" },
    orderBy: [{ ts: "desc" }, { id: "desc" }],
    select: {
      id: true,
      ts: true,
      text: true,
      status: true,
      answeredByAgent: true,
      answeredAt: true,
    },
  });
}

async function remindVisits(
  deps: FollowUpDeps,
  now: Date,
  max: number,
  ab: Groups,
): Promise<number> {
  const { db, logger } = deps;
  const visits = await db.reservation.findMany({
    where: {
      ...GS,
      status: "TERJADWAL",
      OR: [
        // A visit the bot booked holds nothing: no items (2026-10-27).
        { source: "AGEN", items: { none: {} } },
        // Since 2026-10-27 the bot files a request and a person approves it
        // (2026-11-06): a STAF reservation linked to that proposal. With no
        // DP it holds nothing either; a DP has its own reminder.
        { source: "STAF", proposal: { isNot: null }, payments: { none: {} } },
      ],
      phone: { not: null },
      scheduledFor: {
        gt: now,
        lte: new Date(now.getTime() + DAY_BEFORE_MS),
      },
    },
    select: {
      id: true,
      code: true,
      phone: true,
      scheduledFor: true,
      createdAt: true,
      proposal: {
        select: {
          items: {
            orderBy: { sortOrder: "asc" },
            take: 1,
            select: {
              unit: {
                select: { sku: { select: { name: true, variantLabel: true } } },
              },
            },
          },
        },
      },
    },
    orderBy: { scheduledFor: "asc" },
    take: 50,
  });

  let queued = 0;
  for (const v of visits) {
    if (queued >= max) break;
    const kind = dueReminder(v.scheduledFor!, v.createdAt, now);
    if (kind === null) continue;
    const to = waIdOf(v.phone!);
    if (ab.staff.has(to)) continue;
    const memory = await db.waThreadMemory.findUnique({
      where: { from: to },
      select: { autoReply: true, autoReplyById: true },
    });
    if (botSwitchedOff(memory, ab.botGroup.has(to))) continue;
    const last = await lastInbound(db, to);
    const inWindow =
      last !== null &&
      now.getTime() - last.ts.getTime() < WINDOW_MS - WINDOW_MARGIN_MS;
    // A linked WhatsApp device has no window; Instagram always does.
    if (!inWindow && (deps.transport !== "baileys" || isIgThread(to))) {
      if (!skippedOutsideWindow.has(v.id)) {
        skippedOutsideWindow.add(v.id);
        if (skippedOutsideWindow.size > 5_000) skippedOutsideWindow.clear();
        logger.info(
          { evt: "worker.followup.window_closed", ctx: { code: v.code } },
          "visit reminder skipped: the 24-hour window has closed and the Cloud API would need a template",
        );
      }
      continue;
    }
    let unit: string | null = null;
    const sku = v.proposal?.items[0]?.unit.sku;
    if (sku) unit = skuLabel(sku);
    else {
      const [serial] = await lastShownUnits(db, to, null);
      if (serial) {
        const u = await db.unit.findFirst({
          where: { ...GS, serial },
          select: { sku: { select: { name: true, variantLabel: true } } },
        });
        if (u) unit = skuLabel(u.sku);
      }
    }
    const time = jakartaClock(v.scheduledFor!);
    const day =
      jakartaDay(v.scheduledFor!) === jakartaDay(now) ? "hari ini" : "besok";
    const made = await queueOnce(db, {
      to,
      body:
        kind === "visit_reminder_hour"
          ? followUps.visitReminderHour(unit, time)
          : followUps.visitReminder(unit, { day, time }),
      followUp: kind,
      reservationId: v.id,
      now,
    });
    if (made) {
      queued += 1;
      logger.info(
        { evt: `worker.followup.${kind}`, ctx: { code: v.code } },
        kind === "visit_reminder_hour"
          ? "reminded a customer an hour before their visit"
          : "reminded a customer the day before their visit",
      );
    }
  }
  return queued;
}

/**
 * A DP hold a day before it runs out (owner, 2026-10-27), once, in the visit
 * reminder's tone: *"Halo kak 😊 unit {unit} masih kami tahan sampai
 * {tanggal} ya. Kalau mau dilunasi atau datang ambil, kabari kami aja kak 🙏"*.
 *
 * Only while the hold is still holding (a unit DIRESERVASI) and still open;
 * never for a DP recorded inside the last day (a one-day hold needs no
 * reminder at the moment it was paid). Same transport and window rules as the
 * visit reminder, the same `payload.followUp` marker, and `queueOnce` holds it
 * back while a line of theirs is waiting.
 */
async function remindDpHolds(
  deps: FollowUpDeps,
  now: Date,
  max: number,
  ab: Groups,
): Promise<number> {
  const { db, logger } = deps;
  const holds = await db.reservation.findMany({
    where: {
      // The reminder is the chatbot's, and the chatbot Gading Serpong's: a
      // Pagedangan hold is that shop's to phone (2026-12-04).
      ...GS,
      status: "TERJADWAL",
      phone: { not: null },
      heldUntil: {
        gt: now,
        lte: new Date(now.getTime() + DP_REMIND_BEFORE_MS),
      },
      items: { some: { removedAt: null, unit: { status: "DIRESERVASI" } } },
    },
    select: {
      id: true,
      code: true,
      phone: true,
      heldUntil: true,
      payments: {
        where: { direction: "MASUK", voidedAt: null, orderId: null },
        select: { recordedAt: true, paidAt: true },
        take: 1,
      },
      items: {
        where: { removedAt: null, unit: { status: "DIRESERVASI" } },
        orderBy: { sortOrder: "asc" },
        select: {
          unit: {
            select: { sku: { select: { name: true, variantLabel: true } } },
          },
        },
      },
    },
    orderBy: { heldUntil: "asc" },
    take: 50,
  });

  let queued = 0;
  for (const h of holds) {
    if (queued >= max) break;
    const dp = h.payments[0];
    if (dp === undefined) continue;
    const remindAt = new Date(h.heldUntil!.getTime() - DP_REMIND_BEFORE_MS);
    const paidAt = dp.recordedAt ?? dp.paidAt;
    if (paidAt !== null && paidAt >= remindAt) continue;
    const to = waIdOf(h.phone!);
    if (ab.staff.has(to)) continue;
    const memory = await db.waThreadMemory.findUnique({
      where: { from: to },
      select: { autoReply: true, autoReplyById: true },
    });
    if (botSwitchedOff(memory, ab.botGroup.has(to))) continue;
    const last = await lastInbound(db, to);
    // Never a stranger: a hold whose customer has never written to us is
    // staff's to phone, not the bot's to message.
    if (last === null) continue;
    const inWindow =
      now.getTime() - last.ts.getTime() < WINDOW_MS - WINDOW_MARGIN_MS;
    // A linked WhatsApp device has no window; Instagram always does.
    if (!inWindow && (deps.transport !== "baileys" || isIgThread(to))) {
      if (!skippedOutsideWindow.has(h.id)) {
        skippedOutsideWindow.add(h.id);
        if (skippedOutsideWindow.size > 5_000) skippedOutsideWindow.clear();
        logger.info(
          { evt: "worker.followup.window_closed", ctx: { code: h.code } },
          "DP reminder skipped: the 24-hour window has closed and the Cloud API would need a template",
        );
      }
      continue;
    }
    const units = h.items.flatMap((i) =>
      i.unit === null ? [] : [skuLabel(i.unit.sku)],
    );
    const made = await queueOnce(db, {
      to,
      body: followUps.dpReminder(
        units.join(", ") || null,
        jakartaDayLabel(h.heldUntil!),
      ),
      followUp: "dp_reminder",
      reservationId: h.id,
      now,
    });
    if (made) {
      queued += 1;
      logger.info(
        { evt: "worker.followup.dp_reminder", ctx: { code: h.code } },
        "reminded a customer their DP hold runs out tomorrow",
      );
    }
  }
  return queued;
}

/** What the nudge can honestly say about the unit they asked about. */
async function nudgeText(
  db: PrismaClient,
  serial: string,
): Promise<string | null> {
  const asked = await db.unit.findFirst({
    where: { ...GS, serial },
    select: {
      status: true,
      archivedAt: true,
      skuId: true,
      price: true,
      sku: {
        select: {
          name: true,
          variantLabel: true,
          price: true,
          model: { select: { categoryId: true } },
        },
      },
    },
  });
  if (!asked) return null;
  const label = skuLabel(asked.sku);
  const ready =
    (asked.status === "TERSEDIA" && asked.archivedAt === null) ||
    (await db.unit.count({
      where: {
        ...GS,
        skuId: asked.skuId,
        status: "TERSEDIA",
        archivedAt: null,
      },
    })) > 0;
  if (ready) return followUps.leadNudge(label);
  // Gone: the closest priced unit of the same kind that is on the shelf.
  // The unit's own sell price only — never the variant's (owner, 2026-11-05).
  const reference = asked.price ?? 0n;
  const shelf = await db.unit.findMany({
    where: {
      ...GS,
      status: "TERSEDIA",
      archivedAt: null,
      sku: {
        archived: false,
        model: { archived: false, categoryId: asked.sku.model.categoryId },
      },
    },
    select: {
      price: true,
      sku: { select: { name: true, variantLabel: true, price: true } },
    },
    take: 200,
  });
  const priced = shelf
    .map((u) => ({ u, p: u.price ?? 0n }))
    .filter((x) => x.p > 0n);
  if (priced.length === 0) return null;
  const gap = (p: bigint) => (p > reference ? p - reference : reference - p);
  priced.sort((a, b) =>
    gap(a.p) < gap(b.p) ? -1 : gap(a.p) > gap(b.p) ? 1 : 0,
  );
  return followUps.leadNudgeAlternative(label, skuLabel(priced[0]!.u.sku));
}

async function nudgeLeads(
  deps: FollowUpDeps,
  now: Date,
  max: number,
  ab: Groups,
): Promise<number> {
  const { db, logger } = deps;
  const quietMs = deps.quietMs ?? LEAD_QUIET_MS;
  const leads = await db.waThreadMemory.findMany({
    where: {
      leadAt: { not: null },
      // On, or the A/B BOT group's default switch-off (`botSwitchedOff`).
      OR: [
        { autoReply: true },
        { autoReplyById: null, from: { in: [...ab.botGroup] } },
      ],
    },
    select: {
      from: true,
      leadAt: true,
      leadStaffAt: true,
      leadClearedAt: true,
      clearedAt: true,
    },
    orderBy: { leadAt: "desc" },
    take: 200,
  });

  // Chatbot → Settings → Instagram off (owner, 2026-12-01): no nudge in the
  // bot's name to an Instagram customer either.
  const instagramOn = await loadInstagramBot(db);
  let queued = 0;
  for (const m of leads) {
    if (!instagramOn && isInstagramThread(m.from)) continue;
    if (ab.staff.has(m.from)) continue;
    if (queued >= max) break;
    // Only a lead marked since the thread last started over (Clear chat or
    // a tester's /new, 2026-10-27) is nudged.
    if (!isLead(m, m.clearedAt)) continue;
    const from = m.from;
    if (!isLead(m, await resetPointFor(db, from))) continue;
    const last = await lastInbound(db, from);
    // Their last message was answered by the bot, and nothing since.
    if (
      !last ||
      last.status !== "DIJAWAB_AGEN" ||
      !last.answeredByAgent ||
      !last.answeredAt
    )
      continue;
    // Quiet long enough — and still inside the window, with room to send.
    if (now.getTime() - last.answeredAt.getTime() < quietMs) continue;
    if (now.getTime() - last.ts.getTime() >= WINDOW_MS - WINDOW_MARGIN_MS)
      continue;
    // A cleared conversation is over until they write again.
    if (m.clearedAt && m.clearedAt >= last.ts) continue;
    const [task, visit] = await Promise.all([
      db.chatAction.findFirst({
        where: { from, status: "OPEN" },
        select: { id: true },
      }),
      db.reservation.findFirst({
        where: {
          ...GS,
          phone: { in: phoneForms(from) },
          status: "TERJADWAL",
        },
        select: { id: true },
      }),
    ]);
    if (task || visit) continue;
    // A customer who said no is not nudged.
    const recent = await db.waMessage.findMany({
      where: { from, direction: "IN" },
      orderBy: [{ ts: "desc" }, { id: "desc" }],
      take: 3,
      select: { text: true },
    });
    if (recent.some((r) => r.text && saysNo(r.text))) continue;
    const [serial] = await lastShownUnits(
      db,
      from,
      await resetPointFor(db, from),
    );
    if (!serial) continue;
    const body = await nudgeText(db, serial);
    if (!body) continue;
    const made = await queueOnce(db, {
      to: from,
      body,
      followUp: "lead_nudge",
      sinceMs: NUDGE_EVERY_MS,
      now,
    });
    if (made) {
      queued += 1;
      logger.info(
        { evt: "worker.followup.lead_nudge", ctx: { from } },
        "nudged a quiet lead once",
      );
    }
  }
  return queued;
}

export async function followUpPass(
  deps: FollowUpDeps,
): Promise<FollowUpPassResult> {
  const now = (deps.now ?? (() => new Date()))();
  const max = deps.maxPerTick ?? 10;
  // The A/B test's groups, read once per pass. A STAFF or OVERFLOW chat gets
  // nothing from the bot; in the BOT group only a person's switch-off keeps a
  // follow-up from a customer.
  const groups = await abGroups(deps.db, now);
  const ab: Groups = {
    staff: new Set(groups.staff),
    botGroup: new Set(groups.botGroup),
  };
  let reminded = 0;
  let nudged = 0;
  try {
    reminded = await remindVisits(deps, now, max, ab);
  } catch (err) {
    deps.logger.error(
      {
        evt: "worker.followup.reminder_failed",
        ...(err instanceof Error
          ? { err: { name: err.name, message: err.message } }
          : {}),
      },
      "the visit reminders failed — the next tick tries again",
    );
  }
  let dpReminded = 0;
  try {
    dpReminded = await remindDpHolds(deps, now, max, ab);
  } catch (err) {
    deps.logger.error(
      {
        evt: "worker.followup.dp_reminder_failed",
        ...(err instanceof Error
          ? { err: { name: err.name, message: err.message } }
          : {}),
      },
      "the DP reminders failed — the next tick tries again",
    );
  }
  try {
    nudged = await nudgeLeads(deps, now, max, ab);
  } catch (err) {
    deps.logger.error(
      {
        evt: "worker.followup.nudge_failed",
        ...(err instanceof Error
          ? { err: { name: err.name, message: err.message } }
          : {}),
      },
      "the lead nudges failed — the next tick tries again",
    );
  }
  return { reminded, nudged, dpReminded };
}
