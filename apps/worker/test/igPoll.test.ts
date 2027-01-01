/**
 * Instagram DMs by polling (2026-12-01): until App Review grants the webhook,
 * the worker reads the shop's own conversations and stores what is new,
 * exactly as the webhook would. Real database, Meta faked at the fetch.
 */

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
import { igPollPass, igPollState } from "../src/igPoll.js";
import { igTokenState } from "../src/igSync.js";
import type { InstagramConfig } from "../src/config.js";

const URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";
const logger = createLogger({ app: "worker", env: "test", level: "fatal" });
const SHOP = "17841459709543800";
const CUST = "1880421559656160";
const NOW = new Date("2026-12-01T03:40:00Z");

const instagram: InstagramConfig = {
  credentials: {
    accessToken: "EAAtest",
    igUserId: SHOP,
    graphVersion: "v24.0",
  },
  mediaPublicUrl: "",
  tokenFile: "",
  tokenRefreshedAt: null,
};

let db: PrismaClient;
beforeAll(async () => {
  db = new PrismaClient({ datasources: { db: { url: URL } } });
  await db.$connect();
});
async function clean() {
  await db.waMessage.deleteMany({ where: { from: { startsWith: "ig:" } } });
  await db.outbox.deleteMany({
    where: { payload: { path: ["to"], string_starts_with: "ig:" } },
  });
  await db.igContact.deleteMany({ where: { igsid: CUST } });
}
afterAll(async () => {
  await clean();
  await db.$disconnect();
});
beforeEach(clean);

function meta(
  messages: Array<{ id: string; from: string; text?: string; at: string }>,
) {
  return vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(
        JSON.stringify({
          data: [
            {
              id: "conv1",
              updated_time: messages[0]?.at ?? "2026-12-01T03:00:00+0000",
              messages: {
                data: messages.map((m) => ({
                  id: m.id,
                  message: m.text ?? "",
                  created_time: m.at,
                  from: {
                    id: m.from,
                    username:
                      m.from === SHOP ? "macbooknusantara" : "dwikisyaputra",
                  },
                })),
              },
            },
          ],
        }),
        { status: 200 },
      ),
  );
}

