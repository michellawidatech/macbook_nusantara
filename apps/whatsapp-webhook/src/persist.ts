/**
 * Inbound persistence — 06 §9.4.
 *
 * Two things are written per delivery: the raw envelope verbatim
 * (`WaRawEvent` / `IgRawEvent`, so an event can be replayed after a bug is
 * fixed) and one normalised `WaMessage` per inbound WhatsApp message.
 *
 * **Dedup is the database's job.** Meta retries anything slow or non-2xx for up
 * to ~36 hours, so the same message arrives more than once. `waMessageId` is
 * `UNIQUE`, and this inserts first and treats a unique violation as "already
 * handled". A `findFirst`-then-`create` check loses the race between two
 * concurrent retries — which is not theoretical, because retries of the same
 * event can land at the same moment.
 *
 * Instagram deliveries are `instagram.ts`'s (2026-11-16).
 */

import type { PrismaClient } from "@nusantara/db";

/** The WhatsApp `value` shape, as much of it as we read. */
interface WhatsAppValue {
  messaging_product?: string;
  metadata?: { display_phone_number?: string; phone_number_id?: string };
  contacts?: Array<{ profile?: { name?: string }; wa_id?: string }>;
  messages?: Array<{
    from?: string;
    id?: string;
    timestamp?: string;
    type?: string;
    text?: { body?: string; referral?: AdReferral };
    /** Meta's place for it; Chakra's pass-through nests it under `text`. */
    referral?: AdReferral;
  }>;
  /** Delivery/read receipts. Carried by the same field, and not a message. */
  statuses?: Array<{ id: string; status: string; recipient_id: string }>;
}

/** A click-to-WhatsApp ad's referral, as much of it as we keep. */
interface AdReferral {
  source_type?: string;
  source_url?: string;
  headline?: string;
  body?: string;
}

/**
 * The ad a message came from (2026-12-02): an ad's first message is Meta's
 * pre-filled "Hello! Can I get more info on this?", and without the ad the bot
 * cannot know what "this" is. Kept on the row's `entities.ad`, short.
 */
export interface InboundAd {
  readonly headline: string | null;
  readonly body: string | null;
  readonly sourceUrl: string | null;
}

function adOf(ref: AdReferral | undefined): InboundAd | null {
  if (!ref || typeof ref !== "object") return null;
  const clip = (v: unknown, n: number) =>
    typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, n) : null;
  const ad = {
    headline: clip(ref.headline, 200),
    body: clip(ref.body, 600),
    sourceUrl: clip(ref.source_url, 300),
  };
  return ad.headline || ad.body || ad.sourceUrl ? ad : null;
}

/**
 * A Meta webhook envelope.
 *
 * `value` is `unknown` because one app receives both WhatsApp
 * (`whatsapp_business_account`) and Instagram (`instagram`) events with
 * different shapes; each extractor narrows it.
 */
export interface WebhookPayload {
  object?: string;
  entry?: Array<{
    id?: string;
    changes?: Array<{ field?: string; value?: unknown }>;
  }>;
}

/**
 * A row this module created.
 *
 * A narrow shape rather than Prisma's full `WaMessage`: `@nusantara/db`
 * deliberately exports only `Prisma` and `PrismaClient`, and the caller needs
 * four columns to decide what to do next. Selecting them explicitly says so.
 */
export interface CreatedMessage {
  readonly id: string;
  readonly waMessageId: string;
  readonly from: string;
  readonly text: string | null;
}

/** A normalised inbound message, ready to become a `WaMessage`. */
export interface InboundMessage {
  readonly waMessageId: string;
  readonly from: string;
  readonly name: string | null;
  readonly text: string | null;
  readonly msgType: string;
  readonly ts: Date;
  /** The ad the message came from, when it came from one. */
  readonly ad?: InboundAd;
}

/** WhatsApp timestamps are unix seconds in a string. Fall back to now. */
function tsFromSeconds(raw: string | undefined): Date {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000) : new Date();
}

/**
 * Flatten an envelope into the messages it carries. Pure — no I/O, so the
 * parsing is testable without a database.
 *
 * A delivery-status callback carries `statuses` and no `messages`, and yields
 * nothing. That is most of the traffic once a number is live, and treating it
 * as a message would answer the customer's own read receipt.
 */
export function extractMessages(payload: WebhookPayload): InboundMessage[] {
  if (payload.object !== "whatsapp_business_account") return [];
  const out: InboundMessage[] = [];
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      // Only a LIVE delivery is a customer waiting (2026-11-30). Coexistence
      // through Chakra can sync up to 180 days of the phone's chats
      // (`history`) and its contacts (`smb_app_state_sync`), and phone
      // replies come as `smb_message_echoes` (echoes.ts). Any of those read
      // as new messages would set the bot answering months-old chats.
      if (change.field !== undefined && change.field !== "messages") continue;
      const value = (change.value ?? {}) as WhatsAppValue;
      const name = value.contacts?.[0]?.profile?.name ?? null;
      for (const msg of value.messages ?? []) {
        if (!msg.id || !msg.from) continue;
        const ad = adOf(msg.referral ?? msg.text?.referral);
        out.push({
          waMessageId: msg.id,
          from: msg.from,
          name,
          text: msg.text?.body ?? null,
          msgType: msg.type ?? "unknown",
          ts: tsFromSeconds(msg.timestamp),
          ...(ad ? { ad } : {}),
        });
      }
    }
  }
  return out;
}

/** Prisma's unique-constraint violation. */
const isUniqueViolation = (e: unknown): boolean =>
  typeof e === "object" &&
  e !== null &&
  (e as { code?: string }).code === "P2002";

/**
 * Persist a verified WhatsApp delivery.
 *
 * Returns only the rows this call created, so a redelivery hands the caller an
 * empty array and re-runs nothing downstream.
 */
export async function persistInbound(
  db: PrismaClient,
  payload: WebhookPayload,
): Promise<CreatedMessage[]> {
  const receivedAt = new Date();
  await db.waRawEvent.create({
    // `signatureOk: true` unconditionally, because the route rejects anything
    // unsigned before it reaches here (06 §9.1). The column exists so a future
    // quarantine path can record a rejected event without pretending it passed.
    data: { payload: payload as object, signatureOk: true, receivedAt },
  });

  const created: CreatedMessage[] = [];
  for (const m of extractMessages(payload)) {
    try {
      created.push(
        await db.waMessage.create({
          data: {
            waMessageId: m.waMessageId,
            from: m.from,
            name: m.name,
            text: m.text,
            msgType: m.msgType,
            ts: m.ts,
            direction: "IN",
            // BARU doubles as the work queue: the agent pipeline moves a row to
            // DIJAWAB_AGEN or PERLU_STAF once it exists.
            status: "BARU",
            // Required and not defaulted in the schema. `{}` rather than null:
            // the extraction has not run, and an empty object says "nothing
            // extracted" where null would say "column not applicable".
            entities: m.ad ? { ad: { ...m.ad } } : {},
            answeredByAgent: false,
          },
          select: { id: true, waMessageId: true, from: true, text: true },
        }),
      );
    } catch (e) {
      // A concurrent retry won the insert. That is the dedup working, not an
      // error — the other delivery owns the row and will process it.
      if (isUniqueViolation(e)) continue;
      throw e;
    }
  }
  return created;
}
