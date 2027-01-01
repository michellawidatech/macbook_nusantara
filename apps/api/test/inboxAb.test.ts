/**
 * The A/B BOT group in the inbox (2027-01-02). The worker answers these chats
 * in full — a default switch-off does not silence one, only a person's does,
 * and there is no reply limit — so the API has to read them the same way, and
 * say which group each thread is in and whether it needs a person.
 */
import { Writable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
import { PrismaClient, truncateAll } from "@nusantara/db";
import { createLogger } from "@nusantara/logging";
import { AB_KEYS, abBucket } from "@nusantara/domain";
import { createApp } from "../src/app.js";
import { checkChatHealth } from "../src/chatHealth.js";
import { runDoctor } from "../src/cli/chatbot-doctor.js";
import { loadConfig } from "../src/config.js";
import { hashPassword } from "../src/auth/credentials.js";
import { grantAccess } from "./access.js";

const URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";
const PASSWORD = "rahasia-sekali";
const config = loadConfig({ NODE_ENV: "test", SESSION_COOKIE_INSECURE: "1" });
const sink = new Writable({ write: (_c, _e, cb) => cb() });
const logger = createLogger({ app: "api", env: "test", destination: sink });
const MIN = 60_000;
let db: PrismaClient;
let app: Express;
let cookie: string;
let staffId: string;
let start: Date;
let bot: string;
let staffSide: string;
let seq = 0;

/** A number on the given side of a 25% test that started at `start`. */
function numberIn(botArm: boolean): string {
  for (let i = 0; ; i++) {
    const n = `62813${String(3_000_000 + i)}`;
    if (abBucket(n, start.toISOString()) < 25 === botArm) return n;
  }
}

const say = (from: string, agoMs = 10 * MIN) => {
  seq += 1;
  return db.waMessage.create({
    data: {
      waMessageId: `wamid.IAB${seq}`,
      from,
      name: "Budi",
      text: "halo kak",
      msgType: "text",
      ts: new Date(Date.now() - agoMs),
      direction: "IN",
      status: "BARU",
      entities: {},
      answeredByAgent: false,
    },
  });
};

/** The bot switched off: by nobody (the shop's default) or by a person. */
const switchOff = (from: string, by: string | null) =>
  db.waThreadMemory.upsert({
    where: { from },
    update: { autoReply: false, autoReplyById: by },
    create: {
      from,
      autoReply: false,
      autoReplyById: by,
      summaryTurns: 0,
      clarifyCount: 0,
      updatedAt: new Date(),
    },
  });

const get = (path: string) =>
  request(app).get(`/api/inbox${path}`).set("Cookie", cookie);

async function row(phone: string) {
  const list = await get("");
  expect(list.status).toBe(200);
  return list.body.threads.find((t: { phone: string }) => t.phone === phone);
}

beforeAll(async () => {
  db = new PrismaClient({ datasourceUrl: URL });
  app = createApp({ db, config, logger });
});
afterAll(async () => {
  await truncateAll(db);
  await db.$disconnect();
});
beforeEach(async () => {
  await truncateAll(db);
  const staff = await db.staff.create({
    data: {
      username: "iab-staff",
      name: "Dina",
      role: "STAFF",
      passwordHash: await hashPassword(PASSWORD),
      active: true,
      canApprove: false,
      createdAt: new Date(),
    },
  });
  staffId = staff.id;
  await grantAccess(db, staffId, "main", "ADMIN");
  const res = await request(app)
    .post("/api/auth/login")
    .send({ username: "iab-staff", password: PASSWORD });
  cookie = (res.headers["set-cookie"] as unknown as string[])[0]!;
  start = new Date(Date.now() - 60 * MIN);
  for (const [key, value] of [
    [AB_KEYS.start, start.toISOString()],
    [AB_KEYS.pct, "25"],
    [AB_KEYS.cap, "10"],
  ] as const)
    await db.appSetting.create({
      data: { key, value, updatedAt: new Date() },
    });
  bot = numberIn(true);
  staffSide = numberIn(false);
});

describe("an A/B BOT-group chat", () => {
  it("reads as the bot's under a default switch-off", async () => {
    await say(bot);
    await switchOff(bot, null);

    expect(await row(bot)).toMatchObject({
      arm: "BOT",
      handler: "BOT",
      autoReply: true,
      needsStaff: false,
    });
    expect((await get("")).body.abRunning).toBe(true);
    const one = await get(`/${bot}`);
    expect(one.body.autoReply.enabled).toBe(true);
    expect(one.body.handler).toBe("BOT");
  });

  it("is not counted as waiting, while a STAFF-group one is", async () => {
    await say(bot);
    await switchOff(bot, null);
    await say(staffSide);
    await switchOff(staffSide, null);

    const waiting = await get("/waiting");
    expect(waiting.body).toMatchObject({ count: 1, oldest: staffSide });
    expect(await row(staffSide)).toMatchObject({
      arm: "STAFF",
      autoReply: false,
      handler: "STAFF",
    });
  });

  it("needs staff after a hand-over, and stays in the bot's group", async () => {
    const m = await say(bot);
    await db.waMessage.update({
      where: { id: m.id },
      data: { status: "PERLU_STAF", intent: "staf:negotiation" },
    });

    expect(await row(bot)).toMatchObject({ arm: "BOT", needsStaff: true });
    expect((await get("/waiting")).body.count).toBe(1);
  });

  it("needs staff while a task is open", async () => {
    const m = await say(bot);
    await db.chatAction.create({
      data: {
        from: bot,
        kind: "OTHER",
        status: "OPEN",
        topic: "other",
        summary: "Perlu dicek",
        customerText: "halo kak",
        messageId: m.id,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });

    expect(await row(bot)).toMatchObject({ arm: "BOT", needsStaff: true });
  });

  it("is a person's once a person switches it off", async () => {
    await say(bot);
    await switchOff(bot, staffId);

    expect(await row(bot)).toMatchObject({
      arm: "BOT",
      autoReply: false,
      handler: "STAFF",
    });
    expect((await get(`/${bot}`)).body.autoReply.enabled).toBe(false);
    expect((await get("/waiting")).body.count).toBe(1);
  });

  it("has no reply limit", async () => {
    for (let i = 0; i < 3; i++) {
      const m = await say(bot, (10 - i) * MIN);
      await db.waMessage.update({
        where: { id: m.id },
        data: {
          status: "DIJAWAB_AGEN",
          replyText: "Halo kak",
          answeredByAgent: true,
          answeredAt: new Date(m.ts.getTime() + 5_000),
        },
      });
    }

    expect(await row(bot)).toMatchObject({ handler: "BOT" });
  });

  it("reports no arm once the test is stopped, and stays the bot's in its grace", async () => {
    await say(bot);
    await switchOff(bot, null);
    await db.appSetting.create({
      data: {
        key: AB_KEYS.end,
        value: new Date().toISOString(),
        updatedAt: new Date(),
      },
    });

    expect(await row(bot)).toMatchObject({
      arm: null,
      handler: "BOT",
      autoReply: true,
    });
    expect((await get("")).body.abRunning).toBe(false);
    expect((await get("/waiting")).body.count).toBe(0);
  });
});

describe("the doctor", () => {
  const oldestLine = async () =>
    (await runDoctor(db, {}, new Date())).find((c) =>
      /oldest unanswered/i.test(c.title),
    )!;

  it("does not call a BOT-group chat under the default switch-off 'bot off'", async () => {
    await say(bot);
    await switchOff(bot, null);
    const line = await oldestLine();
    expect(line.title).not.toMatch(/switched off/);
    expect(line.level).toBe("fail");
  });

  it("does once a person switched it off", async () => {
    await say(bot);
    await switchOff(bot, staffId);
    const line = await oldestLine();
    expect(line.title).toMatch(/bot switched off for that chat/);
    expect(line.level).toBe("warn");
  });
});

describe("the health check", () => {
  const problems = async () =>
    (await checkChatHealth(db, { gateway: null, logger })).problems;

  it("counts a BOT-group chat the bot left, under a default switch-off", async () => {
    await say(bot, 7 * MIN);
    await switchOff(bot, null);
    expect(await problems()).toEqual([{ code: "BOT_STALE", minutes: 7 }]);

    await switchOff(bot, staffId);
    expect(await problems()).toEqual([]);
  });
});
