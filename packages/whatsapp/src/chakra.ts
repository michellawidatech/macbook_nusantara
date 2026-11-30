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
 * the bearer token change. `/media` is rewritten the same way; Chakra's docs
 * do not say the upload passes through, which is why the go-live checklist
 * sends a photo before anything else.
 *
 * Any other URL is REFUSED, for `gatewayFetch`'s reason: nothing else should
 * reach this function, and a bug must not quietly reach the network.
 */

export const CHAKRA_ORIGIN = "https://api.chakrahq.com";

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
    return baseFetch(to, { ...init, headers });
  };
}
