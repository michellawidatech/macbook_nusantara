/**
 * A picture a customer sent, drawn on /chat live through Chakra and never
 * stored (2026-11-30). The route alone, against a real database, with
 * Chakra faked at the fetch.
 */

import { Writable } from "node:stream";
import express, { Router, type Express } from "express";
import request from "supertest";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { PrismaClient } from "@nusantara/db";
import { createLogger } from "@nusantara/logging";
import { mediaIdIn, registerInboxMedia } from "../src/routes/inboxMedia.js";

const URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";
const PHONE = "628990077001";
const WAMID = "wamid.MEDIA.photo1";
const sink = new Writable({ write: (_c, _e, cb) => cb() });
const logger = createLogger({ app: "api", env: "test", destination: sink });
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

let db: PrismaClient;
let messageId: string;

function delivery(id: string, mediaId: string) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            field: "messages",
            value: {
              messages: [
                {
                  from: PHONE,
                  id,
                  type: "image",
                  image: { id: mediaId, mime_type: "image/jpeg" },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

function appWith(chakra: boolean, fetchImpl: typeof fetch): Express {
  const app = express();
  const router = Router();
  registerInboxMedia(router, db, {
    chakra: chakra ? { apiKey: "chakra-key", graphVersion: "v24.0" } : null,
    logger,
    fetchImpl,
  });
  app.use("/api/inbox", router);
  app.use(
    (
      err: { status?: number },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => res.status(err.status ?? 500).end(),
  );
  return app;
}

/** Chakra: the media lookup, then the signed download. */
function chakraFake(opts: { lookup?: number; file?: number } = {}) {
  return vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
    const u = String(url);
    if (u.includes("/media/")) {
      return opts.lookup && opts.lookup !== 200
        ? new Response("gone", { status: opts.lookup })
        : Response.json({
            url: "https://api.chakrahq.com/v1/whatsapp/v22.0/whatsapp_business/attachments/?mid=1&amp;ext=2&amp;hash=x",
            mime_type: "image/jpeg",
            id: "MEDIA123",
          });
    }
    return opts.file && opts.file !== 200
      ? new Response("", { status: opts.file })
      : new Response(JPEG, {
          status: 200,
          headers: { "content-type": "image/jpeg" },
        });
  });
}

beforeAll(async () => {
  db = new PrismaClient({ datasourceUrl: URL });
  await db.$connect();
});
afterAll(async () => {
  await db.waMessage.deleteMany({ where: { from: PHONE } });
  await db.waRawEvent.deleteMany({
    where: {
      payload: {
        path: ["entry", "0", "changes", "0", "value", "messages", "0", "from"],
        equals: PHONE,
      },
    },
  });
  await db.$disconnect();
});
beforeEach(async () => {
  await db.waMessage.deleteMany({ where: { from: PHONE } });
  const now = new Date();
  await db.waRawEvent.create({
    data: {
      payload: delivery(WAMID, "MEDIA123"),
      signatureOk: true,
      receivedAt: now,
    },
  });
  messageId = (
    await db.waMessage.create({
      data: {
        waMessageId: WAMID,
        from: PHONE,
        text: null,
        msgType: "image",
        ts: now,
        direction: "IN",
        status: "PERLU_STAF",
        entities: {},
        answeredByAgent: false,
      },
    })
  ).id;
});

describe("mediaIdIn", () => {
  it("finds the media id of exactly that message", () => {
    expect(mediaIdIn(delivery(WAMID, "M1"), WAMID)).toBe("M1");
    expect(mediaIdIn(delivery(WAMID, "M1"), "wamid.other")).toBeNull();
  });
});

describe("GET /api/inbox/:phone/media/:messageId", () => {
  it("fetches the picture through Chakra and serves it, storing nothing", async () => {
    const fake = chakraFake();
    const res = await request(
      appWith(true, fake as unknown as typeof fetch),
    ).get(`/api/inbox/${PHONE}/media/${messageId}`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/image\/jpeg/);
    expect(Buffer.from(res.body as Buffer)).toEqual(JPEG);
    const [lookup, lookupInit] = fake.mock.calls[0]!;
    expect(lookup).toBe(
      "https://api.chakrahq.com/v1/whatsapp/v24.0/media/MEDIA123",
    );
    expect(new Headers(lookupInit?.headers).get("authorization")).toBe(
      "Bearer chakra-key",
    );
    // The signed URL's &amp; is decoded, and the key goes to Chakra's host only.
    expect(String(fake.mock.calls[1]![0])).toContain("&ext=2&hash=x");
  });

  it("is a 404 once WhatsApp has let the picture go", async () => {
    const res = await request(
      appWith(true, chakraFake({ lookup: 404 }) as unknown as typeof fetch),
    ).get(`/api/inbox/${PHONE}/media/${messageId}`);
    expect(res.status).toBe(404);
  });

  it("is a 404 without Chakra, and for another chat's message", async () => {
    const fake = chakraFake();
    expect(
      (
        await request(appWith(false, fake as unknown as typeof fetch)).get(
          `/api/inbox/${PHONE}/media/${messageId}`,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await request(appWith(true, fake as unknown as typeof fetch)).get(
          `/api/inbox/628111000999/media/${messageId}`,
        )
      ).status,
    ).toBe(404);
    expect(fake).not.toHaveBeenCalled();
  });

  it("never sends Chakra's key to a host that is not Chakra's", async () => {
    const fake = vi.fn(
      async (url: string | URL | Request, _init?: RequestInit) =>
        String(url).includes("/media/")
          ? Response.json({
              url: "https://evil.example/x.jpg",
              mime_type: "image/jpeg",
            })
          : new Response(JPEG, { status: 200 }),
    );
    await request(appWith(true, fake as unknown as typeof fetch)).get(
      `/api/inbox/${PHONE}/media/${messageId}`,
    );
    expect(
      new Headers(fake.mock.calls[1]![1]?.headers).get("authorization"),
    ).toBeNull();
  });
});
