/**
 * Chakra's pass-through (2026-11-30): Meta's own payload, signed by Chakra,
 * and the coexistence echoes of replies staff type on the shop's phone.
 * Against a real database, owning its own ids (see app.test.ts for why no
 * global count is asserted).
 */

import { Writable } from "node:stream";
import { createHmac, randomUUID } from "node:crypto";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@nusantara/db";
import { createLogger } from "@nusantara/logging";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { extractEchoes } from "../src/echoes.js";
import { extractMessages } from "../src/persist.js";
import { verifyChakraSignature } from "../src/signature.js";

const URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";
const CHAKRA_SECRET = "chakra-team-secret";

const sink = new Writable({
  write(_c, _e, cb) {
    cb();
  },
});
const logger = createLogger({
  app: "whatsapp-webhook",
  env: "test",
  level: "fatal",
  destination: sink,
});

let db: PrismaClient;
let app: Express;
const phones: string[] = [];

/** A customer number no other test owns. */
function newPhone(): string {
  const p = `62899${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
  phones.push(p);
  return p;
}
const newId = () => `wamid.CHAKRA.${randomUUID()}`;

function messageEvent(
  id: string,
  text: string,
  from: string,
  ts = 1_760_000_000,
) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "0",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              contacts: [{ profile: { name: "Pelanggan" }, wa_id: from }],
              messages: [
                {
                  from,
                  id,
                  timestamp: String(ts),
                  type: "text",
                  text: { body: text },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

function echoEvent(id: string, to: string, text: string, ts = 1_760_000_100) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "0",
        changes: [
          {
            field: "smb_message_echoes",
            value: {
              messaging_product: "whatsapp",
              message_echoes: [
                {
                  from: "6281100000000",
                  to,
                  id,
                  timestamp: String(ts),
                  type: "text",
                  text: { body: text },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

/** POST as Chakra does: bare-hex HMAC in its own header. */
function postChakra(payload: unknown, secret = CHAKRA_SECRET) {
  const body = JSON.stringify(payload);
  return request(app)
    .post("/webhook")
    .set("Content-Type", "application/json")
    .set(
      "X-Chakra-Signature-256",
      createHmac("sha256", secret).update(body).digest("hex"),
    )
    .send(body);
}

async function waitFor<T>(
  check: () => Promise<T>,
  timeoutMs = 8_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await check();
    if (v || Date.now() > deadline) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
}

beforeAll(async () => {
  db = new PrismaClient({ datasourceUrl: URL });
  await db.$connect();
  // Chakra only: no Meta APP_SECRET at all, which is how the shop runs it.
  app = createApp({
    config: loadConfig({ CHAKRA_WEBHOOK_SECRET: CHAKRA_SECRET }),
    db,
    logger,
  });
});

afterAll(async () => {
  await db.outbox.deleteMany({
    where: { providerMessageId: { startsWith: "wamid.CHAKRA." } },
  });
  await db.waMessage.deleteMany({
    where: { waMessageId: { startsWith: "wamid.CHAKRA." } },
  });
  await db.$disconnect();
});

describe("verifyChakraSignature", () => {
  const raw = Buffer.from('{"a":1}');
  const hex = createHmac("sha256", "k").update(raw).digest("hex");
  it("takes bare hex, and a sha256= prefix too", () => {
    expect(verifyChakraSignature(raw, hex, "k")).toBe(true);
    expect(verifyChakraSignature(raw, `sha256=${hex}`, "k")).toBe(true);
  });
  it("refuses a wrong key, a missing header and an empty key", () => {
    expect(verifyChakraSignature(raw, hex, "other")).toBe(false);
    expect(verifyChakraSignature(raw, undefined, "k")).toBe(false);
    expect(verifyChakraSignature(raw, hex, "")).toBe(false);
  });
});

describe("extractEchoes", () => {
  it("reads a phone reply and ignores ordinary messages", () => {
    const [e] = extractEchoes(echoEvent("wamid.E", "628111", "siap kak"));
    expect(e).toMatchObject({
      id: "wamid.E",
      to: "628111",
      body: "siap kak",
      type: "text",
    });
    expect(extractEchoes(messageEvent("wamid.M", "halo", "628111"))).toEqual(
      [],
    );
  });
});

describe("extractMessages and the coexistence history sync", () => {
  it("never reads a history or echo change as a customer message", () => {
    const live = messageEvent("wamid.LIVE", "halo", "628111");
    const history = {
      object: "whatsapp_business_account",
      entry: [
        {
          id: "0",
          changes: [
            {
              field: "history",
              value: {
                messaging_product: "whatsapp",
                // Even shaped like a live delivery, it is the past.
                messages: [
                  {
                    from: "628111",
                    id: "wamid.OLD",
                    timestamp: "1700000000",
                    type: "text",
                    text: { body: "lama" },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    expect(extractMessages(live).map((m) => m.waMessageId)).toEqual([
      "wamid.LIVE",
    ]);
    expect(extractMessages(history)).toEqual([]);
    expect(extractMessages(echoEvent("wamid.E2", "628111", "siap"))).toEqual(
      [],
    );
  });
});

describe("POST /webhook through Chakra", () => {
  it("accepts Chakra's signature and stores the customer's message", async () => {
    const id = newId();
    const res = await postChakra(messageEvent(id, "ada air m2?", newPhone()));
    expect(res.status).toBe(200);
    const row = await waitFor(() =>
      db.waMessage.findUnique({ where: { waMessageId: id } }),
    );
    expect(row).toMatchObject({ status: "BARU", direction: "IN" });
  });

  it("refuses a delivery signed with the wrong secret", async () => {
    const id = newId();
    const res = await postChakra(messageEvent(id, "halo", newPhone()), "wrong");
    expect(res.status).toBe(401);
    await new Promise((r) => setTimeout(r, 200));
    expect(
      await db.waMessage.findUnique({ where: { waMessageId: id } }),
    ).toBeNull();
  });

  it("records a phone reply as sent, answers what waited, and closes the tasks", async () => {
    const phone = newPhone();
    const inId = newId();
    await postChakra(messageEvent(inId, "bisa nego?", phone, 1_760_000_000));
    await waitFor(() =>
      db.waMessage.findUnique({ where: { waMessageId: inId } }),
    );
    await db.waMessage.update({
      where: { waMessageId: inId },
      data: { status: "PERLU_STAF" },
    });
    const task = await db.chatAction.create({
      data: {
        from: phone,
        kind: "NEGOTIATION",
        topic: "negotiation",
        summary: "nego",
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });

    const echoId = newId();
    const res = await postChakra(
      echoEvent(echoId, phone, "bisa kak, 11jt ya", 1_760_000_100),
    );
    expect(res.status).toBe(200);

    const sent = await waitFor(() =>
      db.outbox.findFirst({ where: { providerMessageId: echoId } }),
    );
    expect(sent).toMatchObject({ status: "SENT", kind: "WA_REPLY" });
    expect(sent!.payload).toMatchObject({
      to: phone,
      body: "bisa kak, 11jt ya",
      source: "phone",
    });
    expect(sent!.sentAt?.getTime()).toBe(1_760_000_100_000);

    const answered = await db.waMessage.findUniqueOrThrow({
      where: { waMessageId: inId },
    });
    expect(answered.status).toBe("DIJAWAB_STAF");
    expect(
      (await db.chatAction.findUniqueOrThrow({ where: { id: task.id } }))
        .status,
    ).toBe("DONE");
    await db.chatAction.delete({ where: { id: task.id } });

    // A redelivery draws nothing twice.
    await postChakra(
      echoEvent(echoId, phone, "bisa kak, 11jt ya", 1_760_000_100),
    );
    await new Promise((r) => setTimeout(r, 300));
    expect(
      await db.outbox.count({ where: { providerMessageId: echoId } }),
    ).toBe(1);
  });

  it("leaves a customer message sent AFTER the phone reply waiting", async () => {
    const phone = newPhone();
    const echoId = newId();
    await postChakra(echoEvent(echoId, phone, "halo kak", 1_760_000_100));
    await waitFor(() =>
      db.outbox.findFirst({ where: { providerMessageId: echoId } }),
    );
    const later = newId();
    await postChakra(
      messageEvent(later, "oke, besok ya", phone, 1_760_000_200),
    );
    const row = await waitFor(() =>
      db.waMessage.findUnique({ where: { waMessageId: later } }),
    );
    expect(row?.status).toBe("BARU");
  });
});
