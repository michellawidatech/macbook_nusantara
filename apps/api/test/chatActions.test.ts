/**
 * The chatbot's switches, action items and customer profile, over HTTP
 * (owner ask 2026-09-29).
 */
import { Writable } from "node:stream";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@nusantara/db";
import { createLogger } from "@nusantara/logging";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { hashPassword } from "../src/auth/credentials.js";
import { grantAccess } from "./access.js";

const URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";
const PASSWORD = "rahasia-sekali";
const PHONE = "628980093001";
const config = loadConfig({ NODE_ENV: "test", SESSION_COOKIE_INSECURE: "1" });
const sink = new Writable({ write: (_c, _e, cb) => cb() });

let db: PrismaClient;
let app: Express;
let staffCookie: string;
let ownerCookie: string;

async function login(username: string, role: "OWNER" | "STAFF") {
  const row = await db.staff.upsert({
    where: { username },
    update: { passwordHash: await hashPassword(PASSWORD), active: true, role },
    create: {
      username,
      name: username,
      role,
      passwordHash: await hashPassword(PASSWORD),
      active: true,
      canApprove: false,
      createdAt: new Date(),
    },
  });
  // The owner is a superadmin of Gading Serpong, everybody else its admin.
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

beforeAll(async () => {
  db = new PrismaClient({ datasourceUrl: URL });
  await db.$connect();
  app = createApp({
    db,
    config,
    logger: createLogger({ app: "api", env: "test", destination: sink }),
  });
  staffCookie = await login("chat-actions-staff", "STAFF");
  ownerCookie = await login("chat-actions-owner", "OWNER");
});

afterAll(async () => {
  await db.appSetting.deleteMany({
    where: { key: { startsWith: "chatbot." } },
  });
  await db.$disconnect();
});

beforeEach(async () => {
  await db.outbox.deleteMany({});
  await db.waThreadMemory.deleteMany({});
  await db.chatAction.deleteMany({});
  await db.customerProfileFact.deleteMany({});
  await db.customerProfile.deleteMany({});
  // AgentRun points at the message it answered (chatbot v2).
  await db.agentRunStep.deleteMany({});
  await db.agentRun.deleteMany({});
  // Chunks first: their message links are RESTRICT (20261022120000).
  // Review flags point at messages too (RESTRICT, 20261118120000).
  await db.chatReviewFlag.deleteMany({});
  await db.chatReviewThread.deleteMany({});
  await db.chatMemoryChunk.deleteMany({});
  await db.waMessage.deleteMany({});
  await db.appSetting.deleteMany({
    where: { key: { startsWith: "chatbot." } },
  });
});

async function handedOver(text: string) {
  const m = await db.waMessage.create({
    data: {
      waMessageId: `wamid.CA.${Math.random()}`,
      from: PHONE,
      text,
      msgType: "text",
      ts: new Date(),
      direction: "IN",
      status: "PERLU_STAF",
      intent: "staf:negotiation",
      entities: {},
      answeredByAgent: false,
    },
  });
  const now = new Date();
  const a = await db.chatAction.create({
    data: {
      from: PHONE,
      kind: "NEGOTIATION",
      topic: "negotiation",
      summary: "Nego Air M1",
      customerText: text,
      askPrice: 7_000_000n,
      listPrice: 7_500_000n,
      messageId: m.id,
      createdAt: now,
      updatedAt: now,
    },
  });
  return { message: m, action: a };
}

describe("the chatbot's switches", () => {
  it("read the POS as the source of truth until somebody presses one (2026-10-27)", async () => {
    const res = await request(app)
      .get("/api/chat/capabilities")
      .set("Cookie", staffCookie);
    expect(res.status).toBe(200);
    // Everything on: a bot booking is a visit that holds nothing, so
    // bookings no longer wait for the owner's switch (2026-10-27).
    expect(res.body.set).toEqual({
      stock: true,
      price: true,
      reserve: true,
      photos: true,
    });
  });

  it("are the owner's to change", async () => {
    const res = await request(app)
      .put("/api/chat/capabilities")
      .set("Cookie", staffCookie)
      .send({ stock: true });
    expect(res.status).toBe(403);
  });

  it("save one switch at a time, and report what that allows", async () => {
    const res = await request(app)
      .put("/api/chat/capabilities")
      .set("Cookie", ownerCookie)
      .send({ stock: false });
    expect(res.status).toBe(200);
    // Price is still on as set, and allows nothing while Stock is off.
    expect(res.body.set).toMatchObject({ stock: false, price: true });
    expect(res.body.effective.price).toBe(false);

    const on = await request(app)
      .put("/api/chat/capabilities")
      .set("Cookie", ownerCookie)
      .send({ stock: true });
    expect(on.body.effective).toMatchObject({ stock: true, price: true });
  });

  it("refuses a switch that does not exist", async () => {
    const res = await request(app)
      .put("/api/chat/capabilities")
      .set("Cookie", ownerCookie)
      .send({ payments: true });
    expect(res.status).toBe(400);
  });
});

describe("the staff alert numbers (2026-10-28)", () => {
  it("are read by staff, changed by the owner, stored as wa_ids", async () => {
    await request(app)
      .put("/api/chat/notify-numbers")
      .set("Cookie", staffCookie)
      .send({ numbers: ["08123456789"] })
      .expect(403);
    const res = await request(app)
      .put("/api/chat/notify-numbers")
      .set("Cookie", ownerCookie)
      .send({ numbers: ["0812-3456-789", "+62 812 3456 789"] })
      .expect(200);
    expect(res.body.numbers).toEqual(["628123456789"]);
    const read = await request(app)
      .get("/api/chat/notify-numbers")
      .set("Cookie", staffCookie)
      .expect(200);
    expect(read.body.numbers).toEqual(["628123456789"]);
    await request(app)
      .put("/api/chat/notify-numbers")
      .set("Cookie", ownerCookie)
      .send({ numbers: ["ersen"] })
      .expect(400);
  });
});

describe("Chatbot → Settings (2026-10-28)", () => {
  it("keeps a name beside each number", async () => {
    const res = await request(app)
      .put("/api/chat/notify-numbers")
      .set("Cookie", ownerCookie)
      .send({
        entries: [
          { number: "0812-3456-789", name: "Dina" },
          { number: "628111000999", name: "" },
        ],
      })
      .expect(200);
    expect(res.body.entries).toEqual([
      { waId: "628123456789", name: "Dina" },
      { waId: "628111000999", name: "" },
    ]);
    expect(res.body.numbers).toEqual(["628123456789", "628111000999"]);
  });

  it("sets the model from the list only, and the owner alone", async () => {
    await request(app)
      .put("/api/chat/model")
      .set("Cookie", staffCookie)
      .send({ model: "claude-haiku-4-5" })
      .expect(403);
    await request(app)
      .put("/api/chat/model")
      .set("Cookie", ownerCookie)
      .send({ model: "gpt-9" })
      .expect(400);
    const res = await request(app)
      .put("/api/chat/model")
      .set("Cookie", ownerCookie)
      .send({ model: "claude-haiku-4-5" })
      .expect(200);
    expect(res.body.model).toBe("claude-haiku-4-5");
    const read = await request(app)
      .get("/api/chat/model")
      .set("Cookie", staffCookie)
      .expect(200);
    expect(read.body.model).toBe("claude-haiku-4-5");
    expect(read.body.models.map((m: { id: string }) => m.id)).toContain(
      "claude-sonnet-5-5",
    );
  });

  it("deletes a prompt nobody uses, never the one in use", async () => {
    const make = async (name: string) =>
      (
        await request(app)
          .post("/api/chat/personas")
          .set("Cookie", ownerCookie)
          .send({
            name: `${name} ${Math.random().toString(36).slice(2, 8)}`,
            prompt: `Kamu admin ${name}.`,
          })
          .expect(201)
      ).body.persona.id as string;
    const used = await make("Dipakai");
    const spare = await make("Cadangan");
    await request(app)
      .post(`/api/chat/personas/${used}/activate`)
      .set("Cookie", ownerCookie)
      .expect(200);
    await request(app)
      .delete(`/api/chat/personas/${used}`)
      .set("Cookie", ownerCookie)
      .expect(409);
    await request(app)
      .delete(`/api/chat/personas/${spare}`)
      .set("Cookie", staffCookie)
      .expect(403);
    await request(app)
      .delete(`/api/chat/personas/${spare}`)
      .set("Cookie", ownerCookie)
      .expect(200);
    expect(await db.persona.count({ where: { id: spare } })).toBe(0);
  });

  it("reports usage for 7 and 30 days", async () => {
    const res = await request(app)
      .get("/api/chat/usage")
      .set("Cookie", staffCookie)
      .expect(200);
    expect(res.body.windows.map((w: { days: number }) => w.days)).toEqual([
      7, 30,
    ]);
    expect(res.body.windows[0]).toMatchObject({ replies: 0, costUsd: 0 });
  });
});

describe("the chats waiting for a person (2026-10-28)", () => {
  it("counts a hand-over not dealt with and names the oldest", async () => {
    const at = (ago: number) => new Date(Date.now() - ago);
    for (const [id, from, status, ago] of [
      ["wamid.W1", "628111000001", "PERLU_STAF", 600_000],
      ["wamid.W2", "628111000002", "PERLU_STAF", 60_000],
      ["wamid.W3", "628111000003", "DIJAWAB_AGEN", 900_000],
    ] as const)
      await db.waMessage.create({
        data: {
          waMessageId: id,
          from,
          text: "mau chat sama admin",
          msgType: "text",
          ts: at(ago),
          direction: "IN",
          status,
          entities: {},
          answeredByAgent: false,
        },
      });
    const res = await request(app)
      .get("/api/inbox/waiting")
      .set("Cookie", staffCookie)
      .expect(200);
    expect(res.body).toEqual({ count: 2, oldest: "628111000001" });
  });

  // Owner, 2026-12-04: "only display the notif if it has not been answered by
  // human / from phone". A person's reply after the customer's last message
  // ends the wait, whichever the bot's flag still says.
  const waiting = async () =>
    (
      await request(app)
        .get("/api/inbox/waiting")
        .set("Cookie", staffCookie)
        .expect(200)
    ).body as { count: number; oldest: string | null };
  const handOver = (id: string, from: string, ts: Date, extra = {}) =>
    db.waMessage.create({
      data: {
        waMessageId: id,
        from,
        text: "mau chat sama admin",
        msgType: "text",
        ts,
        direction: "IN",
        status: "PERLU_STAF",
        entities: {},
        answeredByAgent: false,
        ...extra,
      },
    });
  const phoneReply = (to: string, sentAt: Date) =>
    db.outbox.create({
      data: {
        id: `ob_${Math.random()}`,
        kind: "WA_REPLY",
        payload: { to, body: "siap kak", source: "phone", echoType: "text" },
        status: "SENT",
        attempts: 0,
        nextAttemptAt: sentAt,
        createdAt: sentAt,
        sentAt,
      },
    });

  it("does not count a chat a colleague answered from the shop's phone", async () => {
    const t = Date.now() - 600_000;
    await handOver("wamid.P1", "628111000011", new Date(t));
    await phoneReply("628111000011", new Date(t + 7_000));
    expect(await waiting()).toEqual({ count: 0, oldest: null });
  });

  it("does not count a chat a colleague answered in the POS", async () => {
    const staff = await db.staff.findUniqueOrThrow({
      where: { username: "chat-actions-staff" },
    });
    await handOver("wamid.P2", "628111000012", new Date(Date.now() - 600_000), {
      answeredById: staff.id,
      answeredAt: new Date(Date.now() - 500_000),
      replyText: "Halo kak, unit tahun berapa?",
    });
    expect(await waiting()).toEqual({ count: 0, oldest: null });
  });

  it("counts it again when the customer writes after the reply", async () => {
    const t = Date.now() - 600_000;
    await handOver("wamid.P3", "628111000013", new Date(t));
    await phoneReply("628111000013", new Date(t + 7_000));
    await handOver("wamid.P4", "628111000013", new Date(t + 60_000));
    expect(await waiting()).toEqual({ count: 1, oldest: "628111000013" });
  });

  it("still counts a chat whose only reply is the bot's holding line", async () => {
    const t = Date.now() - 600_000;
    await handOver("wamid.P5", "628111000014", new Date(t));
    await db.outbox.create({
      data: {
        id: "ob_bot",
        kind: "WA_REPLY",
        payload: {
          to: "628111000014",
          body: "Sebentar ya kak",
          inReplyTo: "x",
        },
        status: "SENT",
        attempts: 0,
        nextAttemptAt: new Date(t + 5_000),
        createdAt: new Date(t + 5_000),
        sentAt: new Date(t + 5_000),
      },
    });
    expect(await waiting()).toEqual({ count: 1, oldest: "628111000014" });
  });
});

describe("the tester numbers", () => {
  it("start empty, and staff may read them", async () => {
    const res = await request(app)
      .get("/api/chat/testers")
      .set("Cookie", staffCookie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ numbers: [], entries: [] });
  });

  it("are the owner's to change", async () => {
    const res = await request(app)
      .put("/api/chat/testers")
      .set("Cookie", staffCookie)
      .send({ numbers: ["08980092978"] });
    expect(res.status).toBe(403);
  });

  it("are stored as wa_ids however they were typed, once each", async () => {
    const res = await request(app)
      .put("/api/chat/testers")
      .set("Cookie", ownerCookie)
      .send({ numbers: ["0898-0092-978", "+62 898 0092 978", "628111000888"] });
    expect(res.status).toBe(200);
    expect(res.body.numbers).toEqual(["628980092978", "628111000888"]);

    const read = await request(app)
      .get("/api/chat/testers")
      .set("Cookie", staffCookie);
    expect(read.body.numbers).toEqual(["628980092978", "628111000888"]);
  });

  it("refuse an entry that is not a number, rather than dropping it", async () => {
    const res = await request(app)
      .put("/api/chat/testers")
      .set("Cookie", ownerCookie)
      .send({ numbers: ["08980092978", "ersen"] });
    expect(res.status).toBe(400);
  });

  it("mark the message a conversation started over at", async () => {
    const at = new Date();
    await db.waMessage.create({
      data: {
        waMessageId: "wamid.CA.reset",
        from: PHONE,
        text: "/new",
        msgType: "text",
        ts: at,
        direction: "IN",
        status: "DIJAWAB_AGEN",
        intent: "sistem:reset",
        entities: {},
        answeredByAgent: true,
        answeredAt: at,
        replyText: "Chat baru dimulai",
      },
    });
    const res = await request(app)
      .get(`/api/inbox/${PHONE}`)
      .set("Cookie", staffCookie);
    expect(res.status).toBe(200);
    expect(res.body.messages.map((m: { reset: boolean }) => m.reset)).toEqual([
      true,
    ]);
  });
});

