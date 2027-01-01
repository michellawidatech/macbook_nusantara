/**
 * Instagram DMs by polling (2026-12-01, go-live day).
 *
 * Meta pushes Instagram DMs to the webhook only once the app has ADVANCED
 * Access to instagram_manage_messages, which only App Review grants (days).
 * Reading the shop's OWN conversations already works with Standard Access —
 * verified on prod: `GET /{ig-id}/conversations` listed that morning's real
 * customers. So until the review is through, the worker asks every
 * `IG_POLL_EVERY_MS` and stores what is new exactly as the webhook would
 * (`apps/whatsapp-webhook/src/instagram.ts`): one `WaMessage` per customer
 * DM, `waMessageId = "ig:" + mid`, `from = "ig:" + IGSID`, BARU. The unique
 * `waMessageId` is the dedup, so the webhook and this pass may both see a DM
 * once Meta starts pushing, and it is stored once.
 *
 * Only what is NEW is taken: a DM older than the cursor is history, and the
 * bot must never answer the backlog. The cursor starts at the newest
 * Instagram DM already stored, or `IG_POLL_BACKFILL_MS` before the first
 * poll when there is none, and only ever moves forward.
 *
 * The shop's own replies (a sender equal to the account id is us) are never
 * stored as customer DMs. One the POS did NOT send — typed in the Instagram
 * app on a phone — is recorded as the WhatsApp webhook records a phone echo
 * (2026-12-04, owner: the "waiting for a person" notice must clear when a
 * colleague answered from the phone): an already-SENT outbox row with
 * `payload.source = "phone"`, the chat's waiting messages up to it marked
 * DIJAWAB_STAF, its open tasks closed.
 */

import type { PrismaClient } from "@nusantara/db";
import type { Logger } from "@nusantara/logging";
import { igThreadKey } from "@nusantara/domain";
import { canSendInstagram, listConversations } from "@nusantara/instagram";
import type { InstagramConfig } from "./config.js";
import { currentCredentials, type IgTokenState } from "./igSync.js";

export const IG_POLL_EVERY_MS = 15_000;
/** How far back the very first poll may reach when nothing is stored yet. */
export const IG_POLL_BACKFILL_MS = 5 * 60_000;

/** One per process: when the last poll ran and how far it has read. */
export interface IgPollState {
  lastPollAt: number;
  cursor: Date | null;
}

export function igPollState(): IgPollState {
  return { lastPollAt: 0, cursor: null };
}

export interface IgPollDeps {
  readonly db: PrismaClient;
  readonly logger: Logger;
  readonly instagram: InstagramConfig;
  readonly token: IgTokenState;
  readonly state: IgPollState;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
  readonly everyMs?: number;
}

export interface IgPollResult {
  readonly stored: number;
  readonly skipped: boolean;
}

const isUniqueViolation = (e: unknown): boolean =>
  typeof e === "object" &&
  e !== null &&
  (e as { code?: string }).code === "P2002";

