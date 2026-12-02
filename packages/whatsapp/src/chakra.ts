/**
 * The Graph client, pointed at Chakra Chat's Meta pass-through (owner
 * decision 2026-11-30, docs/whatsapp-chakra.md).
 *
 * Chakra (chakrahq.com) is a Meta Business Partner: the shop's number is on
 * the official Cloud API through Chakra, in COEXISTENCE with the WhatsApp
 * Business app on the shop's phone. Chakra holds Meta's token; we hold a
 * Chakra API key. Its pass-through takes Meta's exact request at its own
 * address:
 *
 *   graph.facebook.com/{v}/{phone-number-id}/messages
 *   → api.chakrahq.com/v1/ext/plugin/whatsapp/{pluginId}/api/{v}/{phone-number-id}/messages
 *
 * So this is the same seam as `gatewayFetch` (Baileys): the send code, the
 * outbox's retries and the 24-hour rule are not forked — only the origin and
 * the bearer token change.
 *
 * ## Photos: Chakra's public upload, then a link
 *
 * Meta's `/media` upload does NOT pass through (Chakra support, 2026-11-30:
 * use `upload-public-media`). So a `/media` call is answered here: the file
 * goes to Chakra's
 * `/v1/ext/plugin/whatsapp/{pluginId}/upload-public-media`, which returns a
 * public URL, and the client is handed `chakra-link:<url>` as its "media id".
 * When `sendImage` then sends `image: { id: "chakra-link:…" }`, the body is
 * rewritten to `image: { link: <url> }`, which Meta fetches. Anyone holding
 * that URL can open the photo — it is a unit photo the customer is being
 * sent anyway.
 *
 * Any other URL is REFUSED, for `gatewayFetch`'s reason: nothing else should
 * reach this function, and a bug must not quietly reach the network.
 */

export const CHAKRA_ORIGIN = "https://api.chakrahq.com";

/** The "media id" a Chakra public upload stands in as. */
export const CHAKRA_LINK_PREFIX = "chakra-link:";

const GRAPH =
  /^https:\/\/graph\.facebook\.com\/([A-Za-z0-9.]+)\/([A-Za-z0-9_-]+)\/(messages|media)$/;

export interface ChakraTarget {
  /** The WhatsApp Setup plugin's id (⋯ → Copy Plugin Id), a UUID. */
  readonly pluginId: string;
  /** A Chakra API key's access token (Admin → API keys). */
  readonly apiKey: string;
  /** Tests only: where Chakra is. */
  readonly origin?: string;
}

/** The Chakra URL a Graph URL becomes, or null for any other URL. */
export function chakraUrlFor(
  graphUrl: string,
  pluginId: string,
  origin: string = CHAKRA_ORIGIN,
): string | null {
  const m = GRAPH.exec(graphUrl);
  if (!m || !/^[A-Za-z0-9-]+$/.test(pluginId)) return null;
  return `${origin.replace(/\/+$/, "")}/v1/ext/plugin/whatsapp/${pluginId}/api/${m[1]}/${m[2]}/${m[3]}`;
}

export function chakraFetch(
  target: ChakraTarget,
  baseFetch: typeof fetch = fetch,
): typeof fetch {
  return async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const to = chakraUrlFor(url, target.pluginId, target.origin);
    if (!to) throw new Error(`chakra: refusing to send ${url}`);
    const headers = new Headers(init?.headers);
    // The Graph token the client built from is a placeholder; Chakra's key
    // replaces it, never sits beside it.
    headers.set("authorization", `Bearer ${target.apiKey}`);
    if (to.endsWith("/media")) return uploadPublic(target, init, baseFetch);
    const res = await baseFetch(to, {
      ...init,
      body: linkedBody(init?.body),
      headers,
    });
    return acceptedSend(res);
  };
}

/** What stands in for WhatsApp's id when Chakra accepted a send without one. */
export const CHAKRA_UNCONFIRMED_PREFIX = "chakra-unconfirmed:";

/**
 * A send Chakra ACCEPTED is never sent again (2026-11-30, the go-live
 * incident: one reply reached a customer six times).
 *
 * Chakra's success body is not Meta's: the `wamid` is not at
 * `messages[0].id`, so `sendText` read a 2xx as "Graph returned no message
 * id", threw, and the outbox retried a message that HAD gone out — six
 * times. So a 2xx is reshaped into Meta's `{ messages: [{ id }] }` here: the
 * id from wherever Chakra put it (`_data`, `data`, `result`, or Meta's own
 * place), and when none can be found, a stand-in id. A missing id costs
 * nothing (Edit/Unsend is not offered on the Cloud API); a second copy to a
 * customer is the bug. A non-2xx passes through untouched, so a real refusal
 * is still retried and still names its error.
 */
async function acceptedSend(res: Response): Promise<Response> {
  const text = await res.text();
  if (!res.ok) {
    // Chakra's refusal is not Meta's `{ error: { message } }`, so the client
    // could only say "HTTP 400". Carry Chakra's own words into lastError.
    let meta = false;
    try {
      meta = Boolean((JSON.parse(text) as { error?: unknown }).error);
    } catch {
      meta = false;
    }
    return meta
      ? new Response(text, { status: res.status })
      : Response.json(
          {
            error: {
              message: `Chakra refused the send: HTTP ${res.status}${
                text ? ` ${text.slice(0, 300)}` : ""
              }`,
            },
          },
          { status: res.status },
        );
  }
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  const id = findMessageId(parsed);
  return Response.json(
    {
      messages: [
        { id: id ?? `${CHAKRA_UNCONFIRMED_PREFIX}${crypto.randomUUID()}` },
      ],
    },
    { status: 200 },
  );
}

