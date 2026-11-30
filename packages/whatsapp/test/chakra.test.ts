/**
 * Chakra mode's fetch (2026-11-30): the same Graph request, sent to Chakra's
 * Meta pass-through — origin moved, Chakra's key in place of the token.
 */

import { describe, expect, it, vi } from "vitest";
import {
  chakraFetch,
  chakraUrlFor,
  sendImage,
  sendText,
  uploadMedia,
} from "../src/index.js";

const PLUGIN = "0b7d6f0e-3f4a-4c55-9a1e-2d3c4b5a6f70";
const CREDS = {
  whatsappToken: "chakra",
  phoneNumberId: "1200651716467039",
  graphVersion: "v22.0",
};
const TARGET = { pluginId: PLUGIN, apiKey: "chakra-key-123" };

describe("chakraUrlFor", () => {
  it("moves the two Graph calls under the plugin and nothing else", () => {
    expect(
      chakraUrlFor(
        "https://graph.facebook.com/v22.0/1200651716467039/messages",
        PLUGIN,
      ),
    ).toBe(
      `https://api.chakrahq.com/v1/ext/plugin/whatsapp/${PLUGIN}/api/v22.0/1200651716467039/messages`,
    );
    expect(
      chakraUrlFor("https://graph.facebook.com/v22.0/x/media", PLUGIN),
    ).toBe(
      `https://api.chakrahq.com/v1/ext/plugin/whatsapp/${PLUGIN}/api/v22.0/x/media`,
    );
    expect(
      chakraUrlFor("https://graph.facebook.com/v22.0/x/phone_numbers", PLUGIN),
    ).toBeNull();
    expect(chakraUrlFor("https://example.com/v22.0/x/messages", PLUGIN)).toBe(
      null,
    );
  });

  it("refuses a plugin id that would bend the path", () => {
    expect(
      chakraUrlFor("https://graph.facebook.com/v22.0/x/messages", "../admin"),
    ).toBeNull();
  });
});