export async function igPollPass(deps: IgPollDeps): Promise<IgPollResult> {
  const now = (deps.now ?? (() => new Date()))();
  const creds = currentCredentials(deps.instagram, deps.token);
  if (!canSendInstagram(creds)) return { stored: 0, skipped: true };
  const every = deps.everyMs ?? IG_POLL_EVERY_MS;
  if (now.getTime() - deps.state.lastPollAt < every)
    return { stored: 0, skipped: true };
  deps.state.lastPollAt = now.getTime();

  if (!deps.state.cursor) {
    const newest = await deps.db.waMessage.findFirst({
      where: { from: { startsWith: "ig:" }, direction: "IN" },
      orderBy: { ts: "desc" },
      select: { ts: true },
    });
    const floor = new Date(now.getTime() - IG_POLL_BACKFILL_MS);
    deps.state.cursor = newest && newest.ts > floor ? newest.ts : floor;
  }
  const cursor = deps.state.cursor;

  const conversations = await listConversations({
    credentials: creds,
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  });

  let stored = 0;
  let newest = cursor;
  for (const conv of conversations) {
    if (conv.updatedAt <= cursor) continue;
    for (const m of conv.messages) {
      if (m.createdAt <= cursor) continue;
      if (m.createdAt > newest) newest = m.createdAt;
      if (m.fromId === creds.igUserId) {
        // The shop's own reply: the customer is the conversation's other side.
        const customer = conv.messages.find(
          (x) => x.fromId !== creds.igUserId && /^\d{5,32}$/.test(x.fromId),
        );
        if (customer)
          await recordPhoneReply(
            deps.db,
            igThreadKey(customer.fromId),
            m.id,
            m.text,
            m.createdAt,
          );
        continue;
      }
      if (!/^\d{5,32}$/.test(m.fromId)) continue;
      try {
        await deps.db.waMessage.create({
          data: {
            waMessageId: `ig:${m.id}`,
            from: igThreadKey(m.fromId),
            name: null,
            text: m.text,
            msgType: m.text !== null ? "text" : (m.attachment ?? "unknown"),
            ts: m.createdAt,
            direction: "IN",
            status: "BARU",
            entities: {},
            answeredByAgent: false,
          },
        });
        stored += 1;
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
      }
      if (m.fromUsername) {
        await deps.db.igContact.upsert({
          where: { igsid: m.fromId },
          create: {
            igsid: m.fromId,
            username: m.fromUsername,
            createdAt: now,
            updatedAt: now,
          },
          update: { username: m.fromUsername, updatedAt: now },
        });
      }
    }
  }
  deps.state.cursor = newest;
  if (stored > 0)
    deps.logger.info(
      { evt: "worker.ig.polled", ctx: { stored } },
      `stored ${stored} new Instagram DM(s) by polling`,
    );
  return { stored, skipped: false };
}

/** How near in time a POS-sent reply may be to a shop message it explains. */
const OWN_SEND_WINDOW_MS = 10 * 60_000;

/**
 * A message from the shop's account that the POS did not send is a phone
 * reply. The POS's own: its outbox row has this message's id, or — a reply
 * split into parts keeps only the first part's id — a row sent to the same
 * thread close in time whose body contains this text.
 */
async function recordPhoneReply(
  db: PrismaClient,
  thread: string,
  mid: string,
  text: string | null,
  at: Date,
): Promise<void> {
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`echo:${mid}`}))`;
    if (
      await tx.outbox.findFirst({
        where: { providerMessageId: mid },
        select: { id: true },
      })
    )
      return;
    const near = await tx.outbox.findMany({
      where: {
        status: "SENT",
        payload: { path: ["to"], equals: thread },
        sentAt: {
          gte: new Date(at.getTime() - OWN_SEND_WINDOW_MS),
          lte: new Date(at.getTime() + OWN_SEND_WINDOW_MS),
        },
      },
      select: { payload: true },
    });
    const said = text?.trim() ?? "";
    const ours = near.some((o) => {
      const body = (o.payload as { body?: unknown }).body;
      return said !== "" && typeof body === "string" && body.includes(said);
    });
    if (ours) return;
    await tx.outbox.create({
      data: {
        kind: "IG_DM",
        payload: {
          to: thread,
          body: text ?? "",
          source: "phone",
          echoType: "text",
        },
        status: "SENT",
        attempts: 0,
        nextAttemptAt: at,
        createdAt: at,
        sentAt: at,
        providerMessageId: mid,
        requestId: null,
      },
    });
    await tx.waMessage.updateMany({
      where: {
        from: thread,
        direction: "IN",
        status: { in: ["BARU", "PERLU_STAF"] },
        ts: { lte: at },
      },
      data: { status: "DIJAWAB_STAF", answeredAt: at, answeredByAgent: false },
    });
    await tx.chatAction.updateMany({
      where: { from: thread, status: "OPEN" },
      data: { status: "DONE", resolvedAt: at, updatedAt: at },
    });
  });
}