/** The first WhatsApp message id in a body of whatever shape Chakra uses. */
export function findMessageId(body: unknown, depth = 0): string | null {
  if (!body || typeof body !== "object" || depth > 4) return null;
  const o = body as Record<string, unknown>;
  const messages = o["messages"];
  if (Array.isArray(messages)) {
    const first = messages[0] as { id?: unknown } | undefined;
    if (first && typeof first.id === "string" && first.id) return first.id;
  }
  // Chakra's documented answer: `{ "_data": { "whatsappMessageId": "wamid…" } }`.
  for (const k of ["whatsappMessageId", "messageId", "message_id", "wamid"]) {
    if (typeof o[k] === "string" && o[k]) return o[k] as string;
  }
  if (typeof o["id"] === "string" && /^wamid\./.test(o["id"])) {
    return o["id"];
  }
  for (const k of ["_data", "data", "result", "response"]) {
    const inner = findMessageId(o[k], depth + 1);
    if (inner) return inner;
  }
  return null;
}

const EXTENSION: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

/**
 * Put a picture on Chakra's public upload and answer its URL, or the HTTP
 * status and Chakra's words when it would not take it.
 *
 * Shared by WhatsApp (below, behind `/media`) and Instagram (2026-12-02):
 * Instagram takes a picture by URL only, and the address the Mac mini can
 * publish — the Tailscale funnel on :8443 — is one Meta's fetcher never
 * reached (33 of 33 pictures "Upload failed" on 2026-12-01, and the webhook
 * served none of them). A Chakra URL is the one WhatsApp's own photos already
 * arrive through.
 */
async function postPublic(
  target: ChakraTarget,
  file: Blob,
  baseFetch: typeof fetch,
  signal?: AbortSignal | null,
): Promise<
  | { readonly ok: true; readonly link: string }
  | { readonly ok: false; readonly status: number; readonly text: string }
> {
  const type = file.type || "image/jpeg";
  const filename = `photo.${EXTENSION[type] ?? "jpg"}`;
  const out = new FormData();
  out.append("file", file, filename);
  out.append("filename", filename);
  const origin = (target.origin ?? CHAKRA_ORIGIN).replace(/\/+$/, "");
  const res = await baseFetch(
    `${origin}/v1/ext/plugin/whatsapp/${target.pluginId}/upload-public-media`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${target.apiKey}` },
      body: out,
      ...(signal ? { signal } : {}),
    },
  );
  const text = await res.text();
  let parsed: {
    _data?: { publicMediaUrl?: unknown };
    publicMediaUrl?: unknown;
  } = {};
  try {
    parsed = text ? (JSON.parse(text) as typeof parsed) : {};
  } catch {
    // Reported below as a missing URL, with the status.
  }
  const link = parsed._data?.publicMediaUrl ?? parsed.publicMediaUrl;
  if (!res.ok || typeof link !== "string" || !/^https:\/\//.test(link))
    return { ok: false, status: res.ok ? 502 : res.status, text };
  return { ok: true, link };
}

/**
 * A picture's public URL on Chakra, for a channel that fetches pictures by
 * URL (Instagram). Throws, naming Chakra's status, when the upload fails —
 * the outbox's retry is the caller's.
 */
export async function chakraPublicLink(
  target: ChakraTarget,
  bytes: Uint8Array,
  contentType: string,
  baseFetch: typeof fetch = fetch,
): Promise<string> {
  const r = await postPublic(
    target,
    new Blob([Buffer.from(bytes)], { type: contentType }),
    baseFetch,
  );
  if (r.ok) return r.link;
  throw new Error(
    `Chakra public upload failed: HTTP ${r.status}${
      r.text ? ` ${r.text.slice(0, 200)}` : ""
    }`,
  );
}

/**
 * Answer the client's `/media` upload with Chakra's public upload, in the
 * shape Graph would have answered: `{ id }` on success, `{ error }` with the
 * HTTP status otherwise — so `uploadMedia`'s own checks and the outbox's
 * retries treat it exactly as a Graph failure.
 */
async function uploadPublic(
  target: ChakraTarget,
  init: RequestInit | undefined,
  baseFetch: typeof fetch,
): Promise<Response> {
  const form = init?.body;
  const file = form instanceof FormData ? form.get("file") : null;
  if (!(file instanceof Blob)) {
    throw new Error("chakra: a media upload carried no file");
  }
  const r = await postPublic(target, file, baseFetch, init?.signal);
  if (!r.ok)
    return Response.json(
      {
        error: {
          message: `Chakra public upload failed: HTTP ${r.status}${
            r.text ? ` ${r.text.slice(0, 200)}` : ""
          }`,
        },
      },
      { status: r.status },
    );
  return Response.json({ id: `${CHAKRA_LINK_PREFIX}${r.link}` });
}

/**
 * A send whose image names a Chakra upload goes out as `image.link`. Any
 * other body — text, or something that is not JSON — passes untouched.
 */
function linkedBody(body: RequestInit["body"]): RequestInit["body"] {
  if (typeof body !== "string" || !body.includes(CHAKRA_LINK_PREFIX)) {
    return body;
  }
  let parsed: { image?: { id?: unknown; link?: string } };
  try {
    parsed = JSON.parse(body) as typeof parsed;
  } catch {
    return body;
  }
  const id = parsed.image?.id;
  if (typeof id !== "string" || !id.startsWith(CHAKRA_LINK_PREFIX)) {
    return body;
  }
  const image: Record<string, unknown> = { ...parsed.image };
  delete image["id"];
  image["link"] = id.slice(CHAKRA_LINK_PREFIX.length);
  return JSON.stringify({ ...parsed, image });
}
