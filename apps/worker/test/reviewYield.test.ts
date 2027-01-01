/**
 * The nightly review yields to customers (2027-01-02). From 19:00 the shop is
 * still open, so a tick in which a customer line the bot would answer is
 * waiting, or an Outbox row is due to send, runs no review call at all — the
 * next tick tries again. Run as nusantara_agent, the role the worker logs in
 * as, through the real tick.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient, truncateAll } from "@nusantara/db";
import { createLogger } from "@nusantara/logging";
import { customerWorkWaiting, tick } from "../src/loop.js";
import { ANSWERABLE_RECENT_MS } from "../src/stale.js";
import { loadWorkerConfig } from "../src/config.js";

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
const CUSTOMER = "628111000951";
const STAFF = "staff_ry";
const MIN = 60_000;

let owner: PrismaClient;
let agent: PrismaClient;
let seq = 0;

beforeAll(async () => {
  owner = new PrismaClient({ datasources: { db: { url: URL } } });
  agent = new PrismaClient({
    datasources: { db: { url: asRole("nusantara_agent") } },
  });
  await owner.$connect();
  await agent.$connect();
});

afterAll(async () => {
  await owner.chatReviewRun.deleteMany({});
  await owner.$disconnect();
  await agent.$disconnect();
});

beforeEach(async () => {
  await truncateAll(owner);
  await owner.staff.create({
    data: {
      id: STAFF,
      username: "ry-staff",
      name: "Rina",
      role: "STAFF",
      passwordHash: "x",
      active: true,
      canApprove: false,
      createdAt: new Date(),
    },
  });
  // "Run the review now" was pressed, so the review runs at any hour — and,
  // with no Anthropic credential, records a failed night: a run row is the
  // proof the review step ran at all.
  await owner.appSetting.create({
    data: {
      key: "chatbot.reviewRequest",
      value: `7|${new Date(Date.now() - MIN).toISOString()}`,
      updatedAt: new Date(),
    },
  });
});

const waiting = (ts: Date) => {
  seq += 1;
  return owner.waMessage.create({
    data: {
      waMessageId: `ry-${seq}`,
      from: CUSTOMER,
      text: "air m2 ada kak?",
      msgType: "text",
      ts,
      direction: "IN",
      status: "BARU",
      entities: {},
      answeredByAgent: false,
    },
  });
};

const queued = (nextAttemptAt: Date) =>
  owner.outbox.create({
    data: {
      kind: "WA_REPLY",
      payload: { to: CUSTOMER, body: "Halo kak" },
      status: "PENDING",
      attempts: 0,
      nextAttemptAt,
      createdAt: nextAttemptAt,
    },
  });

/** No WhatsApp credential: the send pass is dormant and a due row stays due. */
const runTick = () =>
  tick({
    db: agent,
    logger,
    config: { ...loadWorkerConfig({}), anthropic: {} },
  });

describe("the review step of a tick", () => {
  it("runs when no customer line and no send is waiting", async () => {
    await runTick();
    expect(await owner.chatReviewRun.count()).toBe(1);
  });

  it("is skipped while an Outbox row is due, and runs once it is not", async () => {
    const row = await queued(new Date(Date.now() - 1_000));
    const result = await runTick();
    expect(result.reviewed).toBe(0);
    expect(await owner.chatReviewRun.count()).toBe(0);

    // Sent, or waiting on a retry later: no longer due.
    await owner.outbox.update({
      where: { id: row.id },
      data: { nextAttemptAt: new Date(Date.now() + 10 * MIN) },
    });
    await runTick();
    expect(await owner.chatReviewRun.count()).toBe(1);
  });

  it("is skipped while a customer line the bot would answer is waiting", async () => {
    // Just now: the draft pass's settle wait leaves it BARU this tick.
    await waiting(new Date());
    await runTick();
    expect(await owner.chatReviewRun.count()).toBe(0);

    // The bot switched off for the chat: a person's line, not a reason to wait.
    await owner.waThreadMemory.create({
      data: {
        from: CUSTOMER,
        autoReply: false,
        autoReplyById: STAFF,
        summaryTurns: 0,
        clarifyCount: 0,
        updatedAt: new Date(),
      },
    });
    await runTick();
    expect(await owner.chatReviewRun.count()).toBe(1);
  });
});

describe("customerWorkWaiting", () => {
  it("is false with nothing waiting", async () => {
    expect(await customerWorkWaiting(agent)).toBe(false);
  });

  it("counts a due send, not one due later or stuck for longer than the window", async () => {
    const now = new Date();
    await queued(new Date(now.getTime() + MIN));
    expect(await customerWorkWaiting(agent, now)).toBe(false);
    await queued(new Date(now.getTime() - ANSWERABLE_RECENT_MS - MIN));
    expect(await customerWorkWaiting(agent, now)).toBe(false);
    await queued(new Date(now.getTime() - 5_000));
    expect(await customerWorkWaiting(agent, now)).toBe(true);
  });

  it("counts a recent answerable line, not one left longer than the window", async () => {
    const now = new Date();
    await waiting(new Date(now.getTime() - ANSWERABLE_RECENT_MS - MIN));
    expect(await customerWorkWaiting(agent, now)).toBe(false);
    await waiting(new Date(now.getTime() - MIN));
    expect(await customerWorkWaiting(agent, now)).toBe(true);
  });

  it("does not count a line in a chat the bot is switched off for", async () => {
    const now = new Date();
    await waiting(new Date(now.getTime() - MIN));
    await owner.waThreadMemory.create({
      data: {
        from: CUSTOMER,
        autoReply: false,
        autoReplyById: STAFF,
        summaryTurns: 0,
        clarifyCount: 0,
        updatedAt: now,
      },
    });
    expect(await customerWorkWaiting(agent, now)).toBe(false);
  });
});
