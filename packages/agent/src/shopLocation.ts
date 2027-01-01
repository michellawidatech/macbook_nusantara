/**
 * Where the shop is, and the Google Maps link that goes with it (owner,
 * 2026-12-27: *"whenever someone asks for address, please always send the
 * google map link"*).
 *
 * The prompt carries the link (`renderStoreFacts`), so the AI usually sends
 * it on its own; this is the guarantee, applied by the worker to the reply
 * after every other step, whichever path wrote it — the AI, the rules, an
 * approved answer pasted word for word, or a hand-over line. It runs after
 * `finishReply` on purpose: that step drops a line the chat already has, and
 * a customer asking the address a second time must still get the link.
 */
import { SHOP_ADDRESS, SHOP_MAPS_URL } from "@nusantara/domain";

/** "Lokasi tokonya di mana?", "alamatnya kak?", "minta share loc". */
const ASKS = new RegExp(
  [
    // A location word with a question or a request near it.
    String.raw`\b(lokasi|alamat|almt|address|location)(nya)?\b(\s+(toko|tokonya|store|offline|showroom|kalian|kakak))?[^.!\n]{0,24}(\?|\b(di\s*mana|dimana|dmn|mana|ya|kak|ka|min|gan|sis|where)\b|$)`,
    String.raw`\b(minta|boleh|bisa|info(in)?|share|kirim(in)?|kasih|tau|tahu|cek)\b[^.!\n]{0,20}\b(lokasi|alamat|almt|address|location)(nya)?\b`,
    // "Tokonya di mana?", "di mana tokonya?"
    String.raw`\b(toko(nya)?|store(nya)?|offline\s*store(nya)?|showroom(nya)?|tempat(nya)?|kalian|counter(nya)?)\s+(ada\s+)?(di\s*mana|dimana|dmn|dimn)\b`,
    String.raw`\b(di\s*mana|dimana|dmn|dimn)\b\s*(ya\s+|sih\s+)?(toko(nya)?|lokasi(nya)?|alamat(nya)?|tempat(nya)?|offline\s*store(nya)?|showroom(nya)?)\b`,
    // A map, asked for rather than sent.
    String.raw`\b(maps?|gmaps?|g\s*maps|google\s*maps?|share\s*lo[ck]|sharelo[ck]|pin\s*point|titik\s*lokasi)(nya)?\b`,
    // English.
    String.raw`\bwhere\b[^.!\n]{0,24}\b(shop|store|located|location|you)\b`,
    String.raw`\b(shop|store)('?s)?\s+(address|location)\b|\byour\s+(address|location)\b`,
  ].join("|"),
  "i",
);

/**
 * The customer's OWN address or a link they sent — a delivery, not a
 * question about the shop ("alamat saya di Bekasi", "kirim ke alamatku").
 */
const THEIRS = new RegExp(
  [
    String.raw`\bhttps?:\/\/`,
    String.raw`\b(alamat|lokasi)(nya)?\s*(lengkap\s*)?(saya|aku|ku|sy|gw|gue|rumah|kantor|kos|pengiriman|tujuan|kirim(an)?|penerima)\b`,
    String.raw`\b(alamat|lokasi)ku\b|\b(alamat|lokasi)(nya)?\s*:`,
    String.raw`\b(kirim|dikirim|antar|diantar|anter|dianter)\s+ke\s+(alamat|lokasi)\b`,
    String.raw`\b(aku|saya|sy|gw|gue)\s+(share|kirim(in)?)\s*(lo[ck]|lokasi|maps?|alamat)`,
    // A street, a district, a postal code: an address being given.
    String.raw`\b(jl|jln|jalan|gg|gang|rt|rw|kec|kecamatan|kel|kelurahan|kode\s*pos)\b\.?\s*(?!(apa|mana|mna)\b)[a-z0-9]`,
  ].join("|"),
  "i",
);

/** Does the customer ask where the shop is? */
export function asksShopLocation(text: string | null | undefined): boolean {
  const t = (text ?? "").trim();
  if (!t || THEIRS.test(t)) return false;
  return ASKS.test(t);
}

/** Does this text carry the shop's address? */
function carriesAddress(text: string): boolean {
  return text.includes(SHOP_ADDRESS) || /\bsorrento\b/i.test(text);
}

/**
 * The reply with the Maps link added when it answers where the shop is: the
 * customer asked, or the reply names the address. When they asked and the
 * reply does not say where (a hand-over, another answer), the address goes
 * with the link. A reply that already carries the link is left alone.
 */
export function withMapsLink(
  reply: string,
  customerText: string | null | undefined,
  language: "id" | "en" = "id",
): string {
  if (!reply.trim() || reply.includes(SHOP_MAPS_URL)) return reply;
  const asked = asksShopLocation(customerText);
  const named = carriesAddress(reply);
  if (!asked && !named) return reply;
  const link = `Google Maps: ${SHOP_MAPS_URL}`;
  if (named) return `${reply.trimEnd()}\n${link}`;
  const place =
    language === "en"
      ? `Our shop: ${SHOP_ADDRESS}`
      : `Alamat toko kami: ${SHOP_ADDRESS}`;
  return `${reply.trimEnd()}\n\n${place}\n${link}`;
}
