/**
 * The chatbot A/B test (owner, 2026-12-28): a new chat in the STAFF group is
 * never answered by the bot — no reply and no holding line — while one in the
 * BOT group is answered as before. Run as the worker's own role, with the
 * rules bot (no model) doing the answering.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient, truncateAll } from "@nusantara/db";
import { createLogger } from "@nusantara/logging";
import { AB_KEYS, abBucket } from "@nusantara/domain";
import {
  abStaffThreads,
  botGroupThreads,
  loadAbState,
  TESTERS_SETTING_KEY,
} from "@nusantara/agent";
import { draftPass } from "../src/draft.js";
import { stalePass } from "../src/stale.js";

const URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";
const asRole = (role: string) => {
  const u = new globalThis.URL(URL);
  u.username = role;
  u.password = "";
  return u.toString();
};

const logger = createLogger({ app: "worker", env: "test", level: "fatal" });
/** Tuesday 29 December 2026, 10:00 Jakarta. */
const START = new Date("2026-12-29T03:00:00.000Z");
const AGENT_STAFF = "staff_agent";
const MIN = 60_000;
let owner: PrismaClient;
let agent: PrismaClient;
let seq = 0;

beforeAll(async () => {
  owner = new PrismaClient({ datasources: { db: { url: URL } } });
  agent = new PrismaClient({
    datasources: { db: { url: asRole("nusantara_agent") } },
  });
});
afterAll(async () => {
  await truncateAll(owner);
  await owner.$disconnect();
  await agent.$disconnect();
});
beforeEach(async () => {
  await truncateAll(owner);
  await owner.staff.create({
    data: {
      id: AGENT_STAFF,
      username: "agent",
      name: "Agen WhatsApp",
      role: "STAFF",
      canApprove: false,
      active: false,
      passwordHash: "unusable",
      createdAt: START,
    },
  });
});

async function setTest(pct: number, cap: number, start = START) {
  const at = new Date();
  for (const [key, value] of [
    [AB_KEYS.start, start.toISOString()],
    [AB_KEYS.pct, String(pct)],
    [AB_KEYS.cap, String(cap)],
  ] as const)
    await owner.appSetting.upsert({
      where: { key },
      update: { value, updatedAt: at },
      create: { key, value, updatedAt: at },
    });
}

async function say(from: string, at: Date, text = "halo kak") {
  seq += 1;
  return owner.waMessage.create({
    data: {
      waMessageId: `wamid.AB${seq}`,
      from,
      name: "Budi",
      text,
      msgType: "text",
      ts: at,
      direction: "IN",
      status: "BARU",
      entities: {},
      answeredByAgent: false,
    },
  });
}

const pass = (at: Date) =>
  draftPass({
    db: agent,
    logger,
    anthropic: {},
    debounceMs: 8_000,
    maxDraftsPerTick: 5,
    agentStaffId: AGENT_STAFF,
    now: () => at,
  });

/** A number whose bucket is below / at-or-above 25 for this test. */
function numberIn(below: boolean): string {
  for (let i = 0; ; i++) {
    const n = `62811${String(1_000_000 + i)}`;
    if (abBucket(n, START.toISOString()) < 25 === below) return n;
  }
}

describe("A/B groups", () => {
  it("puts only chats that START inside the test in it", async () => {
    await setTest(0, 10);
    await say("628100000001", new Date(START.getTime() - 60 * MIN));
    await say("628100000001", new Date(START.getTime() + 5 * MIN));
    await say("628100000002", new Date(START.getTime() + 5 * MIN));
    const state = await loadAbState(
      agent,
      new Date(START.getTime() + 10 * MIN),
    );
    expect(state.running).toBe(true);
    expect([...state.arms]).toEqual([["628100000002", "STAFF"]]);
  });

  it("leaves testers out, and lets staff switch the bot back on", async () => {
    await setTest(0, 10);
    const now = new Date(START.getTime() + 10 * MIN);
    await owner.appSetting.create({
      data: { key: TESTERS_SETTING_KEY, value: "628100000009", updatedAt: now },
    });
    await say("628100000009", new Date(START.getTime() + MIN));
    await say("628100000003", new Date(START.getTime() + MIN));
    await say("628100000004", new Date(START.getTime() + MIN));
    await owner.staff.create({
      data: {
        id: "s1",
        username: "dina",
        name: "Dina",
        role: "STAFF",
        canApprove: false,
        active: true,
        passwordHash: "x",
        createdAt: START,
      },
    });
    await owner.waThreadMemory.create({
      data: {
        from: "628100000004",
        summaryTurns: 0,
        clarifyCount: 0,
        autoReply: true,
        autoReplyById: "s1",
        autoReplyAt: now,
        updatedAt: now,
      },
    });
    expect(await abStaffThreads(agent, now)).toEqual(["628100000003"]);
  });

  it("caps the bot group per day; a stopped test puts everyone back", async () => {
    await setTest(100, 1);
    await say("628100000005", new Date(START.getTime() + MIN));
    await say("628100000006", new Date(START.getTime() + 2 * MIN));
    const now = new Date(START.getTime() + 10 * MIN);
    const state = await loadAbState(agent, now);
    expect(state.arms.get("628100000005")).toBe("BOT");
    expect(state.arms.get("628100000006")).toBe("OVERFLOW");
    expect(await abStaffThreads(agent, now)).toEqual(["628100000006"]);
    await owner.appSetting.create({
      data: { key: AB_KEYS.end, value: now.toISOString(), updatedAt: now },
    });
    expect(await abStaffThreads(agent, new Date(now.getTime() + MIN))).toEqual(
      [],
    );
  });
});