describe("igPollPass", () => {
  it("stores a new customer DM as the webhook would, once, and never the shop's own reply", async () => {
    const fetchImpl = meta([
      {
        id: "mid.3",
        from: SHOP,
        text: "Halo kak",
        at: "2026-12-01T03:39:30+0000",
      },
      {
        id: "mid.2",
        from: CUST,
        text: "ada air m2?",
        at: "2026-12-01T03:39:00+0000",
      },
      {
        id: "mid.1",
        from: CUST,
        text: "kemarin",
        at: "2026-11-30T10:00:00+0000",
      },
    ]);
    const state = igPollState();
    const r = await igPollPass({
      db,
      logger,
      instagram,
      token: igTokenState(instagram),
      state,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => NOW,
    });
    expect(r.stored).toBe(1);
    const rows = await db.waMessage.findMany({
      where: { from: { startsWith: "ig:" } },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      waMessageId: "ig:mid.2",
      from: `ig:${CUST}`,
      text: "ada air m2?",
      direction: "IN",
      status: "BARU",
    });
    expect(String(fetchImpl.mock.calls[0]![0])).toContain(
      `/${SHOP}/conversations?platform=instagram`,
    );
    expect(
      (await db.igContact.findUnique({ where: { igsid: CUST } }))?.username,
    ).toBe("dwikisyaputra");

    // The next poll, past the interval, finds nothing new to store.
    const again = await igPollPass({
      db,
      logger,
      instagram,
      token: igTokenState(instagram),
      state,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => new Date(NOW.getTime() + 20_000),
    });
    expect(again.stored).toBe(0);
    expect(
      await db.waMessage.count({ where: { from: { startsWith: "ig:" } } }),
    ).toBe(1);
  });

  // Owner, 2026-12-04: the "waiting for a person" notice must clear when a
  // colleague answered from the PHONE — the Instagram app included, whose
  // replies reach the POS only through this poll.
  it("records a reply typed in the Instagram app as a phone reply, and the chat as answered", async () => {
    await db.waMessage.create({
      data: {
        waMessageId: "ig:mid.w",
        from: `ig:${CUST}`,
        text: "ada air m2?",
        msgType: "text",
        ts: new Date("2026-12-01T03:39:00Z"),
        direction: "IN",
        status: "PERLU_STAF",
        entities: {},
        answeredByAgent: false,
      },
    });
    const fetchImpl = meta([
      {
        id: "mid.app",
        from: SHOP,
        text: "Ada kak, mau lihat?",
        at: "2026-12-01T03:39:30+0000",
      },
      {
        id: "mid.w",
        from: CUST,
        text: "ada air m2?",
        at: "2026-12-01T03:39:00+0000",
      },
    ]);
    await igPollPass({
      db,
      logger,
      instagram,
      token: igTokenState(instagram),
      state: { lastPollAt: 0, cursor: new Date("2026-12-01T03:38:00Z") },
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => NOW,
    });
    const phone = await db.outbox.findFirst({
      where: { providerMessageId: "mid.app" },
    });
    expect(phone).toMatchObject({ status: "SENT" });
    expect(phone?.payload).toMatchObject({
      to: `ig:${CUST}`,
      source: "phone",
      body: "Ada kak, mau lihat?",
    });
    const waited = await db.waMessage.findUnique({
      where: { waMessageId: "ig:mid.w" },
    });
    expect(waited?.status).toBe("DIJAWAB_STAF");
  });

  it("does not take the POS's own Instagram reply for a phone reply", async () => {
    await db.outbox.create({
      data: {
        kind: "IG_DM",
        payload: { to: `ig:${CUST}`, body: "Halo kak, ada. Mau lihat foto?" },
        status: "SENT",
        attempts: 1,
        nextAttemptAt: new Date("2026-12-01T03:39:20Z"),
        createdAt: new Date("2026-12-01T03:39:20Z"),
        sentAt: new Date("2026-12-01T03:39:21Z"),
        providerMessageId: "mid.first-part",
      },
    });
    // The second part of a split reply carries an id the outbox never saw.
    const fetchImpl = meta([
      {
        id: "mid.second-part",
        from: SHOP,
        text: "Mau lihat foto?",
        at: "2026-12-01T03:39:22+0000",
      },
      {
        id: "mid.c",
        from: CUST,
        text: "ada air m2?",
        at: "2026-12-01T03:39:00+0000",
      },
    ]);
    await igPollPass({
      db,
      logger,
      instagram,
      token: igTokenState(instagram),
      state: { lastPollAt: 0, cursor: new Date("2026-12-01T03:38:00Z") },
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => NOW,
    });
    expect(
      await db.outbox.count({
        where: { payload: { path: ["source"], equals: "phone" } },
      }),
    ).toBe(0);
  });

  it("waits the interval between polls, and does nothing without a token", async () => {
    const fetchImpl = meta([]);
    const state = igPollState();
    await igPollPass({
      db,
      logger,
      instagram,
      token: igTokenState(instagram),
      state,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => NOW,
    });
    const soon = await igPollPass({
      db,
      logger,
      instagram,
      token: igTokenState(instagram),
      state,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => new Date(NOW.getTime() + 5_000),
    });
    expect(soon.skipped).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const none = {
      ...instagram,
      credentials: { ...instagram.credentials, accessToken: "" },
    };
    const r = await igPollPass({
      db,
      logger,
      instagram: none,
      token: igTokenState(none),
      state: igPollState(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => NOW,
    });
    expect(r.skipped).toBe(true);
  });

  it("does not take a DM the webhook already stored", async () => {
    await db.waMessage.create({
      data: {
        waMessageId: "ig:mid.9",
        from: `ig:${CUST}`,
        text: "ada air m2?",
        msgType: "text",
        ts: new Date("2026-12-01T03:39:00Z"),
        direction: "IN",
        status: "BARU",
        entities: {},
        answeredByAgent: false,
      },
    });
    const fetchImpl = meta([
      {
        id: "mid.9",
        from: CUST,
        text: "ada air m2?",
        at: "2026-12-01T03:39:00+0000",
      },
      {
        id: "mid.10",
        from: CUST,
        text: "yang 16gb",
        at: "2026-12-01T03:39:50+0000",
      },
    ]);
    const r = await igPollPass({
      db,
      logger,
      instagram,
      token: igTokenState(instagram),
      state: { lastPollAt: 0, cursor: new Date("2026-12-01T03:38:00Z") },
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => NOW,
    });
    expect(r.stored).toBe(1);
    expect(await db.waMessage.count({ where: { from: `ig:${CUST}` } })).toBe(2);
  });
});
