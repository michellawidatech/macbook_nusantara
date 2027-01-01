/**
 * `WHATSAPP_TRANSPORT` (owner decision 2026-10-22): the Cloud API unchanged by
 * default, or the same Graph requests sent to the Baileys gateway on loopback.
 * The send pass is the real one in both modes, against a real PostgreSQL —
 * only the fetch underneath it differs, which is the whole point.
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
import { PrismaClient, enqueueOutbox } from "@nusantara/db";
import { createLogger } from "@nusantara/logging";
import { sendPass } from "../src/send.js";
import {
  BAILEYS_TOKEN_PLACEHOLDER,
  CHAKRA_TOKEN_PLACEHOLDER,
  loadWorkerConfig,
  sendFetchFor,
} from "../src/config.js";

const URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";
const logger = createLogger({ app: "worker", env: "test", level: "fatal" });

let db: PrismaClient;

beforeAll(async () => {
  db = new PrismaClient({ datasources: { db: { url: URL } } });
  await db.$connect();
});
afterAll(async () => {
  await db.outbox.deleteMany({});
  await db.$disconnect();
});
beforeEach(async () => {
  await db.outbox.deleteMany({});
});

/** Graph's success answer, recording what it was asked. */
function recorder() {
  return vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify({ messages: [{ id: "wamid.OUT" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  );
}

async function queueReply() {
  await db.$transaction(async (tx) => {
    await enqueueOutbox(tx, {
      kind: "WA_REPLY",
      payload: { to: "628111000777", body: "ready kak" },
    });
  });
}

describe("the transport setting", () => {
  it("is the Cloud API when nobody says otherwise", () => {
    const config = loadWorkerConfig({
      WHATSAPP_TOKEN: "meta-token",
      PHONE_NUMBER_ID: "1200651716467039",
    });
    expect(config.transport).toEqual({ kind: "cloud" });
    expect(config.whatsapp.whatsappToken).toBe("meta-token");
    expect(sendFetchFor(config.transport)).toBeUndefined();
  });

  it("needs no WHATSAPP_TOKEN in Baileys mode, and never uses one left behind", () => {
    const config = loadWorkerConfig({
      WHATSAPP_TRANSPORT: "baileys",
      WA_GATEWAY_URL: "http://127.0.0.1:3002",
      WA_GATEWAY_SECRET: "gateway-secret-123",
      WHATSAPP_TOKEN: "an-old-meta-token",
    });
    expect(config.transport).toEqual({
      kind: "baileys",
      url: "http://127.0.0.1:3002",
      secret: "gateway-secret-123",
    });
    expect(config.whatsapp.whatsappToken).toBe(BAILEYS_TOKEN_PLACEHOLDER);
    expect(config.whatsapp.phoneNumberId).toBe("baileys");
  });

  it("stays Baileys — and dormant — with the gateway half-configured", () => {
    const config = loadWorkerConfig({
      WHATSAPP_TRANSPORT: "baileys",
      WA_GATEWAY_URL: "http://127.0.0.1:3002",
      WHATSAPP_TOKEN: "meta-token",
    });
    expect(config.transport.kind).toBe("baileys");
    expect(config.whatsapp.whatsappToken).toBe("");
    expect(sendFetchFor(config.transport)).toBeUndefined();
  });
});

describe("the chakra transport (2026-11-30)", () => {
  const PLUGIN = "0b7d6f0e-3f4a-4c55-9a1e-2d3c4b5a6f70";

  it("needs the plugin, the key and the real number id, and never Meta's token", () => {
    const config = loadWorkerConfig({
      WHATSAPP_TRANSPORT: "chakra",
      CHAKRA_PLUGIN_ID: PLUGIN,
      CHAKRA_API_KEY: "chakra-key-123",
      PHONE_NUMBER_ID: "1200651716467039",
      WHATSAPP_TOKEN: "an-old-meta-token",
    });
    expect(config.transport).toEqual({
      kind: "chakra",
      pluginId: PLUGIN,
      apiKey: "chakra-key-123",
    });
    expect(config.whatsapp.whatsappToken).toBe(CHAKRA_TOKEN_PLACEHOLDER);
    expect(config.whatsapp.phoneNumberId).toBe("1200651716467039");
    expect(sendFetchFor(config.transport)).toBeDefined();
  });

  it("stays chakra — and dormant — without its key", () => {
    const config = loadWorkerConfig({
      WHATSAPP_TRANSPORT: "chakra",
      CHAKRA_PLUGIN_ID: PLUGIN,
      PHONE_NUMBER_ID: "1200651716467039",
      WHATSAPP_TOKEN: "meta-token",
    });
    expect(config.transport.kind).toBe("chakra");
    expect(config.whatsapp.whatsappToken).toBe("");
    expect(sendFetchFor(config.transport)).toBeUndefined();
  });

  it("sends the outbox through Chakra's pass-through with Chakra's key", async () => {
    await queueReply();
    const config = loadWorkerConfig({
      WHATSAPP_TRANSPORT: "chakra",
      CHAKRA_PLUGIN_ID: PLUGIN,
      CHAKRA_API_KEY: "chakra-key-123",
      PHONE_NUMBER_ID: "1200651716467039",
      GRAPH_API_VERSION: "v22.0",
    });
    const chakra = recorder();
    const result = await sendPass({
      db,
      logger,
      credentials: config.whatsapp,
      maxSendsPerTick: 5,
      fetchImpl: sendFetchFor(
        config.transport,
        chakra as unknown as typeof fetch,
      )!,
    });
    expect(result).toMatchObject({ sent: 1, dormant: false });
    const [url, init] = chakra.mock.calls[0]!;
    expect(url).toBe(
      `https://api.chakrahq.com/v1/ext/plugin/whatsapp/${PLUGIN}/api/v22.0/1200651716467039/messages`,
    );
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer chakra-key-123",
    );
    const row = await db.outbox.findFirstOrThrow({});
    expect(row).toMatchObject({
      status: "SENT",
      providerMessageId: "wamid.OUT",
    });
  });
});

describe("a reply over WhatsApp's 4,096-character limit (2026-11-30)", () => {
  const PLUGIN = "0b7d6f0e-3f4a-4c55-9a1e-2d3c4b5a6f70";
  const long = Array.from(
    { length: 160 },
    (_, i) =>
      `MacBook Air M${i}\n• 8GB · 256GB: Rp 12.000.000 (tinggal 1 unit)`,
  ).join("\n\n");
  const config = () =>
    loadWorkerConfig({
      WHATSAPP_TRANSPORT: "chakra",
      CHAKRA_PLUGIN_ID: PLUGIN,
      CHAKRA_API_KEY: "chakra-key-123",
      PHONE_NUMBER_ID: "1200651716467039",
    });

  it("goes out in parts, each under the limit, and the row is SENT once", async () => {
    await db.$transaction((tx) =>
      enqueueOutbox(tx, {
        kind: "WA_REPLY",
        payload: { to: "628111000777", body: long },
      }),
    );
    const chakra = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response(
          JSON.stringify({ _data: { whatsappMessageId: "wamid.P" } }),
          {
            status: 200,
          },
        ),
    );
    const c = config();
    const r = await sendPass({
      db,
      logger,
      credentials: c.whatsapp,
      maxSendsPerTick: 5,
      fetchImpl: sendFetchFor(c.transport, chakra as unknown as typeof fetch)!,
    });
    expect(r.sent).toBe(1);
    expect(chakra.mock.calls.length).toBeGreaterThan(1);
    for (const [, init] of chakra.mock.calls) {
      const body = JSON.parse(String(init?.body)).text.body as string;
      expect([...body].length).toBeLessThanOrEqual(4000);
    }
    const rows = await db.outbox.findMany({});
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: "SENT",
      providerMessageId: "wamid.P",
    });
  });

  it("never resends a part that went: the rest is queued on its own", async () => {
    await db.$transaction((tx) =>
      enqueueOutbox(tx, {
        kind: "WA_REPLY",
        payload: { to: "628111000777", body: long },
      }),
    );
    let n = 0;
    const chakra = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) => {
        n += 1;
        return n === 1
          ? new Response(
              JSON.stringify({ _data: { whatsappMessageId: "wamid.1" } }),
              {
                status: 200,
              },
            )
          : new Response("rate limited", { status: 429 });
      },
    );
    const c = config();
    await sendPass({
      db,
      logger,
      credentials: c.whatsapp,
      maxSendsPerTick: 1,
      fetchImpl: sendFetchFor(c.transport, chakra as unknown as typeof fetch)!,
    });
    const rows = await db.outbox.findMany({ orderBy: { createdAt: "asc" } });
    expect(rows).toHaveLength(2);
    expect(rows[0]!.status).toBe("SENT");
    expect(rows[1]!.status).toBe("PENDING");
    const first = JSON.parse(String(chakra.mock.calls[0]![1]?.body)).text
      .body as string;
    const rest = (rows[1]!.payload as { body: string }).body;
    expect(rest.startsWith(first)).toBe(false);
    expect(`${first}\n\n${rest}`).toBe(long);
  });
});