describe("the bot group", () => {
  const DAY = 24 * 60 * MIN;
  const now = new Date(START.getTime() + 30 * DAY);

  it("lists BOT chats of a running test, never STAFF ones", async () => {
    const at = new Date(now.getTime() - 2 * DAY);
    await setTest(25, 10, START);
    const bot = numberIn(true);
    const staff = numberIn(false);
    await say(bot, at);
    await say(staff, at);
    expect(await botGroupThreads(agent, now)).toEqual([bot]);
    const state = await loadAbState(agent, now);
    expect(state.firstAt.get(bot)).toEqual(at);
  });

  it("keeps a BOT chat for 14 days after its first message once stopped", async () => {
    await setTest(100, 10);
    const old = "628100000008";
    await say(old, new Date(now.getTime() - 21 * DAY));
    const recent = "628100000007";
    await say(recent, new Date(now.getTime() - 13 * DAY));
    const end = new Date(now.getTime() - 12 * DAY);
    await owner.appSetting.create({
      data: { key: AB_KEYS.end, value: end.toISOString(), updatedAt: now },
    });
    expect(await botGroupThreads(agent, now)).toEqual([recent]);
  });

  it("is empty when no test was ever set up", async () => {
    await say(numberIn(true), new Date(now.getTime() - DAY));
    expect(await botGroupThreads(agent, now)).toEqual([]);
    expect((await loadAbState(agent, now)).firstAt.size).toBe(0);
  });
});

describe("the worker under the test", () => {
  it("answers the BOT group and leaves the STAFF group to a person", async () => {
    await setTest(25, 10);
    const bot = numberIn(true);
    const staff = numberIn(false);
    const t0 = new Date(START.getTime() + 5 * MIN);
    await say(bot, t0, "halo kak");
    await say(staff, t0, "halo kak");
    const at = new Date(t0.getTime() + 2 * MIN);
    await pass(at);
    const rows = await owner.waMessage.findMany({ orderBy: { ts: "asc" } });
    const of = (n: string) => rows.find((r) => r.from === n)!;
    expect(of(bot).status).not.toBe("BARU");
    expect(of(bot).replyText).toBeTruthy();
    expect(of(staff).status).toBe("BARU");
    expect(of(staff).replyText).toBeNull();
    expect(
      await owner.outbox.count({
        where: { payload: { path: ["to"], equals: staff } },
      }),
    ).toBe(0);

    // The watchdog sends no "Bentar ya kak" into a STAFF chat either.
    const late = new Date(t0.getTime() + 30 * MIN);
    await stalePass({
      db: agent,
      logger,
      now: () => late,
      startedAt: START,
      agentStaffId: AGENT_STAFF,
    } as never);
    expect(
      await owner.outbox.count({
        where: { payload: { path: ["to"], equals: staff } },
      }),
    ).toBe(0);
  });

  it("with no test the bot answers every chat, as before", async () => {
    const staff = numberIn(false);
    const t0 = new Date(START.getTime() + 5 * MIN);
    await say(staff, t0, "halo kak");
    await pass(new Date(t0.getTime() + 2 * MIN));
    const row = await owner.waMessage.findFirstOrThrow({
      where: { from: staff },
    });
    expect(row.replyText).toBeTruthy();
  });
});
