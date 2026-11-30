/**
 * Replies staff typed on the SHOP'S PHONE (coexistence, 2026-11-30).
 *
 * With the number on the Cloud API through Chakra and still on the WhatsApp
 * Business app (docs/whatsapp-chakra.md), a message a colleague sends from
 * the phone never passes through the POS. Meta reports it afterwards as an
 * `smb_message_echoes` change, which Chakra's pass-through forwards. Owner
 * answer the same day: such a reply shows in /chat and holds the bot off the
 * chat, exactly like a reply typed in the POS — otherwise the bot talks over a
 * colleague mid-conversation on the phone.
 *
 * Each echo becomes, in ONE transaction:
 *  - an `Outbox` row already SENT (`payload.source = "phone"`), carrying the
 *    echo's id as `providerMessageId`. /chat draws it as a sent bubble
 *    ("Sent from the phone"), and the worker's hold (`staffActiveThreads`)
 *    reads it. Nothing ever sends it: the send pass claims PENDING rows only.
 *  - the customer's messages still waiting in that chat (BARU, PERLU_STAF)
 *    up to the echo's time marked DIJAWAB_STAF — a colleague answered them —
 *    so neither the bot, the watchdog nor the "waiting for a person" notice
 *    picks them up later.
 *  - the chat's OPEN tasks closed, as a staff reply in the POS closes them.
 *
 * Dedup is by `providerMessageId` under an advisory lock on the echo id:
 * Meta and Chakra redeliver, and the bot's own sends carry ids too, so an
 * echo of something the POS already holds is skipped rather than drawn twice.
 */

import type { PrismaClient } from "@nusantara/db";
import type { WebhookPayload } from "./persist.js";

interface EchoValue {
  message_echoes?: Array<{
    from?: string;
    to?: string;
    id?: string;
    timestamp?: string;
    type?: string;
    text?: { body?: string };
    image?: { caption?: string };
    video?: { caption?: string };
    document?: { caption?: string; filename?: string };
  }>;
}

/** One message staff sent from the phone app. */
export interface PhoneEcho {
  readonly id: string;
  /** The customer's wa_id — the thread key. */
  readonly to: string;
  readonly ts: Date;
  readonly type: string;
  /** The text, or a media message's caption; null for neither. */
  readonly body: string | null;
}

function tsFromSeconds(raw: string | undefined): Date {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000) : new Date();
}

/** Pure: the echoes an envelope carries. */
export function extractEchoes(payload: WebhookPayload): PhoneEcho[] {
  if (payload.object !== "whatsapp_business_account") return [];
  const out: PhoneEcho[] = [];
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field !== "smb_message_echoes") continue;
      const value = (change.value ?? {}) as EchoValue;
      for (const e of value.message_echoes ?? []) {
        if (!e.id || !e.to) continue;
        const body =
          e.text?.body ??
          e.image?.caption ??
          e.video?.caption ??
          e.document?.caption ??
          e.document?.filename ??
          null;
        out.push({
          id: e.id,
          to: e.to,
          ts: tsFromSeconds(e.timestamp),
          type: e.type ?? "unknown",
          body: body && body.trim() ? body : null,
        });
      }
    }
  }
  return out;
}

/** Record one echo. False when the POS already had it. */
export async function recordPhoneEcho(
  db: PrismaClient,
  echo: PhoneEcho,
): Promise<boolean> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`echo:${echo.id}`}))`;
    const seen = await tx.outbox.findFirst({
      where: { providerMessageId: echo.id },
      select: { id: true },
    });
    if (seen) return false;

    await tx.outbox.create({
      data: {
        kind: "WA_REPLY",
        payload: {
          to: echo.to,
          body: echo.body ?? "",
          source: "phone",
          echoType: echo.type,
        },
        status: "SENT",
        attempts: 0,
        nextAttemptAt: echo.ts,
        createdAt: echo.ts,
        sentAt: echo.ts,
        providerMessageId: echo.id,
        requestId: null,
      },
    });
    await tx.waMessage.updateMany({
      where: {
        from: echo.to,
        direction: "IN",
        status: { in: ["BARU", "PERLU_STAF"] },
        ts: { lte: echo.ts },
      },
      data: {
        status: "DIJAWAB_STAF",
        answeredAt: echo.ts,
        answeredByAgent: false,
      },
    });
    await tx.chatAction.updateMany({
      where: { from: echo.to, status: "OPEN" },
      data: { status: "DONE", resolvedAt: echo.ts, updatedAt: echo.ts },
    });
    return true;
  });
}
