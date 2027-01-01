/**
 * A photo a CUSTOMER sent, shown on /chat (owner ask 2026-11-30: *"why
 * cannot read image from here"*).
 *
 *   GET /api/inbox/:phone/media/:messageId   the picture's bytes, or 404
 *
 * Fetched LIVE through Chakra each time and never stored: CLAUDE.md's rule
 * that no table holds customer media stands (owner chose this over keeping
 * them). The webhook already keeps every delivery verbatim in `WaRawEvent`,
 * and Meta's delivery names the picture by a media id; Chakra's
 * `GET /v1/whatsapp/{version}/media/{id}` answers that id with a signed
 * download URL. WhatsApp keeps media about 30 days — after that this is a
 * 404 and /chat says the photo is only on the shop's phone.
 *
 * Without `CHAKRA_API_KEY` in api.env (Baileys, or the Cloud API straight)
 * every request is a 404: there is nothing to fetch with.
 */

import type { Router } from "express";
import { z } from "zod";
import { Prisma, type PrismaClient } from "@nusantara/db";
import type { Logger } from "@nusantara/logging";
import { CHAKRA_ORIGIN } from "@nusantara/whatsapp";
import { ApiError, notFound } from "../errors.js";
import { threadParam } from "./threadWindow.js";

export interface ChakraMediaConfig {
  readonly apiKey: string;
  /** Chakra's examples use v22–v24; the path is Chakra's, not Meta's. */
  readonly graphVersion: string;
  /** Tests only. */
  readonly origin?: string;
}

export interface InboxMediaDeps {
  readonly chakra: ChakraMediaConfig | null;
  readonly logger: Logger;
  readonly fetchImpl?: typeof fetch;
}

/** The kinds of message that carry a picture we can draw. */
export const PICTURE_TYPES = ["image", "sticker"] as const;

/** A picture is refused above this, rather than buffered whole. */
const MAX_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 10_000;

const idParam = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{1,64}$/);

interface RawMessage {
  id?: string;
  type?: string;
  image?: { id?: string; mime_type?: string };
  sticker?: { id?: string; mime_type?: string };
}

/** Pure: the media id Meta gave this message, from a raw delivery. */
export function mediaIdIn(
  payload: unknown,
  waMessageId: string,
): string | null {
  const p = payload as {
    entry?: Array<{ changes?: Array<{ value?: { messages?: RawMessage[] } }> }>;
  };
  for (const entry of p?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      for (const m of change.value?.messages ?? []) {
        if (m.id !== waMessageId) continue;
        const id = m.image?.id ?? m.sticker?.id;
        if (typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id))
          return id;
      }
    }
  }
  return null;
}

export function registerInboxMedia(
  router: Router,
  db: PrismaClient,
  deps: InboxMediaDeps,
): void {
  const doFetch = deps.fetchImpl ?? fetch;

  router.get("/:phone/media/:messageId", async (req, res, next) => {
    try {
      const phone = threadParam.safeParse(req.params["phone"]);
      if (!phone.success)
        throw new ApiError(400, "VALIDASI", "Nomor WhatsApp tidak valid.");
      const id = idParam.safeParse(req.params["messageId"]);
      if (!id.success) throw notFound("Foto");
      const msg = await db.waMessage.findFirst({
        where: { id: id.data, from: phone.data, direction: "IN" },
        select: { waMessageId: true, msgType: true, ts: true },
      });
      if (
        !msg ||
        !(PICTURE_TYPES as readonly string[]).includes(msg.msgType) ||
        !deps.chakra
      )
        throw notFound("Foto");

      // The delivery that carried it: received around the message's own time.
      const from = new Date(msg.ts.getTime() - 24 * 3_600_000);
      const to = new Date(msg.ts.getTime() + 48 * 3_600_000);
      const raws = await db.$queryRaw<Array<{ payload: unknown }>>(Prisma.sql`
        SELECT "payload" FROM "WaRawEvent"
         WHERE "receivedAt" BETWEEN (${from}::timestamptz AT TIME ZONE 'UTC')
                                AND (${to}::timestamptz AT TIME ZONE 'UTC')
           AND strpos("payload"::text, ${msg.waMessageId}) > 0
         ORDER BY "receivedAt" ASC
         LIMIT 3
      `);
      const mediaId = raws
        .map((r) => mediaIdIn(r.payload, msg.waMessageId))
        .find((m): m is string => m !== null);
      if (!mediaId) throw notFound("Foto");

      const { apiKey, graphVersion } = deps.chakra;
      const origin = (deps.chakra.origin ?? CHAKRA_ORIGIN).replace(/\/+$/, "");
      const meta = await doFetch(
        `${origin}/v1/whatsapp/${graphVersion}/media/${mediaId}`,
        {
          headers: { authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        },
      );
      const info = meta.ok
        ? ((await meta.json().catch(() => null)) as {
            url?: unknown;
            mime_type?: unknown;
          } | null)
        : null;
      const url = typeof info?.url === "string" ? info.url : null;
      if (!url || !/^https:\/\//.test(url)) {
        deps.logger.info(
          {
            evt: "inbox.media.unavailable",
            ctx: { status: meta.status },
          },
          "a customer's picture is no longer available from WhatsApp",
        );
        throw notFound("Foto");
      }
      // Chakra's key goes only to Chakra's own host — never to wherever a
      // URL in an answer happens to point.
      const sameHost = new URL(url).host === new URL(origin).host;
      const file = await doFetch(url.replace(/&amp;/g, "&"), {
        ...(sameHost ? { headers: { authorization: `Bearer ${apiKey}` } } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!file.ok) throw notFound("Foto");
      const bytes = Buffer.from(await file.arrayBuffer());
      if (bytes.length === 0 || bytes.length > MAX_BYTES)
        throw notFound("Foto");
      const type =
        typeof info?.mime_type === "string" &&
        /^image\/[a-z0-9.+-]+$/i.test(info.mime_type)
          ? info.mime_type
          : (file.headers.get("content-type") ?? "image/jpeg");
      if (!type.startsWith("image/")) throw notFound("Foto");
      res.set("Content-Type", type);
      // The browser may keep it for the visit; nothing here keeps it at all.
      res.set("Cache-Control", "private, max-age=3600");
      res.send(bytes);
    } catch (err) {
      next(err);
    }
  });
}