describe("chakraFetch", () => {
  it("sends sendText's exact body with Chakra's key and not the placeholder", async () => {
    const base = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response(JSON.stringify({ messages: [{ id: "wamid.X" }] }), {
          status: 200,
        }),
    );
    const result = await sendText({
      credentials: CREDS,
      to: "6281234567890",
      body: "Halo kak",
      fetchImpl: chakraFetch(TARGET, base as unknown as typeof fetch),
    });
    expect(result).toEqual({ waMessageId: "wamid.X", simulated: false });
    const [url, init] = base.mock.calls[0]!;
    expect(url).toBe(
      `https://api.chakrahq.com/v1/ext/plugin/whatsapp/${PLUGIN}/api/v22.0/1200651716467039/messages`,
    );
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer chakra-key-123");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      messaging_product: "whatsapp",
      to: "6281234567890",
      type: "text",
      text: { body: "Halo kak" },
    });
  });

  it("uploads a photo through Chakra's public upload and sends it as a link", async () => {
    const LINK = "https://cdn.chakrahq.com/media/abc.jpg";
    const base = vi.fn(
      async (url: string | URL | Request, _init?: RequestInit) =>
        String(url).endsWith("/upload-public-media")
          ? new Response(JSON.stringify({ _data: { publicMediaUrl: LINK } }), {
              status: 200,
            })
          : new Response(JSON.stringify({ messages: [{ id: "wamid.IMG" }] }), {
              status: 200,
            }),
    );
    const f = chakraFetch(TARGET, base as unknown as typeof fetch);
    const up = await uploadMedia({
      credentials: CREDS,
      data: new Uint8Array([1, 2, 3]),
      contentType: "image/png",
      fetchImpl: f,
    });
    const [upUrl, upInit] = base.mock.calls[0]!;
    expect(upUrl).toBe(
      `https://api.chakrahq.com/v1/ext/plugin/whatsapp/${PLUGIN}/upload-public-media`,
    );
    expect(new Headers(upInit?.headers).get("authorization")).toBe(
      "Bearer chakra-key-123",
    );
    const form = upInit?.body as FormData;
    expect(form.get("filename")).toBe("photo.png");
    expect(form.get("file")).toBeInstanceOf(Blob);

    const sent = await sendImage({
      credentials: CREDS,
      to: "6281234567890",
      mediaId: up.mediaId!,
      caption: "Air M2 grade A",
      fetchImpl: f,
    });
    expect(sent.waMessageId).toBe("wamid.IMG");
    const [sendUrl, sendInit] = base.mock.calls[1]!;
    expect(String(sendUrl)).toMatch(/\/messages$/);
    expect(JSON.parse(String(sendInit?.body)).image).toEqual({
      link: LINK,
      caption: "Air M2 grade A",
    });
  });

  it("reports a failed public upload the way Graph reports one", async () => {
    const base = vi.fn(async () => new Response("nope", { status: 403 }));
    await expect(
      uploadMedia({
        credentials: CREDS,
        data: new Uint8Array([1]),
        contentType: "image/jpeg",
        fetchImpl: chakraFetch(TARGET, base as unknown as typeof fetch),
      }),
    ).rejects.toThrow(/Chakra public upload failed: HTTP 403/);
  });

  it("leaves an ordinary media id alone", async () => {
    const base = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response(JSON.stringify({ messages: [{ id: "wamid.X" }] }), {
          status: 200,
        }),
    );
    await sendImage({
      credentials: CREDS,
      to: "6281234567890",
      mediaId: "1234567890",
      fetchImpl: chakraFetch(TARGET, base as unknown as typeof fetch),
    });
    expect(JSON.parse(String(base.mock.calls[0]![1]?.body)).image).toEqual({
      id: "1234567890",
    });
  });

  it("never treats an accepted send as failed, whatever shape Chakra answers in", async () => {
    // The 2026-11-30 incident: a 2xx without Meta's messages[0].id was
    // retried six times — six copies to one customer.
    const shapes: Array<[unknown, string | RegExp]> = [
      // Chakra's documented shape (apidocs api-22547477).
      [{ _data: { whatsappMessageId: "wamid.CHAKRA" } }, "wamid.CHAKRA"],
      [{ _data: { messages: [{ id: "wamid.A" }] } }, "wamid.A"],
      [{ data: { messages: [{ id: "wamid.B" }] } }, "wamid.B"],
      [{ _data: { messageId: "wamid.C" } }, "wamid.C"],
      [{ messages: [{ id: "wamid.D" }] }, "wamid.D"],
      [{ _data: { status: "accepted" } }, /^chakra-unconfirmed:/],
      ["not json at all", /^chakra-unconfirmed:/],
    ];
    for (const [body, want] of shapes) {
      const base = vi.fn(
        async (_url: string | URL | Request, _init?: RequestInit) =>
          new Response(typeof body === "string" ? body : JSON.stringify(body), {
            status: 200,
          }),
      );
      const r = await sendText({
        credentials: CREDS,
        to: "6281234567890",
        body: "Halo kak",
        fetchImpl: chakraFetch(TARGET, base as unknown as typeof fetch),
      });
      expect(r.waMessageId).toMatch(want);
      expect(base).toHaveBeenCalledTimes(1);
    }
  });

  it("still reports a refused send, so it is retried with its reason", async () => {
    const base = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response(
          JSON.stringify({ error: { message: "bad token", code: 190 } }),
          { status: 401 },
        ),
    );
    await expect(
      sendText({
        credentials: CREDS,
        to: "6281234567890",
        body: "Halo kak",
        fetchImpl: chakraFetch(TARGET, base as unknown as typeof fetch),
      }),
    ).rejects.toThrow(/bad token|401/);
  });

  it("refuses any other URL rather than letting it reach the network", async () => {
    const base = vi.fn();
    await expect(
      chakraFetch(
        TARGET,
        base as unknown as typeof fetch,
      )("https://graph.facebook.com/v22.0/me"),
    ).rejects.toThrow(/refusing/);
    expect(base).not.toHaveBeenCalled();
  });
});
