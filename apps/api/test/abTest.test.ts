/**
 * The chatbot A/B test through the API (owner, 2026-12-28): the owner starts
 * and stops it, a STAFF-group chat reads as waiting on a person, and the
 * report credits a POS sale to the chat whose number bought.
 */
import { Writable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
import { PrismaClient, truncateAll } from "@nusantara/db";
import { createLogger } from "@nusantara/logging";
import { AB_KEYS, abBucket } from "@nusantara/domain";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { hashPassword } from "../src/auth/credentials.js";
import {
  buyerDifference,
  loadAbReport,
  normalisePhone,
  summariseArm,
  type ThreadFacts,
} from "../src/abReport.js";
import { grantAccess } from "./access.js";

const URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";
const PASSWORD = "rahasia-sekali";
const config = loadConfig({ NODE_ENV: "test", SESSION_COOKIE_INSECURE: "1" });
const sink = new Writable({ write: (_c, _e, cb) => cb() });
let db: PrismaClient;
let app: Express;
let owner: string;
let staff: string;
let seq = 0;

async function login(username: string, role: "OWNER" | "STAFF") {
  const row = await db.staff.create({
    data: {
      username,
      name: username,
      role,
      passwordHash: await hashPassword(PASSWORD),
      active: true,
      canApprove: false,
      createdAt: new Date(),
    },
  });
  await grantAccess(
    db,
    row.id,
    "main",
    role === "OWNER" ? "SUPERADMIN" : "ADMIN",
  );
  const res = await request(app)
    .post("/api/auth/login")
    .send({ username, password: PASSWORD });
  return (res.headers["set-cookie"] as unknown as string[])[0]!;
}

const say = (from: string, ts: Date) => {
  seq += 1;
  return db.waMessage.create({
    data: {
      waMessageId: `wamid.ABAPI${seq}`,
      from,
      name: "Budi",
      text: "halo kak",
      msgType: "text",
      ts,
      direction: "IN",
      status: "BARU",
      entities: {},
      answeredByAgent: false,
    },
  });
};

beforeAll(async () => {
  db = new PrismaClient({ datasourceUrl: URL });
  app = createApp({
    db,
    config,
    logger: createLogger({ app: "api", env: "test", destination: sink }),
  });
});
afterAll(async () => {
  await truncateAll(db);
  await db.$disconnect();
});
beforeEach(async () => {
  await truncateAll(db);
  owner = await login("ab-owner", "OWNER");
  staff = await login("ab-staff", "STAFF");
});

describe("PUT /api/chat/ab", () => {
  it("only the owner starts it, once, and stops it", async () => {
    const off = await request(app).get("/api/chat/ab").set("Cookie", staff);
    expect(off.status).toBe(200);
    expect(off.body.config).toBeNull();
    expect(off.body.running).toBe(false);

    const start = { action: "start", pct: 25, cap: 10 };
    expect(
      (await request(app).put("/api/chat/ab").set("Cookie", staff).send(start))
        .status,
    ).toBe(403);
    const on = await request(app)
      .put("/api/chat/ab")
      .set("Cookie", owner)
      .send(start);
    expect(on.status).toBe(200);
    expect(on.body.running).toBe(true);
    expect(on.body.config).toMatchObject({ pct: 25, cap: 10, end: null });
    expect(
      (await request(app).put("/api/chat/ab").set("Cookie", owner).send(start))
        .status,
    ).toBe(409);
    expect(
      (
        await request(app)
          .put("/api/chat/ab")
          .set("Cookie", owner)
          .send({ action: "start", pct: 0, cap: 10 })
      ).status,
    ).toBe(400);

    const stop = await request(app)
      .put("/api/chat/ab")
      .set("Cookie", owner)
      .send({ action: "stop" });
    expect(stop.body.running).toBe(false);
    expect(stop.body.config.end).toBeTruthy();
  });
});

describe("a STAFF-group chat in the inbox", () => {
  it("is waiting on a person, listed with the bot off and its group named", async () => {
    const start = new Date(Date.now() - 60 * 60_000);
    const at = new Date();
    for (const [key, value] of [
      [AB_KEYS.start, start.toISOString()],
      [AB_KEYS.pct, "25"],
      [AB_KEYS.cap, "10"],
    ] as const)
      await db.appSetting.create({ data: { key, value, updatedAt: at } });
    let n = "";
    for (let i = 0; ; i++) {
      n = `62812${String(2_000_000 + i)}`;
      if (abBucket(n, start.toISOString()) >= 25) break;
    }
    await say(n, new Date(Date.now() - 10 * 60_000));

    const waiting = await request(app)
      .get("/api/inbox/waiting")
      .set("Cookie", staff);
    expect(waiting.body.count).toBe(1);
    expect(waiting.body.oldest).toBe(n);

    const list = await request(app).get("/api/inbox").set("Cookie", staff);
    const row = list.body.threads.find((t: { phone: string }) => t.phone === n);
    expect(row.autoReply).toBe(false);
    expect(row.abArm).toBe("STAFF");
    expect(row.handler).toBe("STAFF");
    expect(row.handlerReason).toBe("AB_STAFF");

    const one = await request(app).get(`/api/inbox/${n}`).set("Cookie", staff);
    expect(one.body.abArm).toBe("STAFF");
    expect(one.body.autoReply.enabled).toBe(false);
    expect(one.body.handler).toBe("STAFF");
  });
});

describe("who answers each chat (2026-12-28)", () => {
  it("is the bot until it has sent its replies, then staff", async () => {
    const n = "628123450001";
    const base = Date.now() - 30 * 60_000;
    for (let i = 0; i < 3; i++) {
      const m = await say(n, new Date(base + i * 60_000));
      const list = await request(app).get("/api/inbox").set("Cookie", staff);
      const row = list.body.threads.find(
        (t: { phone: string }) => t.phone === n,
      );
      expect(row.handler, `after ${i} bot replies`).toBe("BOT");
      await db.waMessage.update({
        where: { id: m.id },
        data: {
          status: "DIJAWAB_AGEN",
          replyText: "Halo kak",
          answeredByAgent: true,
          answeredAt: new Date(base + i * 60_000 + 5_000),
        },
      });
    }
    const list = await request(app).get("/api/inbox").set("Cookie", staff);
    const row = list.body.threads.find((t: { phone: string }) => t.phone === n);
    expect(row.handler).toBe("STAFF");
    expect(row.handlerReason).toBe("LIMIT");
    const one = await request(app).get(`/api/inbox/${n}`).set("Cookie", staff);
    expect(one.body.handlerReason).toBe("LIMIT");
  });

  it("is staff while a message waits on a person", async () => {
    const n = "628123450002";
    const m = await say(n, new Date(Date.now() - 5 * 60_000));
    await db.waMessage.update({
      where: { id: m.id },
      data: { status: "PERLU_STAF", intent: "staf:negotiation" },
    });
    const list = await request(app).get("/api/inbox").set("Cookie", staff);
    const row = list.body.threads.find((t: { phone: string }) => t.phone === n);
    expect(row.handler).toBe("STAFF");
    expect(row.handlerReason).toBe("HANDED_OVER");
  });
});

describe("the report", () => {
  it("credits a POS sale to the chat whose number bought, within 14 days", async () => {
    const start = new Date(Date.now() - 3 * 86_400_000);
    const at = new Date();
    for (const [key, value] of [
      [AB_KEYS.start, start.toISOString()],
      [AB_KEYS.pct, "0"],
      [AB_KEYS.cap, "10"],
    ] as const)
      await db.appSetting.create({ data: { key, value, updatedAt: at } });
    const first = new Date(start.getTime() + 60_000);
    await say("6281299990001", first);
    await say("6281299990002", first);
    const cust = await db.customer.create({
      data: { name: "Budi", phone: "081299990001", createdAt: at },
    });
    const seller = await db.staff.findFirstOrThrow({
      where: { username: "ab-staff" },
    });
    const loc = await db.location.create({
      data: {
        id: "loc_ab",
        code: "01",
        name: "Toko",
        kind: "TOKO",
        active: true,
        sortOrder: 1,
      },
    });
    await db.order.create({
      data: {
        ts: new Date(first.getTime() + 86_400_000),
        platform: "OFFLINE",
        fulfill: "PICKUP",
        status: "LUNAS",
        subtotal: 8_500_000n,
        discount: 0n,
        extra: 0n,
        total: 8_500_000n,
        paidTotal: 8_500_000n,
        cogs: 7_000_000n,
        tradeCredit: 0n,
        belowFloor: false,
        soldById: seller.id,
        locationId: loc.id,
        customerId: cust.id,
      },
    });
    const report = await loadAbReport(db);
    const staffArm = report.arms.find((a) => a.arm === "STAFF")!;
    expect(staffArm.chats).toBe(2);
    expect(staffArm.buyers).toBe(1);
    expect(staffArm.buyerPct).toBe(50);
    expect(staffArm.revenue).toBe("8500000");
  });
});

describe("the purchase list", () => {
  it("lists every sale since the start with its chat's group and whether the bot converted it", async () => {
    const DAY = 86_400_000;
    const start = new Date(Date.now() - 30 * DAY);
    const at = new Date();
    for (const [key, value] of [
      [AB_KEYS.start, start.toISOString()],
      [AB_KEYS.pct, "99"],
      [AB_KEYS.cap, "10"],
    ] as const)
      await db.appSetting.create({ data: { key, value, updatedAt: at } });
    let bot = "";
    for (let i = 0; ; i++) {
      bot = `62812${String(3_000_000 + i)}`;
      if (abBucket(bot, start.toISOString()) < 99) break;
    }
    const first = new Date(start.getTime() + 60_000);
    const m = await say(bot, first);
    await db.waMessage.update({
      where: { id: m.id },
      data: {
        status: "DIJAWAB_AGEN",
        replyText: "Halo kak",
        answeredByAgent: true,
        answeredAt: new Date(first.getTime() + 5_000),
      },
    });
    const person = (name: string, phone: string | null) =>
      db.customer.create({ data: { name, phone, createdAt: at } });
    const chatted = await person("Budi", `0${bot.slice(2)}`);
    const other = await person("Sari", "081377770000");
    const silent = await person("Tono", null);
    const seller = await db.staff.findFirstOrThrow({
      where: { username: "ab-staff" },
    });
    await db.location.create({
      data: {
        id: "loc_ab",
        code: "01",
        name: "Toko",
        kind: "TOKO",
        active: true,
        sortOrder: 1,
      },
    });
    const sale = (
      days: number,
      customerId: string | null,
      over: { status?: "LUNAS" | "BATAL"; platform?: "OFFLINE" | "WA" } = {},
    ) =>
      db.order.create({
        data: {
          ts: new Date(first.getTime() + days * DAY),
          platform: over.platform ?? "OFFLINE",
          fulfill: "PICKUP",
          status: over.status ?? "LUNAS",
          subtotal: 8_500_000n,
          discount: 0n,
          extra: 0n,
          total: 8_500_000n,
          paidTotal: 8_500_000n,
          cogs: 7_000_000n,
          tradeCredit: 0n,
          belowFloor: false,
          soldById: seller.id,
          locationId: "loc_ab",
          customerId,
        },
      });
    await sale(3, chatted.id, { platform: "WA" });
    await sale(20, chatted.id);
    await sale(4, other.id);
    await sale(5, silent.id);
    await sale(6, null);
    await sale(7, chatted.id, { status: "BATAL" });
    // Before the chat's first message, though after the test began.
    await sale(-0.0005, chatted.id);

    const { purchases } = await loadAbReport(db);
    expect(
      purchases.map((p) => [
        p.group,
        p.daysFromFirstMessage,
        p.convertedByBot,
        p.botReplied,
      ]),
    ).toEqual([
      ["BOT", 20, false, true],
      ["NO_PHONE", null, false, false],
      ["NO_PHONE", null, false, false],
      ["NOT_IN_TEST", null, false, false],
      ["BOT", 3, true, true],
      ["NOT_IN_TEST", null, false, false],
    ]);
    expect(purchases[4]).toMatchObject({
      total: "8500000",
      platform: "WHATSAPP",
      handedOver: false,
      at: new Date(first.getTime() + 3 * DAY).toISOString(),
    });
    expect(purchases[4]!.code).toMatch(/^SI-/);
  });
});

describe("a hand-over staff have since answered", () => {
  it("still counts as handed over, and a bot reply after the sale does not", async () => {
    const start = new Date(Date.now() - 3 * 86_400_000);
    const at = new Date();
    for (const [key, value] of [
      [AB_KEYS.start, start.toISOString()],
      [AB_KEYS.pct, "99"],
      [AB_KEYS.cap, "10"],
    ] as const)
      await db.appSetting.create({ data: { key, value, updatedAt: at } });
    let n = "";
    for (let i = 0; ; i++) {
      n = `62812${String(4_000_000 + i)}`;
      if (abBucket(n, start.toISOString()) < 99) break;
    }
    const first = new Date(start.getTime() + 60_000);
    const later = (min: number) => new Date(first.getTime() + min * 60_000);
    // The bot handed over; a colleague's reply then closed the row, which
    // keeps the worker's `staf:` intent.
    const m = await say(n, first);
    await db.waMessage.update({
      where: { id: m.id },
      data: {
        status: "DIJAWAB_STAF",
        intent: "staf:negotiation",
        replyText: "Bisa kak",
        answeredByAgent: false,
        answeredAt: later(5),
      },
    });
    // The bot's only own reply comes after the sale.
    const again = await say(n, later(120));
    await db.waMessage.update({
      where: { id: again.id },
      data: {
        status: "DIJAWAB_AGEN",
        replyText: "Siap kak",
        answeredByAgent: true,
        answeredAt: later(121),
      },
    });
    const cust = await db.customer.create({
      data: { name: "Budi", phone: `0${n.slice(2)}`, createdAt: at },
    });
    const seller = await db.staff.findFirstOrThrow({
      where: { username: "ab-staff" },
    });
    await db.location.create({
      data: {
        id: "loc_ab",
        code: "01",
        name: "Toko",
        kind: "TOKO",
        active: true,
        sortOrder: 1,
      },
    });
    await db.order.create({
      data: {
        ts: later(60),
        platform: "OFFLINE",
        fulfill: "PICKUP",
        status: "LUNAS",
        subtotal: 8_500_000n,
        discount: 0n,
        extra: 0n,
        total: 8_500_000n,
        paidTotal: 8_500_000n,
        cogs: 7_000_000n,
        tradeCredit: 0n,
        belowFloor: false,
        soldById: seller.id,
        locationId: "loc_ab",
        customerId: cust.id,
      },
    });
    const report = await loadAbReport(db);
    expect(report.purchases[0]).toMatchObject({
      group: "BOT",
      handedOver: true,
      botReplied: false,
    });
    expect(report.arms.find((a) => a.arm === "BOT")!.handedOverPct).toBe(100);
  });
});

describe("the arithmetic", () => {
  const t0 = new Date("2026-12-29T03:00:00Z");
  const s = (sec: number) => new Date(t0.getTime() + sec * 1000);
  const fact = (over: Partial<ThreadFacts>): ThreadFacts => ({
    from: "62",
    arm: "BOT",
    firstAt: t0,
    inbound: [t0],
    replies: [],
    botReplies: 0,
    staffReplies: 0,
    handedOver: false,
    switchedOn: false,
    sales: [],
    ...over,
  });

  it("answers, speed, wrote again, one message and left", () => {
    const a = summariseArm("BOT", [
      fact({ replies: [s(20)], inbound: [t0, s(60)], botReplies: 1 }),
      fact({ replies: [s(40)], botReplies: 1, sales: [5_000_000n] }),
      fact({ replies: [s(900)], inbound: [t0, s(1000)], staffReplies: 2 }),
      fact({}),
      fact({ arm: "STAFF" }),
    ]);
    expect(a.chats).toBe(4);
    expect(a.answeredPct).toBe(75);
    expect(a.firstReplyMedianS).toBe(40);
    expect(a.within5MinPct).toBe(50);
    expect(a.wroteAgainPct).toBe(50);
    expect(a.oneMessagePct).toBe(50);
    expect(a.botRepliesPerChat).toBe(0.5);
    expect(a.staffRepliesPerChat).toBe(0.5);
    expect(a.buyers).toBe(1);
    expect(a.revenue).toBe("5000000");
  });

  it("an empty group reads as nothing, not as zero per cent", () => {
    const a = summariseArm("OVERFLOW", []);
    expect(a.answeredPct).toBeNull();
    expect(a.firstReplyMedianS).toBeNull();
    expect(a.buyerPct).toBeNull();
  });

  it("calls a difference real only when its range leaves zero out", () => {
    const arm = (chats: number, buyers: number) => ({
      ...summariseArm("BOT", []),
      chats,
      buyers,
    });
    expect(buyerDifference(arm(140, 2), arm(420, 9))!.conclusive).toBe(false);
    expect(buyerDifference(arm(1000, 150), arm(1000, 50))!.conclusive).toBe(
      true,
    );
    expect(buyerDifference(arm(0, 0), arm(10, 1))).toBeNull();
  });

  it("reads Indonesian phone forms as WhatsApp's", () => {
    expect(normalisePhone("0812-9999-0001")).toBe("6281299990001");
    expect(normalisePhone("+62 812 9999 0001")).toBe("6281299990001");
    expect(normalisePhone("81299990001")).toBe("6281299990001");
    expect(normalisePhone("123")).toBeNull();
    expect(normalisePhone(null)).toBeNull();
  });
});