describe("action items on a conversation", () => {
  it("are listed with the figures a colleague needs, money as strings", async () => {
    await handedOver("kalau 7jt boleh kak?");
    const res = await request(app)
      .get(`/api/inbox/${PHONE}`)
      .set("Cookie", staffCookie);
    expect(res.status).toBe(200);
    expect(res.body.actions).toHaveLength(1);
    expect(res.body.actions[0]).toMatchObject({
      kind: "NEGOTIATION",
      status: "OPEN",
      summary: "Nego Air M1",
      askPrice: "7000000",
      listPrice: "7500000",
    });

    const list = await request(app)
      .get("/api/inbox")
      .set("Cookie", staffCookie);
    expect(list.body.threads[0].openActions).toEqual(["NEGOTIATION"]);
    // And their topics, which /chat files the chat under (2026-11-16).
    expect(list.body.threads[0].openTopics).toEqual(["negotiation"]);
  });

  it("answer a negotiation with the price and the sentence, in one go", async () => {
    const { action } = await handedOver("kalau 7jt boleh kak?");
    const res = await request(app)
      .post(`/api/inbox/${PHONE}/actions/${action.id}/offer`)
      .set("Cookie", staffCookie)
      .send({ price: "7200000", text: "Bisa di Rp7.200.000 ya kak 😊" });
    expect(res.status).toBe(201);

    const done = await db.chatAction.findUniqueOrThrow({
      where: { id: action.id },
    });
    expect(done).toMatchObject({ status: "DONE", staffPrice: 7_200_000n });
    expect(done.resolvedById).not.toBeNull();
    // The hold lifts: nothing is waiting on a person any more.
    expect(
      await db.waMessage.count({
        where: { from: PHONE, status: "PERLU_STAF" },
      }),
    ).toBe(0);
    const out = await db.outbox.findFirstOrThrow();
    expect((out.payload as { body: string }).body).toBe(
      "Bisa di Rp7.200.000 ya kak 😊",
    );
  });

  it("refuses to answer the same negotiation twice", async () => {
    const { action } = await handedOver("7jt ya");
    const send = () =>
      request(app)
        .post(`/api/inbox/${PHONE}/actions/${action.id}/offer`)
        .set("Cookie", staffCookie)
        .send({ price: "7200000", text: "Bisa 7,2 ya kak" });
    expect((await send()).status).toBe(201);
    expect((await send()).status).toBe(409);
  });

  it("rejects a price that is not whole rupiah", async () => {
    const { action } = await handedOver("7jt ya");
    const res = await request(app)
      .post(`/api/inbox/${PHONE}/actions/${action.id}/offer`)
      .set("Cookie", staffCookie)
      .send({ price: "7.2jt", text: "x" });
    expect(res.status).toBe(400);
  });

  it("closes as done without sending anything", async () => {
    const { action } = await handedOver("7jt ya");
    const res = await request(app)
      .post(`/api/inbox/${PHONE}/actions/${action.id}/done`)
      .set("Cookie", staffCookie);
    expect(res.status).toBe(200);
    expect(await db.outbox.count()).toBe(0);
    expect(
      (await db.chatAction.findUniqueOrThrow({ where: { id: action.id } }))
        .status,
    ).toBe("DONE");
  });

  it("all close when the thread is marked handled", async () => {
    await handedOver("7jt ya");
    await request(app)
      .post(`/api/inbox/${PHONE}/handled`)
      .set("Cookie", staffCookie);
    expect(await db.chatAction.count({ where: { status: "OPEN" } })).toBe(0);
  });

  it("close when a colleague answers in the chat, and only that chat's", async () => {
    // 2026-10-15: the task dialog and its Mark done are gone; the answer is
    // what settles the hand-over.
    const { action } = await handedOver("7jt ya");
    const now = new Date();
    const elsewhere = await db.chatAction.create({
      data: {
        from: "628980093999",
        kind: "PRICE",
        topic: "price",
        summary: "Harga Air M2",
        createdAt: now,
        updatedAt: now,
      },
    });
    const res = await request(app)
      .post(`/api/inbox/${PHONE}/reply`)
      .set("Cookie", staffCookie)
      .send({ text: "Bisa kak, 7,2 ya" });
    expect(res.status).toBe(201);
    const closed = await db.chatAction.findUniqueOrThrow({
      where: { id: action.id },
    });
    expect(closed.status).toBe("DONE");
    expect(closed.resolvedById).not.toBeNull();
    expect(
      (await db.chatAction.findUniqueOrThrow({ where: { id: elsewhere.id } }))
        .status,
    ).toBe("OPEN");
  });
});

describe("the customer profile", () => {
  it("shows what the customer told the bot", async () => {
    await handedOver("halo");
    await db.customerProfile.create({
      data: {
        from: PHONE,
        name: "Budi",
        useCase: "editing video",
        budget: 15_000_000n,
        updatedAt: new Date(),
      },
    });
    const res = await request(app)
      .get(`/api/inbox/${PHONE}`)
      .set("Cookie", staffCookie);
    // A budget saved before the range existed reads as a range of one.
    expect(res.body.profile).toMatchObject({
      name: "Budi",
      useCase: "editing video",
      budgetMin: "15000000",
      budgetMax: "15000000",
      facts: [],
    });
  });
});
