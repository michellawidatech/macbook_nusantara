/**
 * A reply staff sent from the SHOP'S PHONE holds the bot off the chat
 * (coexistence through Chakra, owner answer 2026-11-30) — the same 15
 * minutes as a reply typed in the POS. The webhook records the phone reply
 * as a SENT outbox row with `payload.source = "phone"`.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@nusantara/db";
import {
  PHONE_REPLY_BY,
  phoneRepliesSince,
  staffActiveThreads,
} from "../src/draft.js";

const URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";
const A = "628990001111";
const B = "628990002222";

let db: PrismaClient;

beforeAll(async () => {
  db = new PrismaClient({ datasources: { db: { url: URL } } });
  await db.$connect();
});
afterAll(async () => {
  await db.outbox.deleteMany({
    where: { providerMessageId: { startsWith: "wamid.HOLD." } },
  });
  await db.waThreadMemory.deleteMany({ where: { from: { in: [A, B] } } });
  await db.$disconnect();
});
beforeEach(async () => {
  await db.outbox.deleteMany({
    where: { providerMessageId: { startsWith: "wamid.HOLD." } },
  });
  await db.waThreadMemory.deleteMany({ where: { from: { in: [A, B] } } });
});

async function phoneReply(to: string, at: Date, source = "phone") {
  await db.outbox.create({
    data: {
      kind: "WA_REPLY",
      payload: { to, body: "siap kak", source },
      status: "SENT",
      attempts: 0,
      nextAttemptAt: at,
      createdAt: at,
      sentAt: at,
      providerMessageId: `wamid.HOLD.${Math.random()}`,
    },
  });
}

describe("the phone-reply hold", () => {
  const now = new Date("2026-11-30T03:00:00Z");
  const since = new Date(now.getTime() - 15 * 60_000);

  it("pauses the chat a phone reply was sent to, and no other", async () => {
    await phoneReply(A, new Date(now.getTime() - 5 * 60_000));
    const held = await staffActiveThreads(db, since);
    expect(held.get(A)).toMatchObject({ byId: PHONE_REPLY_BY });
    expect(held.has(B)).toBe(false);
  });

  it("lets go after the window, and ignores the bot's own sends", async () => {
    await phoneReply(A, new Date(now.getTime() - 20 * 60_000));
    await db.outbox.create({
      data: {
        kind: "WA_REPLY",
        payload: { to: B, body: "halo" },
        status: "SENT",
        attempts: 0,
        nextAttemptAt: now,
        createdAt: now,
        sentAt: now,
        providerMessageId: "wamid.HOLD.bot",
      },
    });
    expect(await phoneRepliesSince(db, since)).toEqual([]);
  });

  it("filters to the threads asked about", async () => {
    await phoneReply(A, now);
    await phoneReply(B, now);
    const only = await phoneRepliesSince(db, since, [B]);
    expect(only.map((r) => r.from)).toEqual([B]);
  });
});
