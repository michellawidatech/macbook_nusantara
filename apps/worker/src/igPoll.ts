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
 * The shop's own replies (sent from the phone or by the POS) are skipped:
 * a sender equal to the account id is us.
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
      if (m.fromId === creds.igUserId) continue; // the shop's own reply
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