describe("sendPass, per transport", () => {
  it("cloud: Graph at graph.facebook.com with the bearer token", async () => {
    await queueReply();
    const config = loadWorkerConfig({
      WHATSAPP_TOKEN: "meta-token",
      PHONE_NUMBER_ID: "1200651716467039",
    });
    const graph = recorder();
    const result = await sendPass({
      db,
      logger,
      credentials: config.whatsapp,
      maxSendsPerTick: 5,
      fetchImpl: graph as unknown as typeof fetch,
    });
    expect(result.sent).toBe(1);
    const [url, init] = graph.mock.calls[0]!;
    expect(url).toBe(
      "https://graph.facebook.com/v25.0/1200651716467039/messages",
    );
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer meta-token",
    );
  });

  it("baileys: the same body to the gateway, with its secret and no token", async () => {
    await queueReply();
    const config = loadWorkerConfig({
      WHATSAPP_TRANSPORT: "baileys",
      WA_GATEWAY_URL: "http://127.0.0.1:3002",
      WA_GATEWAY_SECRET: "gateway-secret-123",
    });
    const gateway = recorder();
    const result = await sendPass({
      db,
      logger,
      credentials: config.whatsapp,
      maxSendsPerTick: 5,
      fetchImpl: sendFetchFor(
        config.transport,
        gateway as unknown as typeof fetch,
      )!,
    });
    expect(result).toMatchObject({ sent: 1, dormant: false });
    const [url, init] = gateway.mock.calls[0]!;
    expect(url).toBe("http://127.0.0.1:3002/graph/v25.0/baileys/messages");
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBeNull();
    expect(headers.get("x-wa-gateway-secret")).toBe("gateway-secret-123");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      to: "628111000777",
      type: "text",
      text: { body: "ready kak" },
    });
    const row = await db.outbox.findFirstOrThrow({});
    expect(row.status).toBe("SENT");
  });

  it("baileys, half-configured: the queue is left alone", async () => {
    await queueReply();
    const config = loadWorkerConfig({
      WHATSAPP_TRANSPORT: "baileys",
      WA_GATEWAY_URL: "http://127.0.0.1:3002",
    });
    const result = await sendPass({
      db,
      logger,
      credentials: config.whatsapp,
      maxSendsPerTick: 5,
    });
    expect(result.dormant).toBe(true);
    expect((await db.outbox.findFirstOrThrow({})).attempts).toBe(0);
  });
});
