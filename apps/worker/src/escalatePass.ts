/**
 * A chat nobody has answered goes to the owner (owner, 2026-12-20: *"if the
 * staff have not answer in 10 minutes, then it will escalate to Ko Ersen"*).
 *
 * Every tick this pass asks which customer messages have been waiting on a
 * PERSON for `ESCALATE_AFTER_MS` — handed over (`PERLU_STAF`), or waiting in a
 * chat whose bot is switched off — and queues ONE WhatsApp line to the
 * escalation number per waiting stretch: a second alert for the same chat
 * needs a staff reply in between (which ends the wait) and a new hand-over.
 * Queued through the Outbox like the staff alerts; the send pass delivers it.
 *
 * Looks back `ESCALATE_LOOKBACK_MS` and no further, so the first tick after a
 * deploy does not report last week's chats.
 *
 * ⚠️ On the official API (Chakra) WhatsApp delivers a free-form line only to
 * a number that wrote to the shop in the last 24 hours. The owner's number
 * must have, or the alert is not delivered — the same as every staff alert.
 */

import {
  ESCALATE_AFTER_MS,
  ESCALATE_LOOKBACK_MS,
  POS_PUBLIC_URL,
  botGroupThreads,
  escalationNumber,
  escalationText,
} from "@nusantara/agent";
import { enqueueOutbox, Prisma, type PrismaClient } from "@nusantara/db";
import type { Logger } from "@nusantara/logging";

export interface EscalateDeps {
  readonly db: PrismaClient;
  readonly logger: Logger;
  readonly now?: () => Date;
  /** Who gets the alert. Defaults to `CHATBOT_ESCALATION_NUMBER`, else Ko Ersen. */
  readonly to?: string;
  readonly afterMs?: number;
  readonly maxPerTick?: number;
}

export async function escalatePass(
  deps: EscalateDeps,
): Promise<{ escalated: number }> {
  const { db, logger } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const to = deps.to ?? escalationNumber();
  const afterMs = deps.afterMs ?? ESCALATE_AFTER_MS;
  const cutoff = new Date(now.getTime() - afterMs);
  const floor = new Date(now.getTime() - ESCALATE_LOOKBACK_MS);

  // The A/B test's BOT group: a default switch-off there is not one, so its
  // unanswered lines are the bot's, not waiting on a person. A hand-over
  // (PERLU_STAF) escalates as everywhere else.
  const botGroup = await botGroupThreads(db, now);

  // The oldest waiting line per chat, and the newest one's words.
  const waiting = await db.$queryRaw<
    Array<{ from: string; oldestAt: Date; text: string | null }>
  >(Prisma.sql`
    SELECT m."from",
           MIN(m."ts") AS "oldestAt",
           (array_agg(m."text" ORDER BY m."ts" DESC, m."id" DESC)
              FILTER (WHERE m."text" IS NOT NULL))[1] AS "text"
      FROM "WaMessage" m
     WHERE m."direction" = 'IN'
       AND m."from" <> ${to}
       AND (m."status" = 'PERLU_STAF'
            OR (m."status" = 'BARU' AND EXISTS (
                  SELECT 1 FROM "WaThreadMemory" t
                   WHERE t."from" = m."from" AND t."autoReply" = false
                     AND NOT (t."from" = ANY(${botGroup}::text[])
                              AND t."autoReplyById" IS NULL))))
       AND m."ts" > (${floor}::timestamptz AT TIME ZONE 'UTC')
     GROUP BY m."from"
    HAVING MIN(m."ts") <= (${cutoff}::timestamptz AT TIME ZONE 'UTC')
     ORDER BY MIN(m."ts") ASC
     LIMIT ${deps.maxPerTick ?? 20}
  `);

  let escalated = 0;
  for (const w of waiting) {
    // Once per waiting stretch: already escalated since it began.
    const already = await db.outbox.count({
      where: {
        kind: "WA_REPLY",
        createdAt: { gte: w.oldestAt },
        payload: { path: ["escalateFor"], equals: w.from },
      },
    });
    if (already > 0) continue;
    const named = await db.waMessage.findFirst({
      where: { from: w.from, direction: "IN", name: { not: null } },
      orderBy: { ts: "desc" },
      select: { name: true },
    });
    const base = process.env["POS_PUBLIC_URL"] ?? POS_PUBLIC_URL;
    const body = escalationText({
      phone: w.from,
      name: named?.name?.trim() || null,
      customerText: w.text ?? "",
      minutes: Math.floor((now.getTime() - w.oldestAt.getTime()) / 60_000),
      url: `${base}/chat?phone=${encodeURIComponent(w.from)}`,
    });
    await enqueueOutbox(db, {
      kind: "WA_REPLY",
      payload: { to, body, staffAlert: true, escalateFor: w.from },
    });
    escalated += 1;
    logger.info(
      { evt: "worker.escalate.owner", ctx: { from: w.from } },
      "a chat waited on staff past the limit — the owner was alerted",
    );
  }
  return { escalated };
}
