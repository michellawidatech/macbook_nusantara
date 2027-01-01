/**
 * What the bot may answer, and what it must hand to a person — written as
 * code, not left to the prompt (owner ask 2026-09-18).
 *
 * The shop runs this app IN PARALLEL with B2Soft for now. Production holds
 * only the master data — the catalogue, the store, the warehouses, the staff —
 * so its stock and prices are not the shop's real stock and prices. The owner's
 * rule follows from that: "for stock, price, negotiation, and other questions
 * that are not in the documents, we should escalate it to human".
 *
 * A prompt can say that, and does (prompt.ts). This file makes the parts that
 * cost money not depend on the model obeying it:
 *
 *  - `routeMessage` reads the customer's message before the model does and
 *    names a hand-over the model cannot talk its way out of: a question about
 *    the stock, price or condition of a NAMED machine, a battery-health or
 *    cycle-count question (the owner answers those with a photo), a booking, a
 *    payment already made, a photo. The GENERIC versions — "apakah unitnya
 *    ready?", "ada price list?", "bisa nego?" — are left alone, because the
 *    owner wrote answers for exactly those and every one of them asks which
 *    machine; the next message, naming it, is the one handed over.
 *  - `checkReply` reads what the model wants to send and refuses a rupiah
 *    figure or an availability claim that none of the answers it cited
 *    contains. "Rp180.000" is fine in the COD answer because the owner wrote
 *    it there; "Rp7.500.000" for an Air M1 is refused because nobody did.
 *
 * Pure. Regular expressions over lower-cased text, tested line by line in
 * test/policy.test.ts with the kind of message customers actually send.
 */

import { plainText } from "./sanitise.js";

/**
 * What the bot is allowed to do for itself — the switch between the 2026-09-18
 * design and the 2026-09-21 one.
 *
 * ## Why this is a switch and not an edit
 *
 * The 2026-09-18 rules exist for a reason that is still true on the day they
 * are relaxed: *while the shop runs this app in parallel with B2Soft*,
 * production holds the master data and not the real stock, so a bot answering
 * "ready kak" is reading a shelf nobody stocked. Everything that followed —
 * `routeMessage`, `CUSTOMER_TOOLS`, `PARALLEL_RULES` — follows from that one
 * fact and from nothing else.
 *
 * The owner's 2026-09-21 ask is the other side of it: *"make sure like the
 * chatbot can send pictures per unit and get detail about a unit, and the only
 * write operation is to make a reservation"*. That is a bot reading the shelf.
 * Both are right, at different moments — which is what makes it a capability
 * and not a rewrite. The day the data is the shop's data, the switch flips;
 * the day a migration is half-finished, it flips back, and nothing else in the
 * package has to move.
 *
 * Read from configuration (`apps/worker/src/config.ts`), so it is one
 * environment variable on the Mac mini rather than a deploy.
 */
export interface AgentCapabilities {
  /**
   * May the bot read the shelf — which units are in stock, their grade?
   *
   * With this off, every question about a particular unit goes to a person
   * before the model sees it, which is the whole of the 2026-09-18 design.
   * The other three switches each need this one: a price, a booking or a
   * photo is always of a unit on the shelf, and answering any of them says
   * the unit is there.
   */
  readonly stock: boolean;
  /**
   * May it quote what a unit costs? Off, the stock tools return no figure and
   * a price question goes to a person (owner ask 2026-09-29). A unit with no
   * price in the POS goes to a person even when this is on.
   */
  readonly price: boolean;
  /**
   * May it book, check, move and cancel the customer's own VISIT? Since
   * 2026-10-27 a bot booking holds nothing (owner: *"if reservation makes the
   * stock decrease and reduce sale, it is bad"*) — it is a time to come and
   * look, and every unit stays on sale — so this defaults ON.
   */
  readonly reserve: boolean;
  /** May it send the shop's own photos of a unit? */
  readonly photos: boolean;
}

/** The 2026-09-18 design: answers from the owner's sheet, hands over the rest. */
export const PARALLEL_CAPABILITIES: AgentCapabilities = {
  stock: false,
  price: false,
  reserve: false,
  photos: false,
};

/** Every switch on: the bot reads the shelf, quotes, books and sends photos. */
export const LIVE_CAPABILITIES: AgentCapabilities = {
  stock: true,
  price: true,
  reserve: true,
  photos: true,
};

/**
 * What an unpressed switch means since 2026-10-27 (owner: *"the stocks,
 * prices, conditions are already synced with the POS so it should be fine for
 * the chatbot to make the POS data as a source of truth"*). The parallel
 * operation with B2Soft that made the cautious reading the right default is
 * over: the shelf in this database is the shop's shelf. So the bot reads
 * stock, quotes prices and sends the shop's photos unless the owner switched
 * one off on /chat.
 *
 * Bookings are ON as well since the same day's sales strategy: the bot books
 * a VISIT and never holds a unit (`book_visit`, `createVisit`), so the reason
 * they were off — a stranger taking stock off the shelf — is gone.
 */
export const SHOP_CAPABILITIES: AgentCapabilities = {
  stock: true,
  price: true,
  reserve: true,
  photos: true,
};

/**
 * What the switches actually allow once their dependency is applied: price,
 * bookings and photos are all about a unit on the shelf, so with Stock off
 * they are off whatever they say. Stored as set, read through this — so
 * turning Stock back on restores what somebody chose for the other three.
 */
export function effectiveCapabilities(c: AgentCapabilities): AgentCapabilities {
  return {
    stock: c.stock,
    price: c.stock && c.price,
    reserve: c.stock && c.reserve,
    photos: c.stock && c.photos,
  };
}

/**
 * Read the capability out of an environment.
 *
 * Since 2026-09-29 this is the FALLBACK: the four switches on /chat are
 * `AppSetting` rows (`CAPABILITY_SETTING_KEYS`), and a switch nobody has ever
 * pressed falls back to this.
 *
 * Since 2026-10-27 the POS is the bot's source of truth, so an unset (or
 * unrecognised) variable reads as `SHOP_CAPABILITIES` — every switch on,
 * visits included (they hold nothing). `live` is the same today, and
 * `parallel` is the way back to the 2026-09-18 design should the shelf in
 * this database ever stop being the shop's real one (a half-finished
 * migration, a restore). Either way a switch the owner pressed wins.
 */
export function agentCapabilities(
  env: Record<string, string | undefined>,
): AgentCapabilities {
  const v = env["AGENT_CAPABILITIES"]?.trim().toLowerCase();
  if (v === "live") return LIVE_CAPABILITIES;
  if (v === "parallel") return PARALLEL_CAPABILITIES;
  return SHOP_CAPABILITIES;
}

/** The `AppSetting` key behind each switch on /chat. */
export const CAPABILITY_SETTING_KEYS: Readonly<
  Record<keyof AgentCapabilities, string>
> = {
  stock: "chatbot.stock",
  price: "chatbot.price",
  reserve: "chatbot.reservation",
  photos: "chatbot.photos",
};

/**
 * The switches as stored, over the environment's fallback.
 *
 * A row reads `"true"` or `"false"`; anything else — and a key with no row —
 * falls back to `fallback`, so a shop that has never opened the switches
 * keeps behaving exactly as its environment file says.
 */
export function capabilitiesFromSettings(
  rows: ReadonlyArray<{ readonly key: string; readonly value: string }>,
  fallback: AgentCapabilities,
): AgentCapabilities {
  const byKey = new Map(rows.map((r) => [r.key, r.value.trim().toLowerCase()]));
  const read = (k: keyof AgentCapabilities): boolean => {
    const v = byKey.get(CAPABILITY_SETTING_KEYS[k]);
    return v === "true" ? true : v === "false" ? false : fallback[k];
  };
  return {
    stock: read("stock"),
    price: read("price"),
    reserve: read("reserve"),
    photos: read("photos"),
  };
}

/** Why a conversation went to a person. Stored on the message for the inbox. */
export const HANDOFF_TOPICS = [
  "stock",
  "price",
  "negotiation",
  "unit_details",
  "recommendation",
  "reservation",
  "order_payment",
  "trade_in",
  "sell_to_shop",
  "shipping_quote",
  "warranty_claim",
  "complaint",
  /**
   * A video call, a video of the unit or a phone call (owner, 2026-11-16):
   * the shop does those by hand.
   */
  "video_call",
  /**
   * Servicing a unit, its price, and a past purchase (owner, 2026-11-16).
   * Not a complaint: "ganti baterai berapa?" is a question, not a grievance.
   */
  "service",
  "media",
  "photos",
  /**
   * Ready to buy, wants a unit kept (a DP) or asks how to pay (2026-10-27):
   * a person closes the sale. Its own task kind, CLOSING.
   */
  "closing",
  "human",
  "other",
] as const;
export type HandoffTopic = (typeof HANDOFF_TOPICS)[number];

export function isHandoffTopic(v: unknown): v is HandoffTopic {
  return (
    typeof v === "string" && (HANDOFF_TOPICS as readonly string[]).includes(v)
  );
}

// --- what a message is about -----------------------------------------------

/**
 * A specific machine. Deliberately NOT the bare word "macbook": "apakah
 * macbook-nya ready?" is the generic question the owner answered, while "air
 * m1 ready?" names a machine somebody has to go and look at.
 */
const PRODUCT = new RegExp(
  [
    String.raw`\bm[1-5](\s*(pro|max|ultra))?\b`, // Apple silicon
    String.raw`\bi[3579]\b`, // Intel Core
    String.raw`\bintel\b`,
    String.raw`\b(macbook\s*)?air\b`,
    String.raw`\bmacbook\s*pro\b`,
    String.raw`\bmb[ap]\b`, // MBA / MBP
    String.raw`\bimac\b`,
    String.raw`\bmac\s*(mini|studio|pro)\b`,
    String.raw`\b(ipad|iphone|airpods|apple\s*watch)\b`,
    String.raw`\b20(1[0-9]|2[0-9])\b`, // a model year
    String.raw`\b(13|14|15|16)\s*(inch|inchi|in|")`,
    String.raw`\b\d{1,2}\s*/\s*(128|256|512|1|2|4|8)\s*(gb|tb)?\b`, // 8/256
    String.raw`\b(128|256|512)\s*gb\b`,
    String.raw`\b(8|16|18|24|32|36|48|64|96)\s*gb\b`,
    String.raw`\b[1248]\s*tb\b`,
    String.raw`\btouch\s*bar\b`,
    String.raw`\bretina\b`,
  ].join("|"),
  "i",
);

const STOCK =
  /\b(ready|redi|stok|stock|tersedia|available|kosong|habis|sisa|inden)\b|\bmasih\s*ada\b|\bada\s*(ga|gak|nggak|ngga|tidak|kah)\b|\badakah\b/i;

const MONEY =
  /\brp\.?\s*\d|\b\d+([.,]\d{3})+\b|\b\d+(\s*|-)(jt|juta|jtan|rb|ribu|k)\b|\bjutaan\b/i;

const PRICE_WORD = /\b(harga(nya)?|hrg|price|budget|bajet|dana(nya)?)\b/i;
/**
 * "Berapa" asks for a price only when nothing else is being counted: "air m1
 * berapa?" is a price, "air m1 ram-nya berapa?" is a specification the
 * catalogue answers.
 */
const HOW_MUCH = /\b(berapa(an)?|brp)\b/i;
const COUNTED =
  /\b(ram|ssd|storage|memori|memory|penyimpanan|chip|prosesor|processor|layar|tahun|inch|inci|gb|tb|core|gpu|cpu|lama|hari|jam|persen)\b/i;
const asksPrice = (t: string) =>
  PRICE_WORD.test(t) || (HOW_MUCH.test(t) && !COUNTED.test(t));

/**
 * Words that bargain. ANY of them is a person's (owner, 2026-10-27, later:
 * *"for negotiating it should be handled by human"*) — "bisa kurang kak?",
 * "ada diskon gak?", "bisa ditawar?", "harga udah net atau masih bisa nego?"
 * with nothing named included. Until then they went over only beside a unit,
 * a figure or a unit just shown, and the rest reached the model, which could
 * answer them — or discount.
 *
 * ⚠️ 2026-10-27 (owner: *"the chatbot always escalates to human for things
 * that they can actually answer"*): "murah" and "turun" are NOT here. "Ada
 * yang lebih murah?" asks for a cheaper unit, which the shelf answers;
 * "kemahalan" and "turun harga gak?" get an answer and cheaper options, not a
 * colleague. "Kurang dari 10jt" is a budget, so "kurang" counts only as a
 * request ("bisa kurang?", "kurangin").
 */
const NEGOTIATION =
  /\b(nego(in|siasi)?|(di)?kurang(in|i)|bisa\s+kurang|(di)?murahin|(di)?turunin|diskon(in)?|potongan|potong|korting|best\s*price|harga\s*pas|net\s*berapa|harga\s*net(nya)?|(di)?tawar|nawar)\b/i;

/**
 * Bargaining said outright — a request, not a question about the policy —
 * which is a negotiation with nothing else named: "nego dong", "kurangin
 * dikit", "harga pas berapa?", "best price?", "diskonin dong".
 */
const BARGAIN =
  /(?<!\b(bisa|boleh|masih|gak|ga|nggak|tidak)\s+)\bnego\s*(dong|donk|dund|ya|yah|yuk|lah|deh|kak|ka|gan|min|bos|boss|sis|bang|bro)\b|\b(di)?kurang(in|i)\s*(dikit|sedikit|lagi|dong|donk|ya|lah|deh)\b|\bharga\s*pas(nya)?\s*(berapa|brp|brapa)\b|\bbest\s*price\b|\bnet\s*(nya\s*)?berapa\b|\b(di)?murahin\b|\bdiskon(in)?\s*(dong|donk|dikit|lah|ya|deh)\b/i;

/**
 * Not a bargain, though the words are there: a budget ("kurang dari 10jt",
 * "kurang lebih"). Taken out of the text before the bargaining words are
 * read. "Ada diskon?" is no longer here (2026-10-27, later): asking for a
 * discount is negotiating, and the owner wants every one of those.
 */
const NOT_A_BARGAIN = /\bkurang\s+(dari|lebih|tau|tahu|paham|ngerti|jelas)\b/gi;

/**
 * A battery's HEALTH, which the owner answers with a photo of that machine
 * (docs/chatbot/knowledge-2026-09-18.md). Not the word "baterai" on its own:
 * "bisa ganti baterai?" is the service question the owner already answered.
 */
const BATTERY =
  /\b(bh|battery\s*health|health(nya)?|siklus(nya)?|cycle(\s*count)?)\b|\b(baterai|batre|battery)(nya)?\s*(berapa|brp|masih|sehat|bagus|normal|aman|persen)/i;

const UNIT_DETAILS =
  /\b(foto(nya)?|video(nya)?|real\s*pic(t)?|gambar(nya)?|kondisi(nya)?|minus(nya)?|mulus|lecet|serial(nya)?|garansi\s*(resmi|apple|ibox)|ibox)\b/i;

const RESERVATION = /\b(booking|book|reserve|reservasi|janji\s*datang)\b/i;

/**
 * Asking the shop to put a unit aside — keep, hold, a DP (2026-10-27). The
 * bot never holds stock, so this is a closing task for a person, whatever the
 * switches say; it states the DP rule from the settings (`dpKeepLine`), and a
 * person records the DP once the transfer is checked.
 *
 * ⚠️ HOLD INTENT only (2026-10-27, later). "Tahan" is also how a battery
 * lasts ("baterainya tahan berapa jam?") and "simpan" is what a laptop does
 * with files, so a bare "tahan"/"simpan" no longer counts: "ditahan",
 * "tahanin", "tahan dulu", "di-keep", "amankan", "mau DP" do.
 */
const KEEP =
  /\b(di-?\s?)?keep\b|\bkip(in)?\s*(dulu|ya|dong)\b|\btahan(in|kan)\b|\b(di)?tahan\s+(dulu|unit(nya)?|buat\s+(saya|aku|sy|gw)|untuk\s+(saya|aku|sy))\b|\bditahan\b|\bdi\s+tahan\b|\b(di)?amankan\b|\bamanin\b|\bhold(in)?\b|\b(simpen|simpan)(in|kan)\s*(dulu)?\b|\btitip\s+dulu\b|\b(dp|down\s*payment|uang\s*muka|tanda\s*jadi)\b/i;

/** "Cicilan tanpa DP?" asks about instalments, not about keeping a unit. */
const NOT_A_KEEP = /\btanpa\s+(dp|uang\s*muka)\b/gi;

/**
 * Committing to buy — a person closes, the bot cannot take money
 * (2026-10-27). Narrowed the same day: "mau beli macbook buat kuliah" and
 * "cara bayarnya gimana?" are a customer starting out and a question the
 * approved answers cover, and both are the bot's. What is left is taking a
 * unit ("saya ambil yang Air M2", "jadi ambil yang pertama"), a deal, and
 * asking where to send the money.
 */
const CLOSE = new RegExp(
  [
    // "saya ambil", "jadi order", "fix ambil" — not "ambil di toko", not
    // "beli macbook buat kuliah" (a first message, not a decision).
    String.raw`\b(saya|aku|sy|gw|gue|gua|kami|jadi|fix|oke|ok|okay|yaudah|ya\s+udah)\s+(jadi\s+)?(ambil|angkut|order|checkout|pesan|beli)\b(?!\s+(di|ke|sendiri|langsung|nanti|besok|macbook|laptop|mac|yang\s+(bagus|murah|cocok|mana)))`,
    String.raw`\b(ambil|beli|order|pesan|angkut|checkout)\s+(yang|yg)\s+(ini|itu|tadi|pertama|kedua|ketiga|terakhir|tsb|tersebut|[1-3])\b`,
    String.raw`\b(ok|oke|okay|siap)?\s*deal\b(?!\s*(apa|nya))`,
    String.raw`\b(minta|kirim(in|kan)?|bagi|share|info(in)?)\s+(no(mor|mer)?\.?\s*)?(rek|rekening)\b`,
    String.raw`\bnorek\b|\brek(ening)?(nya)?\s+(apa|mana|berapa|dong)\b`,
    String.raw`\btransfer\s+ke\s+(mana|rek(ening)?)\b`,
    String.raw`\bcheckout\b`,
    String.raw`\b(i'?ll|i\s+will)\s+take\s+(it|this|that|the)\b|\bi'?d\s+like\s+to\s+buy\s+(it|this|that|the)\b`,
  ].join("|"),
  "i",
);

/**
 * Taking a unit the bot just showed: "mau ambil yang Air M2", "order yang M1
 * ya", "yang pertama aja kak". Only with something shown — before that, "mau
 * beli yang M2" is a customer asking about one.
 */
const COMMIT_SHOWN =
  /\b(ambil|beli|order|pesan|angkut)\s+(yang|yg|unit)\b|\b(yang|yg)\s+(ini|itu|pertama|kedua|ketiga|tadi|[1-3])\s+(aja|saja|deh|ya\s+kak)\b/i;

/**
 * The broader wish to buy — "mau beli macbook", "how do I pay" — which is a
 * LEAD signal (`asksToBuy`, the rules bot's score) and never a hand-over.
 */
const BUY_INTENT =
  /\b(mau|jadi|saya|aku|sy|gw|gue|kami|pengen|pingin|ingin)\s+(ambil|beli|order|pesan|checkout)\b|\b(cara|gimana|bagaimana)\s+(bayar(nya)?|pembayaran(nya)?|order(nya)?|belinya|pesannya|checkoutnya)\b|\b(i\s+want\s+to\s+buy|how\s+(do|can)\s+i\s+pay)\b/i;

/**
 * Asking how to buy, or to buy online (owner, 2026-10-28): "cara belinya
 * gimana?", "bisa checkout di shopee?", "ada link tokpednya?", "beli online
 * bisa?", "order dari luar kota". The bot answers with the variant's listing
 * link (its `links`) — never a hand-over, though "checkout" is also a word
 * `CLOSE` reads. Not "cara bayarnya?" (how to pay, an approved answer) and not
 * a keep or "saya ambil".
 */
const BUY_ONLINE = new RegExp(
  [
    String.raw`\b(cara|gimana|bagaimana|gmn)\s+(cara\s+)?(beli|order|pesan|checkout|co)(nya)?\b`,
    String.raw`\b(beli|order|pesan|checkout|co)(nya)?\s+(secara\s+)?(online|lewat\s+online|via\s+online)\b`,
    String.raw`\b(beli|order|pesan|checkout|co)(nya)?\s+(di|lewat|via|ke)\s+(shopee|tokped|tokopedia|marketplace|ig|instagram)\b`,
    String.raw`\b(beli|order|pesan)\s+(dari|di)\s+luar\s+kota\b`,
    String.raw`\b(ada|minta|kirim(in|kan)?|share|bagi)\s+(link|linknya|tautan)\b`,
    String.raw`\blink\s*(nya\s+)?(shopee|tokped|tokopedia|ig|instagram|produk|beli|checkout)\b`,
    String.raw`\b(shopee|tokped|tokopedia)(nya)?\s+(ada|ada\s+gak|ada\s+ga|bisa)\b`,
    String.raw`\b(ada|jual)\s+di\s+(shopee|tokped|tokopedia)\b`,
    String.raw`\b(buy|order|purchase)\s+(it\s+)?online\b|\b(shopee|tokopedia)\s+link\b`,
  ].join("|"),
  "i",
);

/** Does this message ask how to buy, or to buy online? */
export function asksBuyOnline(text: string): boolean {
  return BUY_ONLINE.test(text);
}

/**
 * Asking for the day's price list (owner ask 2026-11-10): "boleh lihat
 * pricelist hari ini gak", "minta list harga macbook air", "daftar harga
 * ipad", "price list MBP". The bot answers it from the shelf by code
 * (`priceListTurn`), filtered to what was asked for.
 */
const PRICE_LIST = new RegExp(
  [
    String.raw`\bprice\s*-?\s*list(nya)?\b`,
    String.raw`\bpl\s+(hari\s+ini|terbaru|update|terupdate)\b`,
    String.raw`\b(list|daftar|katalog)\s+(harga|price)(nya)?\b`,
    String.raw`\bharga\s*-?\s*list(nya)?\b`,
    String.raw`\b(list|daftar)\s+(unit|stok|stock)\s+(dan|&|\+|sama|beserta)\s+harga(nya)?\b`,
  ].join("|"),
  "i",
);

/**
 * Instalments (2026-12-28 account check: "mau liat pricelist cicilan nya"
 * got the whole cash list and not a word on cicilan). The shelf has no
 * instalment prices, so this is the approved answer's job, not the list's.
 */
const INSTALMENT =
  /\b(cicil|cicilan|nyicil|kredit|angsur(an)?|tenor|paylater|pay\s*later)\b/i;

/** Does this message ask for the price list? */
export function asksPriceList(text: string): boolean {
  return PRICE_LIST.test(text) && !INSTALMENT.test(text);
}

/** What a price list ask narrows to: the stock search words, and a label. */
export interface PriceListAsk {
  /** Words for the stock search (`stockWhere`); empty = nothing named. */
  readonly query: string;
  /** How the reply names it: "MacBook Air M2". */
  readonly label: string;
}

const PRICE_LIST_FAMILIES: readonly {
  readonly re: RegExp;
  readonly query: string;
  readonly label: string;
}[] = [
  {
    re: /\bmac\s*book\s*air\b|\bmba\b/i,
    query: "macbook air",
    label: "MacBook Air",
  },
  {
    re: /\bmac\s*book\s*pro\b|\bmbp\b/i,
    query: "macbook pro",
    label: "MacBook Pro",
  },
  { re: /\bipad\s*pro\b/i, query: "ipad pro", label: "iPad Pro" },
  { re: /\bipad\s*air\b/i, query: "ipad air", label: "iPad Air" },
  { re: /\bipad\s*mini\b/i, query: "ipad mini", label: "iPad mini" },
  { re: /\bipad\b/i, query: "ipad", label: "iPad" },
  { re: /\bmac\s*mini\b/i, query: "mac mini", label: "Mac mini" },
  { re: /\bimac\b/i, query: "imac", label: "iMac" },
  { re: /\bmac\s*studio\b/i, query: "mac studio", label: "Mac Studio" },
  { re: /\biphone\b/i, query: "iphone", label: "iPhone" },
  { re: /\bapple\s*watch\b/i, query: "watch", label: "Apple Watch" },
  { re: /\bair\b/i, query: "air", label: "Air" },
  { re: /\bpro\b/i, query: "pro", label: "Pro" },
  { re: /\bmac\s*book\b|\bmacbook\b/i, query: "macbook", label: "MacBook" },
];

/**
 * Which line the customer asked the list for — a family, then a chip and a
 * screen size when they named one ("pricelist macbook air m2 13 inch" →
 * `macbook air m2 13`). Nothing named is an empty query: the bot asks which
 * line rather than sending the whole shop (owner: *"don't send all items"*).
 */
export function priceListAsk(text: string): PriceListAsk {
  const family = PRICE_LIST_FAMILIES.find((f) => f.re.test(text));
  const chip = /\bm([1-5])(\s*(pro|max|ultra))?\b/i.exec(text);
  // A size, never a budget: "15 juta" is money.
  const size =
    /\b(11|12|13|14|15|16|24|27)(?:\s*(?:inch|inchi|in)\b|\s*["”])?(?!\s*(?:jt|juta|jutaan|jtan|rb|ribu|k)\b)(?=\s|$|[,.?!])/i.exec(
      text,
    );
  const chipWords = chip
    ? [`m${chip[1]}`, ...(chip[3] ? [chip[3].toLowerCase()] : [])]
    : [];
  if (!family && chipWords.length === 0) return { query: "", label: "" };
  const query = [
    family?.query ?? "macbook",
    ...chipWords,
    ...(size ? [size[1]!] : []),
  ].join(" ");
  const label = [
    family?.label ?? "MacBook",
    ...(size ? [`${size[1]}"`] : []),
    ...(chip
      ? [
          `M${chip[1]}${chip[3] ? ` ${chip[3][0]!.toUpperCase()}${chip[3].slice(1).toLowerCase()}` : ""}`,
        ]
      : []),
  ].join(" ");
  return { query, label };
}

/**
 * Asking to talk to a person (owner, 2026-10-28): "mau chat sama admin",
 * "bisa ngobrol sama CS?", "sama orang aja", "bukan bot kan?", "can I talk
 * to a human". Not "admin" in passing ("adminnya ramah ya").
 */
const ASKS_PERSON = new RegExp(
  [
    String.raw`\b(mau|pengen|pingin|ingin|boleh|bisa|minta|tolong)\s+(chat|ngechat|ngobrol|bicara|ngomong|telpon|telepon|call|dihubungi|hubungi|dibantu|langsung)\s+(sama|dengan|dgn|ke|sm|ama)?\s*(admin|cs|customer\s*service|orang|manusia|staff|staf|owner|pemilik|mimin|kakak\s*admin)(nya)?\b`,
    String.raw`\b(sama|dengan|dgn|ama|sm)\s+(admin|cs|orang|manusia|staff|staf|owner)\s+(aja|saja|langsung|dong|please)\b`,
    String.raw`\b(admin|cs|mimin)\s*(nya)?\s+(dong|please|tolong|mana|ada\s*(gak|ga|nggak)?|bisa\s+bales|online)\b`,
    // 2026-11-16: "bisa sambung ke admin?", "minta nomor admin", "Chat admin"
    // (the exact message of the owner's evaluation sheet), "hubungi admin".
    String.raw`^\W*(chat|hubungi|kontak|panggil|panggilin|panggilkan)\s+(admin|cs|owner|mimin|staff|staf)(nya)?\b`,
    String.raw`\b(hubungi|hubungin|kontak|panggil|panggilin|panggilkan)\s+(admin|cs|owner|mimin)(nya)?\b`,
    String.raw`\b(sambung|sambungin|sambungkan|disambung|disambungkan|disambungin|hubungin|hubungkan|terusin|teruskan|oper)\s+(ke|sama|dengan|dgn|sm)\s+(admin|cs|customer\s*service|orang|manusia|staff|staf|owner|pemilik|mimin)\b`,
    String.raw`\b(minta|bagi|kirim|kirimin|share|ada)\s+(no|nomor|nomer|kontak|contact|wa|whatsapp|hp)\.?\s+(admin|cs|owner|pemilik|staff|staf|mimin|sales)\b`,
    String.raw`\b(orang|manusia)\s+(beneran|asli)\b|\bbukan\s+(bot|robot)\b|\b(ini|kamu)\s+(bot|robot)\s*(ya|kah|bukan)?\b`,
    String.raw`\b(talk|speak|chat)\s+(to|with)\s+(a\s+)?(human|person|admin|staff|someone|real\s+person)\b`,
  ].join("|"),
  "i",
);

/** Does the customer ask to talk to a person? */
export function asksForPerson(text: string): boolean {
  return ASKS_PERSON.test(text);
}

/**
 * A battery question — health, cycle count ("cc"), "baterainya berapa?"
 * (owner's chat, 2026-10-28: "Boleh minta cc battery health untuk unit air
 * m1 yg diatas?"). With stock readable, the unit's own reading answers it.
 */
export function asksBattery(text: string): boolean {
  return BATTERY.test(text) || /\bcc\b/i.test(text);
}

/** Letting a booking go, or moving it — both are the booking switch's. */
const CANCEL_BOOKING =
  /\b(batal(in|kan)?|cancel|gak\s*jadi|ga\s*jadi|nggak\s*jadi|ngga\s*jadi|reschedule|ganti\s*(jadwal|jam|hari)|undur|majuin|mundurin)\b/i;

/** A request to SEE a unit — the photo switch's. */
const PHOTO_REQUEST =
  /\b(foto(nya)?|photo|pic(t)?|picture|gambar(nya)?|video(nya)?|real\s*pic(t)?|liat|lihat)\b/i;

/** A figure the way a price is written: "14jt", "7,5 juta", "Rp7.200.000". */
const FIGURE = String.raw`(?:rp\.?\s*)?\d[\d.,]*\s*(?:jt|juta|rb|ribu|k)?`;
/** What may follow an offer for it to be one: the end, or a particle. */
const OFFER_END = String.raw`(?=\s*(?:$|[?.!,]|kak|ka|min|gan|ya|yah|ga|gak|gk|nggak|ngga|dong|donk|deh|kah|bos|sis))`;

/**
 * A figure put forward as what the customer wants to pay: "kalau 7jt
 * boleh?", "bisa 14jt aja?", "7.200.000 deal?". Only counted with a money
 * figure beside it (routeMessage).
 *
 * ⚠️ Not "kalo yang 12 jutaan ada?" (2026-10-27): the old `kalau … \d`
 * branch read every conditional with a number in it as an offer. A figure
 * after "yang", or ending in "-an", is a price RANGE somebody is shopping in.
 */
const OFFER = new RegExp(
  [
    String.raw`${FIGURE}\s*(?:aja|aj|saja|boleh|bisa|deal)${OFFER_END}`,
    String.raw`\bbisa\s*(?:di\s*)?(?:rp\.?\s*)?\d[\d.,]*\s*(?:jt|juta|rb|ribu|k)\b`,
    String.raw`\bbisa\s*(?:di\s*)?(?:rp\.?\s*)?\d{1,3}(?:[.,]\d{3})+`,
    String.raw`\b(?:tawar|nawar)\s*${FIGURE}`,
  ].join("|"),
  "i",
);

/**
 * An offer only in the light of a unit already on the table: "kalo 14jt
 * gimana?", "14jt dapet?", "7,5 aja ya". Without a unit shown or named, the
 * same words are somebody saying what they want to spend.
 */
const OFFER_ON_UNIT = new RegExp(
  [
    String.raw`\b(?:kalau|kalo|klo|kl)\s+${FIGURE}\s*(?:gimana|gmn|dapet|dapat|dpt|oke|ok|boleh|bisa|deal)\b`,
    String.raw`${FIGURE}\s*(?:dapet|dapat|dpt)${OFFER_END}`,
    String.raw`\b\d{1,2}[.,]\d{1,2}\s*(?:aja|saja|deal|boleh|bisa)${OFFER_END}`,
  ].join("|"),
  "i",
);

/**
 * A budget, or a price range somebody is shopping in — a request to pick
 * something, never an offer on a unit: "budget 10jt", "dapet apa", "yang 12
 * jutaan", "di bawah 15jt", "sekitar 10jt".
 */
const BUDGET =
  /\b(budget|bajet|bujet|dana(nya)?|kisaran|sekitar|range|maks|max|maksimal|di\s*bawah|dibawah|di\s*atas|diatas|kurang\s+dari|under|below)\b|\b(dapa?t|dpt)\s+(apa|yang|yg|macbook|mac|laptop|unit|tipe|seri)\b|\b(yang|yg)\s+(harga(nya)?\s+)?(rp\.?\s*)?\d|\d\s*(jt|juta|rb|ribu)?\s*-?\s*an\b|\bjutaan\b|\bjtan\b/i;

/**
 * A DP the customer says they have PAID — "sudah transfer DP", "ini bukti
 * DP-nya" (2026-10-27). Staff verify the bank and record it; the bot never
 * does. Past tense or a proof, so "mau DP, transfer ke mana?" stays a keep.
 */
const DP_WORD = /\b(dp|down\s*payment|uang\s*muka|tanda\s*jadi)\b/i;
const PAID_WORD =
  /\b(sudah|udah|udh|sdh|barusan|telah)\b[^.?!\n]{0,24}\b(transfer|tf|bayar|kirim|dp)\b|\bbukti\b/i;

/** Did the customer say they paid a DP? */
export function saysDpPaid(text: string): boolean {
  return DP_WORD.test(text) && PAID_WORD.test(text);
}

/**
 * Wanting to trade a unit in, or to sell one to the shop (2026-11-06, audit
 * round 1): read as a price question before, so the customer was quoted the
 * shop's SELLING price for the laptop they wanted valued.
 */
const TRADE_IN_WORD = /\btukar\s*tambah\b|\btt\b|\btrade[\s-]?in\b/i;
/**
 * A trade-in goes to a person only as a VALUATION — their unit, a figure
 * asked for it. "Bisa tukar tambah ga kak?" is the shop's policy, which the
 * owner's approved answers cover, and stays the bot's.
 */
const VALUATION_WORD = /\b(?:di)?taksir\w*|\bdihargai\b|\bnilai(?:nya)?\b/i;
const ASKS_VALUE = /\b(?:berapa|brp|brapa)\b(?!\s+(?:lama|hari|bulan|persen))/i;
const THEIR_UNIT =
  /\b(?:punya\s+)?(?:saya|aku|sy|gw|gue|punyaku)\b|\b20[12]\d\b|\bm[1-5]\b/i;
const TRADE_IN = {
  test: (t: string) =>
    VALUATION_WORD.test(t) ||
    (TRADE_IN_WORD.test(t) && ASKS_VALUE.test(t) && THEIR_UNIT.test(t)),
};
const SELL_TO_SHOP =
  /\b(?:mau|pengen|pingin|ingin|bisa|boleh)\s+(?:jual|jualin|menjual)\s+(?:\S+\s+){0,4}?(?:saya|aku|sy|gw|gue|punyaku|punya\s+saya)\b|\bterima\s+(?:jual|beli)\s+(?:macbook|laptop|unit)\s+(?:bekas|second)\b/i;

/**
 * Something wrong with a unit the customer already has, or a complaint
 * about the shop (2026-11-06, audit C1): never routed before — "unit saya
 * mati total" was answered with a recommendation. A fault word counts only
 * beside a sign the unit is theirs, so "ada yang layarnya mulus?" stays a
 * shopper's question.
 */
const COMPLAINT_WORD =
  /\b(?:refund|komplain|complain|kecewa|penipu|nipu|ditipu|tipu|ga\s*sesuai|gak\s*sesuai|nggak\s*sesuai|tidak\s*sesuai|ngga\s*sesuai|klaim\s*garansi|claim\s*garansi|retur(?:n)?\s*(?:unit|barang))\b/i;
const FAULT =
  /\b(?:mati(?:\s*total)?|rusak|error|bergaris|garis|pink|kedip|blank|retak|pecah|ga\s*nyala|gak\s*nyala|nggak\s*nyala|tidak\s*nyala|ngga\s*nyala|restart\s*sendiri|panas\s*banget|bunyi|bocor|kembung)\b/i;
const MINE =
  /\b(?:unit|laptop|macbook|mac|barang|punya)\s*(?:nya\s+)?(?:saya|aku|sy|gw|gue)\b|\b(?:yang|yg)\s+(?:saya|aku|sy)\s+beli\b|\b(?:saya|aku|sy)\s+beli\s+(?:kemarin|kemaren|minggu|bulan|di\s+sini|disini)\b|\bbaru\s+(?:di)?beli\b|\bbaru\s+(?:seminggu|sehari|dua\s+hari|\d+\s*hari)\b|\bkok\b/i;

/**
 * "macbook saya rusak, mau cari yang baru" is a customer explaining why they
 * are shopping (final review, 2026-11-06), not a complaint — unless the unit
 * that broke came from this shop.
 */
const SHOPPING =
  /\b(?:mau|pengen|pingin|ingin)\s+(?:beli|cari|ganti)\b|\bcari(?:in)?\b|\bpengganti\b|\bbudget\b|\bbajet\b|\brekomendasi\b|\bupgrade\b/i;
const FROM_THIS_SHOP =
  /\bbeli\s+(?:di\s*sini|disini|di\s+(?:toko\s+)?(?:kakak|kalian|sini))|\bkemarin\b|\bkemaren\b|\bkok\b|\bbaru\s+(?:di)?beli\b|\b(?:yang|yg)\s+(?:saya|aku|sy)\s+beli\b/i;

// --- what a person takes (owner, 2026-11-16) -------------------------------

/**
 * A video call, a phone call, or a video of the unit. The shop does these by
 * hand, so the bot never promises one. "Video" as what the laptop is FOR —
 * "buat edit video", "video editing", "render video" — is not one.
 */
const VIDEO_CALL =
  /\bvideo\s*call\b|\bvideocall\b|\bvid\s*call\b|\bvc\b|\bvcall\b/i;
const PHONE_CALL = new RegExp(
  [
    String.raw`\bvoice\s*call\b`,
    String.raw`\b(bisa|boleh|mau|minta|tolong)\s+(di\s*)?(telp|telpon|telepon|tlp|telfon|nelpon|nelfon|ditelpon|ditelepon|call)\b`,
    String.raw`\b(call|telpon|telepon|telp|tlp|telfon)\s+(aja|saja|dong|donk|ya|yuk)\b`,
  ].join("|"),
  "i",
);
const VIDEO_OF_UNIT =
  /\b(minta|kirim|kirimin|kirimkan|ada|share|bagi|boleh|bisa)\s+(lihat\s+|liat\s+)?(video|vidio|vid)(nya)?\b(?!\s+(edit|editing|render|rendering|grading|call))|\b(video|vidio)nya\s+(dong|donk|ada|bisa|kak)\b|\b(video|vidio)\s+(unit|kondisi)(nya)?\b|\bvideoin\b/i;

/**
 * A unit's defects — "minus nya apa aja?", "ada lecet?", "kekurangannya
 * apa?" — which a person answers with the unit in their hands (owner,
 * 2026-11-16; until then the bot read QC's marks out when asked). Shopping
 * for a clean one ("yang tanpa minus ada?", "ada yang mulus?") stays the bot's.
 */
const DEFECT =
  /\bminus\s*(nya)?\b|\bkekurangan(nya)?\b|\bcacat(nya)?\b|\b(lecet|baret|gores|goresan|dent|penyok|peyok|bopeng|bekas\s+jatuh|white\s*spot|pink\s*spot|dead\s*pixel|shadow|ghosting|stain\s*gate|staingate|stain)(nya|an)?\b/i;
/** "Yang lecet harganya berapa?" — the condition names which unit; the question is its price. */
const DEFECT_AS_NAME =
  /\b(yang|yg)\s+(ada\s+)?(lecet|baret|gores|dent|penyok|minus)\w*\b.*\b(harga|harganya|berapa|brp|brapa|price)\b/i;
const NOT_A_DEFECT =
  /\b(tanpa|no|bebas|zero|nol)\s+(minus|lecet|dent|baret|gores|goresan|cacat)\b/gi;

/**
 * More detailed photos than the ones already sent — "fotonya kurang jelas",
 * "foto detail bagian keyboard", "zoom", "foto lagi". Only once this chat has
 * had photos (`photosSent`): before that the bot sends what QC took.
 */
const PHOTO_DETAIL =
  /\b(foto|fotoin|poto|potoin|gambar|pic|pict|photo)(nya)?\b[^.?!\n]{0,30}\b(detail|detil|lebih\s+(jelas|detail|dekat|deket|banyak)|kurang\s+jelas|ga\s+jelas|gak\s+jelas|blur|buram|close\s*-?\s*up|dari\s+dekat|bagian|sisi|sisinya|semua\s+sisi|kiri|kanan|depan|belakang|bawah|lain|lainnya|tambahan|lagi|screenshot|ss)\b|\bzoom\b|\bdetail(nya)?\s+(bagian|keyboard|layar|body|engsel|bawah|atas|samping)\b|\bkurang\s+jelas\b/i;

/**
 * What a delivery costs — "ongkir ke surabaya brp?", "kirim ke medan
 * berapa?", "COD biayanya berapa?". The bot's (owner follow-up, 2026-11-16):
 * brief general info, "the team estimates it", and a request for the
 * address — the ADDRESS is what goes to a person (`ADDRESS`).
 */
const SHIPPING =
  /\bongkir(nya)?\b|\bongkos\s*(kirim|kurir)(nya)?\b|\bbiaya\s+(kirim|pengiriman|ongkir|kurir|cod)(nya)?\b|\b(kirim|dikirim|pengiriman|ngirim|kurir)(nya)?\b[^.?!\n]{0,30}\b(berapa|brp|brapa|biaya(nya)?|harga(nya)?)\b|\bcod\b[^.!\n]{0,24}\b(berapa|brp|brapa|biaya(nya)?|ongkos)\b|\b(berapa|brp|brapa)\b[^.?!\n]{0,20}\b(ongkir|kirim(nya)?|pengiriman(nya)?)\b/i;
/** "Berapa lama", "berapa hari": a delivery TIME, not a cost. */
const NOT_A_COST = /\b(berapa|brp|brapa)\s+(lama|hari|jam|minggu)\b/gi;

/** Does the customer ask what delivery or COD costs? */
export function asksDeliveryCost(text: string): boolean {
  return SHIPPING.test(text.toLowerCase().replace(NOT_A_COST, " "));
}

/** Talk about sending something somewhere: the context an address needs. */
const DELIVERY_TALK =
  /\b(kirim|dikirim|ngirim|pengiriman|antar|diantar|anter|dianter)\s+(ke|ke\s+alamat|ke\s+daerah)\b|\b(ongkir|ongkos\s*kirim|kurir|ekspedisi|cod|jne|jnt|sicepat|gosend|grabexpress|lalamove)\b/i;

/**
 * A real delivery address (owner follow-up, 2026-11-16: *"the moment the
 * customer gives a real address it should be escalated"*): a street, a
 * kelurahan / kecamatan / kota with a name, a postal code, a maps link, a
 * shared location, "alamatku: …", a district ("Bekasi Timur", "Jaksel").
 * A bare city in a cost question ("kirim ke medan berapa?") is not one: the
 * bot asks for the address. Counted only in a delivery context.
 */
const ADDRESS = new RegExp(
  [
    String.raw`\b(jl|jln|jalan|gg|gang|komplek|komp|kompleks|perum|perumahan|apartemen|apartment|apt|blok|cluster|rt|rw|dusun|desa)\b\.?\s*[a-z0-9]`,
    // Not "luar kota" / "dalam kota": a kind of delivery, not a place.
    String.raw`(?<!\b(luar|dalam|antar|beda)\s)\b(kel|kelurahan|kec|kecamatan|kab|kabupaten|kota|kotamadya|prov|provinsi)\b\.?\s+(?!(apa|mana|aja|saja|lain|mana\s+aja|pakai|pake|bisa|gak|ga|nggak)\b)[a-z]`,
    String.raw`\b(kode\s*pos|kodepos|zip)\b\s*:?\s*\d{5}\b`,
    String.raw`\bmaps\.app\.goo\.gl\b|\bgoo\.gl\/maps\b|\bgoogle\.[a-z.]+\/maps\b|\bmaps\.google\.`,
    String.raw`\b(share\s*lo[ck]|sharelo[ck]|share\s*lokasi|lokasi\s*(ku|saya|aku))\b`,
    String.raw`\balamat(ku|nya)?(\s+(saya|aku|rumah|kantor|pengiriman|kirim))?\s*(:|di\s+(?!mana\b))\s*\S{3,}`,
    String.raw`\b(kirim|dikirim|ngirim|pengiriman|antar|diantar|cod)\s+(ke\s+)?[a-z]+\s+(timur|barat|utara|selatan|pusat|tengah)\b`,
    String.raw`\b(jaksel|jakbar|jaktim|jakut|jakpus)\b`,
  ].join("|"),
  "i",
);

/**
 * Did the bot's own last reply ask where to send it ("Boleh kirim alamat
 * lengkapnya kak?")? An address in the answer is then a delivery address.
 */
const ADDRESS_ASK =
  /\b(kirim(in)?|minta|boleh|share|info(in)?)\b[^.!\n]{0,30}\balamat\w*\b[^.!\n]{0,60}\?|\balamat\w*\b[^.!\n]{0,30}\b(pengiriman|lengkap\w*|kakak)\b[^.!\n]{0,40}\?|\bdikirim\s+ke\s+mana\b[^.!\n]{0,20}\?/i;

export function askedForAddress(reply: string | null | undefined): boolean {
  return ADDRESS_ASK.test(reply ?? "");
}

/**
 * A delivery figure the bot made up (owner follow-up, 2026-11-16: the real
 * estimate comes from a person): a sentence about delivery carrying an
 * amount no approved answer it cites states — "ongkir ke Bandung sekitar
 * 50rb". The COD answer's own Rp180.000 is vouched by that answer.
 */
const DELIVERY_WORD =
  /\b(ongkir\w*|ongkos|kirim\w*|dikirim|pengiriman\w*|cod|kurir|ekspedisi|transport\w*|antar\w*)\b/i;

export function deliveryFigureUnvouched(
  message: string,
  approvedTexts: readonly string[],
): boolean {
  const vouched = new Set(moneyAmounts(approvedTexts.join("\n")));
  return message
    .split(/(?<=[.!?])\s+|\n/)
    .filter((sentence) => DELIVERY_WORD.test(sentence))
    .some((sentence) => moneyAmounts(sentence).some((v) => !vouched.has(v)));
}

/**
 * Warranty, guarantee, "kalau rusak gimana?" (owner, 2026-11-16 — this
 * REVERSES answering warranty from the approved answers: a person does now).
 */
const WARRANTY =
  /\b(garansi|garansinya|garansian|bergaransi|warranty|guarantee|human\s*error)\b|\b(kalau|kalo|klo|kl|jika|misal|seandainya)\s+(nanti\s+)?(rusak|error|bermasalah|mati|kenapa[-\s]?kenapa)\b/i;

/**
 * Servicing a unit and what it costs (owner, 2026-11-16): "ganti baterai
 * berapa?", "bisa servis di sini?", "pernah diservis?". Not "customer
 * service", which is asking for a person.
 */
const SERVICE =
  /(?<!customer\s)\b(servis|servisan|service|diservis|diservice|reparasi|perbaikan|benerin|dibenerin|betulin|perbaiki|diperbaiki)\b|\bganti\s+(baterai|batre|battery|layar|lcd|keyboard|keycap|keycaps|ssd|engsel|charger|port|speaker|trackpad|casing|body)\b|\b(upgrade|tambah)\s+(ram|ssd|storage)\b/i;

/**
 * Something the customer already bought here (owner, 2026-11-16): "unit
 * yang saya beli kemarin …", "pembelian saya". A fault in it is a complaint
 * (above); anything else is a person's too. "Aku beli disini aja" is a buyer.
 */
const PAST_PURCHASE =
  /\b(yang|yg|unit|laptop|macbook|barang)\s+(yang\s+|yg\s+)?(saya|aku|sy|gw|gue)\s+beli\b|\b(saya|aku|sy|gw|gue)\s+(udah|sudah|udh|sdh|pernah)\s+beli\s+(di\s*sini|disini|di\s+(toko\s+)?(kakak|kalian|sini))\b|\b(saya|aku|sy|gw|gue)\s+beli\s+(kemarin|kemaren|minggu\s+lalu|bulan\s+lalu|tahun\s+lalu|waktu\s+itu|sebelumnya)\b|\b(kemarin|kemaren|minggu\s+lalu|bulan\s+lalu|tahun\s+lalu)\s+(saya|aku|sy|gw|gue)\s+(udah\s+|sudah\s+)?beli\b|\bpembelian(ku|\s+(saya|aku|sebelumnya|kemarin|kemaren))\b|\bbeli\s+di\s*sini\s+(kemarin|kemaren|minggu|bulan|tahun)\b/i;

/**
 * Does the customer ask to SEE photos (owner, 2026-11-16: photos go only
 * when asked)? "minta foto", "ada fotonya?", "pic nya", "real pic". Not a
 * video — that is a call for a person — and not "lihat langsung", a visit.
 */
const ASKS_PHOTOS =
  /\b(foto|fotonya|poto|potonya|photo|photos|gambar|gambarnya|pic|pics|pict|picture|pictures|real\s*pic|penampakan|penampakannya|wujud|wujudnya)\b/i;

/**
 * "Boleh liat MacBook Pro 16" M1 Pro?" (owner's test, 2026-11-30): to SEE a
 * named unit, in a chat, is to ask for its photos. Only when the words name
 * a unit, and never "liat langsung" / "ke toko" (a visit) or a list
 * ("liat khusus M", "liat pricelist", "yang ada apa aja").
 */
const SEE_WORD = /\b(liat|lihat|liatin|lihatin|intip)\b/i;
const NAMES_UNIT =
  /\b(macbook|mbp|mba|air|pro|imac|mac\s*mini|ipad|m[1-5]|i[3579]|20[12]\d)\b/i;
const NOT_PHOTOS =
  /\b(langsung|ke\s+toko|di\s+toko|datang|dateng|mampir|visit|pl|pricelist|price\s*list|list|daftar|katalog|harga|stok|stock|khusus|semua|yang\s+ada|yg\s+ada|apa\s+aja|apa\s+saja)\b/i;

export function asksForPhotos(
  text: string,
  opts: {
    /**
     * A unit was just shown in this chat (2026-11-30: "Coba om liat
     * penampakan nya" right after the Air 2018 was quoted). "Liat dong" then
     * means THAT unit's photos, though the words name none.
     */
    readonly unitInFocus?: boolean;
  } = {},
): boolean {
  if (ASKS_PHOTOS.test(text)) return true;
  return (
    SEE_WORD.test(text) &&
    (NAMES_UNIT.test(text) || opts.unitInFocus === true) &&
    !NOT_PHOTOS.test(text)
  );
}

/**
 * A reply that brings up an admin, CS or customer service (owner,
 * 2026-11-16: the bot never offers or mentions one on its own; only when the
 * customer asks for a person does it say it will connect them).
 */
const ADMIN_WORD = /\b(admin|adminnya|mimin|cs|customer\s*service)\b/i;

export function mentionsAdmin(text: string): boolean {
  return ADMIN_WORD.test(text);
}

/** The reply with every sentence that names an admin taken out. */
export function withoutAdminMention(text: string): string {
  return text
    .split("\n")
    .map((line) =>
      line
        .split(/(?<=[.!?…])\s+/)
        .filter((sentence) => !mentionsAdmin(sentence))
        .join(" "),
    )
    .filter((line) => line.trim() !== "")
    .join("\n")
    .trim();
}

const ORDER_PAYMENT =
  /\b(sudah|udah|udh|sdh)\s*(?:(?:saya|aku|sy|gw|kami)\s+)?(transfer|tf|bayar|kirim\s*bukti)|\bbukti\s*(transfer|tf|bayar|pembayaran)(?:nya)?\b|\b(no\.?\s*)?resi\b|\btracking\b|\blacak\b|\bpesanan\s*(saya|aku|sy)\b|\binvoice\b/i;

/**
 * A question about what a model IS — its chip, memory, storage, screen, year,
 * or how two compare — which the catalogue can answer without a shelf.
 */
const SPEC =
  /\b(ram|ssd|storage|memori|memory|penyimpanan|chip|prosesor|processor|layar|tahun|inch|inci|core|gpu|cpu|spek|spesifikasi|spec|specs|varian|konfigurasi|bedanya|beda|perbedaan|vs|versus)\b/i;

export interface Route {
  readonly topic: HandoffTopic;
  /** For the log and the staff summary: which rule fired. */
  readonly rule: string;
}

/** The message kinds a person must look at: what `hasMedia` means. */
const MEDIA_TYPES: ReadonlySet<string> = new Set([
  "image",
  "video",
  "audio",
  "document",
]);

/**
 * Did the batch carry a photo, video, voice note or document? Not a reaction,
 * a sticker, a location or a contact (2026-11-05: counting every non-text
 * message as media handed a customer's plain questions over as "Photo or
 * file"; the gateway forwards all of those kinds).
 */
export function carriesMedia(
  batch: readonly { readonly msgType: string }[],
): boolean {
  return batch.some((m) => MEDIA_TYPES.has(m.msgType));
}

/**
 * The hand-over the message itself demands, or null when the model may try.
 *
 * `hasMedia`: the batch carried a photo, video, voice note or document.
 * Somebody sent the shop a picture of a machine, a transfer slip or a
 * damaged screen, and every one of those needs eyes.
 */
export function routeMessage(
  text: string,
  opts: {
    hasMedia?: boolean;
    /** What the bot may do for itself. Defaults to the 2026-09-18 design. */
    capabilities?: AgentCapabilities;
    /**
     * The bot's previous reply showed units (`lastShownUnits`). "Bisa nego?",
     * "kalo 14jt gimana?" and "mau ambil yang M2" are about THOSE units then,
     * and a person takes them; with nothing shown they are a customer
     * starting out, and the bot answers (2026-10-27).
     */
    shown?: boolean;
    /**
     * This chat has already been sent photos (2026-11-16). Asking for more
     * detail than those is a person's; before any, it is a photo request.
     */
    photosSent?: boolean;
    /**
     * The bot's last reply asked for the delivery address (`askedForAddress`,
     * 2026-11-16 follow-up). A message about sending is its own context.
     */
    deliveryContext?: boolean;
    /** The batch carried a WhatsApp location. */
    hasLocation?: boolean;
  } = {},
): Route | null {
  const can = opts.capabilities ?? PARALLEL_CAPABILITIES;
  const shown = opts.shown === true;
  /*
   * A photo, a video, a voice note or a document still goes to a person, with
   * `photos` on or off. The capability is about the shop SENDING its own
   * pictures of a unit; a picture the CUSTOMER sent is a transfer slip, a
   * cracked screen or a machine they want valued, and every one of those needs
   * eyes.
   */
  const t = text.toLowerCase();
  // A DP proof, as words or as a photo captioned with them (2026-10-27).
  if (saysDpPaid(t)) return { topic: "order_payment", rule: "dp_proof" };
  // Asking for a person (owner, 2026-10-28): always a person, whatever the
  // bot could answer — and an alert to staff on WhatsApp with it.
  if (asksForPerson(t)) return { topic: "human", rule: "person" };
  if (opts.hasMedia) return { topic: "media", rule: "media" };
  if (SELL_TO_SHOP.test(t)) return { topic: "sell_to_shop", rule: "sell" };
  if (TRADE_IN.test(t)) return { topic: "trade_in", rule: "trade_in" };
  if (
    COMPLAINT_WORD.test(t) ||
    (FAULT.test(t) &&
      MINE.test(t) &&
      !(SHOPPING.test(t) && !FROM_THIS_SHOP.test(t)))
  )
    return { topic: "complaint", rule: "complaint" };

  const product = PRODUCT.test(t);
  const money = MONEY.test(t);

  if (ORDER_PAYMENT.test(t))
    return { topic: "order_payment", rule: "order_payment" };
  // What a person takes, whatever the bot could read (owner, 2026-11-16).
  const handover = handoverCase(t, opts.photosSent === true);
  if (handover) return handover;
  /*
   * Negotiation goes to a person whatever the bot can read, and that is a
   * decision rather than an oversight: a discount is the owner's to give, and
   * a bot that has the price in front of it is a bot one message away from
   * discounting it. An OFFER counts as negotiating even without the word
   * "nego": "kalau 7jt boleh?" names a figure the customer wants to pay.
   *
   * Any bargaining word at all (2026-10-27, later), with or without a unit
   * beside it. Still not "ada yang lebih murah?", "kemahalan", "turun harga
   * gak?" or "kalo yang 12 jutaan ada?": those ask for a cheaper unit or an
   * answer, and the bot gives one.
   */
  const bargain = t.replace(NOT_A_BARGAIN, " ");
  if (BARGAIN.test(bargain) || NEGOTIATION.test(bargain))
    return { topic: "negotiation", rule: "negotiation" };
  const budget = BUDGET.test(t);
  if (!budget && money && OFFER.test(t))
    return { topic: "negotiation", rule: "offer" };
  if (!budget && (shown || product) && OFFER_ON_UNIT.test(t))
    return { topic: "negotiation", rule: "offer" };
  // Keep it for me / a DP / I'll take it / send the account: the next step
  // is a person closing the sale (2026-10-27). Not a booking — the bot never
  // holds — and not "mau beli macbook" or "cara bayarnya?", which it answers.
  // How to buy, or buying online: the bot sends the listing (2026-10-28).
  // Ahead of KEEP and CLOSE, which read "checkout" as committing.
  if (asksBuyOnline(t) && !KEEP.test(t.replace(NOT_A_KEEP, " "))) return null;
  if (KEEP.test(t.replace(NOT_A_KEEP, " ")))
    return { topic: "closing", rule: "keep" };
  if (CLOSE.test(t) || (shown && COMMIT_SHOWN.test(t)))
    return { topic: "closing", rule: "buy" };
  // A real address, once delivery is what is being talked about: a person
  // estimates the ongkir (owner follow-up, 2026-11-16). The cost QUESTION
  // before it is the bot's.
  if (
    (opts.deliveryContext === true || DELIVERY_TALK.test(t)) &&
    (ADDRESS.test(t) || opts.hasLocation === true)
  )
    return { topic: "shipping_quote", rule: "address" };
  if (can.stock) {
    // The shelf is readable; each of the other switches still decides its
    // own kind of question (owner ask 2026-09-29).
    if (!can.price && (asksPrice(t) || money))
      return { topic: "price", rule: "price_off" };
    if (!can.photos && PHOTO_REQUEST.test(t))
      return { topic: "photos", rule: "photos_off" };
    if (!can.reserve && (RESERVATION.test(t) || CANCEL_BOOKING.test(t)))
      return { topic: "reservation", rule: "reservation_off" };
    return null;
  }
  if (BATTERY.test(t)) return { topic: "unit_details", rule: "battery" };
  if (product) {
    if (asksPrice(t)) return { topic: "price", rule: "price+product" };
    if (UNIT_DETAILS.test(t))
      return { topic: "unit_details", rule: "details+product" };
    if (STOCK.test(t)) return { topic: "stock", rule: "stock+product" };
    // "air m2 ram-nya berapa?" is about the model, and the catalogue answers
    // it. Anything else about a named machine — "ada m2?", "yang i5 aja",
    // "air m1 8/256" in answer to "tipe apa, kak?" — is a question about the
    // shelf.
    if (!SPEC.test(t)) return { topic: "stock", rule: "product" };
  }
  if (!can.reserve && RESERVATION.test(t))
    return { topic: "reservation", rule: "reservation" };
  // A budget with no machine named is a request to pick one out of today's
  // shelf. With `stock` the bot can do exactly that, and it is the most
  // useful thing it does.
  if (money) return { topic: "recommendation", rule: "budget" };
  return null;
}

/**
 * The cases the owner listed on 2026-11-16 that a person takes: servicing and
 * past purchases, warranty, a video or phone call, a unit's defects and more
 * detailed photos once photos were sent, and a delivery cost. Lower-case text.
 */
function handoverCase(t: string, photosSent: boolean): Route | null {
  if (PAST_PURCHASE.test(t)) return { topic: "service", rule: "past_purchase" };
  if (SERVICE.test(t)) return { topic: "service", rule: "service" };
  if (WARRANTY.test(t)) return { topic: "warranty_claim", rule: "warranty" };
  if (VIDEO_CALL.test(t)) return { topic: "video_call", rule: "video_call" };
  if (PHONE_CALL.test(t)) return { topic: "video_call", rule: "phone" };
  if (VIDEO_OF_UNIT.test(t)) return { topic: "video_call", rule: "video" };
  if (photosSent && PHOTO_DETAIL.test(t))
    return { topic: "unit_details", rule: "photo_detail" };
  // "Kalo yg lecet harganya berapa?" names a unit by its condition and asks
  // its PRICE, which is on the shelf (MR01 re-test, 2026-11-23). Only a
  // question about the defect itself is a person's.
  if (DEFECT.test(t.replace(NOT_A_DEFECT, " ")) && !DEFECT_AS_NAME.test(t))
    return { topic: "unit_details", rule: "defect" };
  return null;
}

/**
 * Wants to buy — keeping a unit, taking one, or just "mau beli macbook" and
 * "cara bayarnya?" (2026-10-27). A LEAD signal for the rules bot's score; the
 * hand-over is `routeMessage`'s narrower reading.
 */
export function asksToBuy(text: string): boolean {
  const t = text.toLowerCase();
  return (
    KEEP.test(t.replace(NOT_A_KEEP, " ")) || CLOSE.test(t) || BUY_INTENT.test(t)
  );
}

/** Whether a message names a specific machine. Exported for the prompt hint. */
export function mentionsProduct(text: string): boolean {
  return PRODUCT.test(text.toLowerCase());
}

// --- what the bot may send ---------------------------------------------------

/**
 * Every rupiah figure in a text, as whole rupiah in digits, with where it sits.
 *
 * "Rp180.000", "180.000", "180rb", "7,5jt", "7.5 juta", "11,925jt" and a bare
 * "7500000" all count — the short forms are how the bot writes a price since
 * 2026-10-27, and each is read as exactly that figure. The bare run of digits is new (2026-09-29): before it, a reply
 * writing a price without separators was never checked at all.
 */
function amountSpans(
  text: string,
): Array<{ value: string; start: number; end: number }> {
  const out: Array<{ value: string; start: number; end: number }> = [];
  const pattern =
    /(?:rp\.?\s*)?(\d+(?:[.,]\d{1,3})?)\s*(jt|juta|jtan|rb|ribu|k)\b|rp\.?\s*(\d{1,3}(?:[.,]\d{3})+|\d+)|(\d{1,3}(?:[.,]\d{3})+)|\b(\d{6,})\b/gi;
  for (const m of text.matchAll(pattern)) {
    let value: number;
    if (m[1] !== undefined) {
      const unit = (m[2] ?? "").toLowerCase();
      const scale = unit.startsWith("j") ? 1_000_000 : 1_000;
      // "11,925jt" is a decimal; "1.500rb" groups thousands.
      const digits =
        !unit.startsWith("j") && /[.,]\d{3}$/.test(m[1])
          ? m[1].replace(/[.,]/g, "")
          : m[1].replace(",", ".");
      value = Math.round(Number(digits) * scale);
    } else {
      value = Number((m[3] ?? m[4] ?? m[5] ?? "").replace(/[.,]/g, ""));
    }
    if (!Number.isFinite(value) || value <= 0) continue;
    const start = m.index ?? 0;
    out.push({ value: String(value), start, end: start + m[0].length });
  }
  return out;
}

const amounts = (text: string): string[] =>
  amountSpans(text).map((a) => a.value);

/**
 * Every rupiah figure in a text, in order, as whole rupiah — the same reading
 * `checkReply` and `parseAskPrice` use, for the rule-based reader (rules/).
 */
export function moneyAmounts(text: string): number[] {
  return amountSpans(text.toLowerCase()).map((a) => Number(a.value));
}

/**
 * The figure a customer is offering, in whole rupiah, or null.
 *
 * The largest figure a person would plausibly pay for a unit — at least
 * Rp100.000 — because "7,5jt aja, kirim 2 hari ya" names one price and one
 * number that is not money. Read by code, never by the model: the offer on a
 * negotiation is what a staff member acts on, and a model asked to extract it
 * will sometimes round it (owner ask 2026-09-29).
 */
export function parseAskPrice(text: string): bigint | null {
  const values = amountSpans(text.toLowerCase())
    .map((a) => Number(a.value))
    .filter((v) => v >= 100_000 && v < 1_000_000_000);
  if (values.length === 0) return null;
  return BigInt(Math.max(...values));
}

/**
 * The words that name WHICH unit: a chip, a family, a year. Two sentences
 * that name different ones are about different units — which is what the
 * price and availability checks below compare.
 */
const MODEL_TOKEN =
  /\b(m[1-5]|i[3579]|20[0-3]\d|air|pro|max|mini|imac|ipad|iphone|watch|airpods|studio|ultra)\b/gi;

export function modelTokens(text: string): string[] {
  return [
    ...new Set([...text.toLowerCase().matchAll(MODEL_TOKEN)].map((m) => m[1]!)),
  ];
}

/** Words that tell a customer a unit is there to be bought. */
const AVAILABILITY =
  /\b(ready|redi|tersedia|masih\s*ada|stok(nya)?\s*(ada|masih)|ada\s*stok|in\s*stock|available)\b|\b(unit|stok)(nya)?\s+(masih\s+)?ada\b|\bbisa\s+(langsung\s+)?(diambil|dikirim|dibeli)\b(?!\s+(foto|fotonya|gambar|dulu|via|lewat|detail|data))/i;

/**
 * "Ada", except where it introduces what a MODEL comes in — "ada varian
 * 8/256", "ada pilihan warna" — which is the catalogue talking, not the shelf.
 */
const ADA_ON_SHELF =
  /\bada\b(?=\s*(?:$|[.,!?;:)]|(?:kak|kakak|kok|ya|yaa|nih|dong|sih|juga|lagi|lho|kan|banget|stok|stock|unit|ready)\b|(?:macbook|mac|air|pro|imac|ipad|iphone|mini|studio|m[1-5]|i[3579]|20[0-3]\d)\b|1[1-6]\s*(?:"|”|inch|in\b|-inch)|\d{1,2}\s*gb\b|\d{1,2}\s*\/\s*\d{3}))/i;
/*
 * A positive list since the MR01 re-test (2026-11-23), where the negative one
 * let a model's FEATURES through as claims about the shelf: "Pro ada
 * kipasnya", "M2 ada MagSafe", "M1 Pro ada di MacBook Pro 14"". Each was a
 * good answer refused twice and replaced by "Untuk stok unitnya nanti tim kami
 * konfirmasi". "Ada" is the shelf only when what follows it is the end of the
 * clause, a particle, the words stok / unit / ready, or a machine.
 */

/**
 * Does this sentence tell somebody a unit is there? "Ada" alone is how an
 * Indonesian says yes to anything ("bisa COD?" — "ada kak"), so it only
 * counts when the sentence names a unit: "Ada kak Air M3 16/512 nya".
 */
/**
 * A sentence with its promise-to-notify half taken off: "nanti kami kabarin
 * kalau Air M3 segel sudah ready" says nothing about the shelf today — it is
 * the offer the conduct rules ask for — and reading its "ready" as a claim
 * turned a customer's "dipertimbangkan dulu ya" into a hand-over
 * (2026-12-01). Only the conditional half goes: "Air M2 ready kak, nanti aku
 * kabarin kalau ada yang lain" is still a claim about the M2.
 */
const CONDITIONAL = /\b(?:kalau|kalo|klo|jika|begitu|setelah)\b[^.?!\n]*/i;
export function withoutConditional(sentence: string): string {
  const m = CONDITIONAL.exec(sentence);
  if (!m) return sentence;
  const before = sentence.slice(0, m.index);
  const promise =
    /\b(?:sudah|udah|dah)\s+(?:ready|redi|tersedia|masuk|ada)\b/i.test(m[0]) ||
    /\b(?:kabarin|kabari|kabarkan|infoin|kasih\s+(?:tahu|tau))\b/i.test(before);
  return promise ? before : sentence;
}

/**
 * A customer wrapping up — thinking it over, saying thanks or ok — with no
 * question in it (2026-12-01: "Okeh kak di pertimbangkan dulu ya" was handed
 * to a colleague with "Untuk yang ini nanti tim kami konfirmasi ya kak").
 * Such a message never needs a person.
 */
const CLOSING =
  /\b(?:pertimbang\w*|dipertimbangkan|pikir(?:-pikir)?\s+dulu|mikir\s+dulu|dipikir\w*|diskusi\w*\s+dulu|rundingan\s+dulu|tanya\s+(?:istri|suami|ortu|orang\s*tua|bos)|(?:lihat|liat)\s+dulu|nanti\s+(?:aku|saya|sy)?\s*(?:kabarin|kabari|hubungi|chat|info)|makasih|terima\s*kasih|trims|thanks|thx|ok(?:e|ey|eh|ay)?|oke+h?|siap|sip|baik)\b/i;
export function isClosingAck(text: string): boolean {
  const t = text.trim();
  if (t === "" || /\?/.test(t)) return false;
  if (
    /\b(?:berapa|brp|apa|apakah|gimana|bagaimana|kapan|dimana|di\s*mana|mana|bisa|boleh|ada|ready|minta|kirim|mau)\b/i.test(
      t,
    )
  )
    return false;
  return t.split(/\s+/).length <= 12 && CLOSING.test(t);
}

function claimsAvailability(sentence: string): boolean {
  return (
    AVAILABILITY.test(sentence) ||
    (ADA_ON_SHELF.test(sentence) &&
      (modelTokens(sentence).length > 0 || /\b\d{1,2}\s*gb\b/i.test(sentence)))
  );
}

/**
 * Words saying a unit is NOT there. A sentence that says what is gone and
 * then what is ready — "Air M3-nya lagi kosong kak, yang ready Air M2" — is
 * the out-of-stock reply the owner asked for (2026-10-27), and only the part
 * from the availability word on is a claim about the shelf.
 */
const OUT_OF_STOCK =
  /\b(kosong|habis|sold\s*out|out\s*of\s*stock|not\s*in\s*stock|tidak\s*ada|belum\s*ada|gak\s*ada|ga\s*ada|nggak\s*ada|(?:belum|blm|tidak|tdk|gak|ga|gk|nggak|ngga|enggak|engga)\s+(?:ready|redi|tersedia|available))\b/i;

/**
 * The words after the last "kosong" in a clause: "Air M3 kosong, yang ready
 * Air M2 Rp11.000.000" prices the M2, not the M3.
 */
function afterOutOfStock(clause: string): string {
  let end = -1;
  for (const m of clause.matchAll(new RegExp(OUT_OF_STOCK.source, "gi")))
    end = (m.index ?? 0) + m[0].length;
  return end < 0 ? clause : clause.slice(end);
}

/** Where the availability claim in a sentence starts. */
function claimStart(sentence: string): number {
  const at = [AVAILABILITY.exec(sentence), ADA_ON_SHELF.exec(sentence)]
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => m.index);
  return at.length ? Math.min(...at) : 0;
}

/**
 * One unit or one model a stock lookup returned THIS turn, as a fact rather
 * than as text (2026-09-29). The old check searched the lookup's JSON for the
 * word "available" — which `{"available": false}` contains.
 */
export interface StockFact {
  /** How the shop names it: "MacBook Air M1 8/256". */
  readonly label: string;
  /** The unit's serial, when the lookup returned one unit (2026-11-09). */
  readonly serial?: string;
  /** Sellable right now. */
  readonly available: boolean;
  /** Whole rupiah, digits only — the unit's price, or a model's range ends. */
  readonly prices: readonly string[];
  /**
   * How many sellable units of this variant the shelf holds, when the lookup
   * counted them (`left`, 2026-10-27). The only thing that may say "tinggal
   * 1 unit".
   */
  readonly count?: number;
  /**
   * The variant's own marketplace listings, when the lookup returned them
   * (2026-10-28). A reply may send these links and no others.
   */
  readonly links?: readonly string[];
  /**
   * How many of the shop's own photos the unit has, when the lookup counted
   * them (2026-10-27). "Mau lihat fotonya?" may be offered only where one of
   * the units has some (`offersPhotos`, converse.ts).
   */
  readonly photos?: number;
}

/**
 * A reply offering to SHOW photos: "Mau lihat fotonya kak?", "aku kirimin
 * fotonya ya", "Want to see photos?". Not "fotonya belum ada" — saying there
 * are none is not an offer.
 */
const PHOTO_OFFER =
  /\b(mau|boleh|perlu|pengen|ingin)\s+(aku\s+|saya\s+|kami\s+)?(lihat|liat|dikirim(in|kan)?|kirim(in|kan)?)\s+(foto|poto|gambar|video)(-?nya)?\b|\b(aku|saya|kami)\s+(kirim(in|kan)?|share)\s+(foto|poto|gambar)(-?nya)?\b|\b(see|send)\s+(you\s+)?(some\s+|the\s+)?(photos?|pictures?|pics?)\b/i;

/** Does this sentence offer to show the customer photos? */
export function offersPhotos(text: string): boolean {
  return PHOTO_OFFER.test(text);
}

/**
 * Take an offer of photos out of a reply whose units have none (2026-10-27:
 * "Mau lihat fotonya kak?" about an iPad nobody had photographed). The
 * sentence goes, and when no question is left the visit question takes its
 * place — the next rung of the same ladder. Pure; returns the text unchanged
 * when nothing in it offers photos.
 */
export function withoutPhotoOffer(
  message: string,
  visitQuestion = "Mau datang lihat langsung kak, kapan enaknya?",
): string {
  if (!offersPhotos(message)) return message;
  const kept = message
    .split("\n")
    .map((line) =>
      line
        .split(/(?<=[.!?…])\s+/)
        .filter((sentence) => !offersPhotos(sentence))
        .join(" "),
    )
    .filter(
      (line, i, all) =>
        line.trim() !== "" || (i > 0 && all[i - 1]!.trim() !== ""),
    )
    .join("\n")
    .trim();
  return kept.includes("?")
    ? kept
    : `${kept}${kept ? "\n" : ""}${visitQuestion}`;
}

export type ReplyProblem =
  | "EMPTY"
  | "NO_SOURCE"
  | "UNKNOWN_SOURCE"
  | "AMOUNT_NOT_IN_SOURCE"
  | "AVAILABILITY_NOT_IN_SOURCE"
  | "DISCOUNT_OFFERED"
  | "LINK_INVENTED"
  | "COMMITMENT_CLAIMED"
  | "URGENCY_INVENTED"
  | "FACT_NOT_IN_SOURCE"
  | "UNKNOWN_UNIT"
  | "STAFF_NOTE"
  | "STOCK_DENIED"
  | "PROMISE_UNFILED"
  | "TOO_LONG"
  | "WRONG_LANGUAGE";

/**
 * A reply that offers to bargain (owner, 2026-10-27: *"for negotiating it
 * should be handled by human"*): "bisa kurang", "masih bisa nego", "aku kasih
 * diskon", "ada harga khusus", "best price", "bisa dikurangin". The bot never
 * negotiates and never offers or promises a discount — a lower price is the
 * owner's to give — so such a draft is refused whatever it cites. The approved
 * answer about "harga net" ends on "best price khusus", which is exactly why
 * the source does not vouch for it.
 *
 * Saying NO is not an offer: "harganya sudah net, belum bisa nego" and "tidak
 * ada diskon" pass (`NEGATED_BEFORE`). Nor is the hand-over line "Untuk nego
 * harganya aku tanyain ke owner dulu" — "nego" counts only after a "bisa".
 */
const DISCOUNT_OFFER =
  /\b(?:bisa|boleh|dapat|dapet|dpt)\s+(?:aku\s+|kami\s+|saya\s+)?(?:di\s*)?(?:nego\w*|kurang(?!\s+(?:dari|lebih))\w*|potong\w*|turun\w*|tawar\w*|murah(?:in|kan)|diskon\w*)|\bharga\s+(?:khusus|spesial|special|teman|temen|nego|miring)\b|\bbest\s*price\b|\b(?:diskon|potongan|korting|cashback)\w*|\b(?:di)?(?:kurangin|kurangi|turunin|turunkan|murahin|murahkan|diskonin)\b/gi;

/** "tidak", "belum", "gak" … just before an offer word turns it into a no. */
const NEGATED_BEFORE =
  /\b(?:tidak|tdk|gak|ga|gk|nggak|ngga|enggak|engga|ndak|belum|blm|bukan|tanpa)\b[^.?!\n]{0,12}$/i;

/**
 * The shop has done something for the customer (2026-11-06, audit A1): a DP
 * received, a unit held, a booking confirmed, an order sent. Only a person
 * does those, so a draft saying one happened is refused whatever it cites —
 * the real ones are sent by code (the booking line, the approval message).
 */
const COMMITMENT =
  /\b(?:dp|pembayaran|bayaran|transfer|tf|uang|dana)(?:-?\w+)?\s+(?:\w+\s+){0,2}?(?:sudah|udah|udh|sdh|telah)\s+(?:\w+\s+){0,1}?(?:di|ter)?-?(?:terima|masuk)\b|\b(?:sudah|udah|udh|sdh|telah)\s+(?:\w+\s+){0,2}?(?:di|ter)?-?(?:terima|masuk)\s+(?:\w+\s+){0,1}?(?:dp|pembayaran|transfer|tf|uang|dana)\w*|\b(?:sudah|udah|udh|sdh|telah)\s+(?:\w+\s+){0,2}?(?:di|ter)?-?(?:tahan|keep\w*|amankan|konfirmasi\w*|booking|book|reservasi|lunas)\b|\b(?:pesanan|order|unit|barang|paket)\w*\s+(?:\w+\s+){0,2}?(?:sudah|udah|udh|sdh|telah)\s+(?:\w+\s+){0,1}?(?:di|ter)?-?kirim\b|\bterkonfirmasi\b|\b(?:dikirim|terkirim)\s+hari\s+ini\b/gi;

/** "kalau", "nanti", "setelah" … before a commitment: a condition, not a claim. */
const CONDITIONAL_BEFORE =
  /\b(?:kalau|kalo|klo|kl|jika|bila|nanti|setelah|sesudah|begitu|habis|abis|once|after|if)\b[^.?!\n]{0,30}$/i;

function claimsCommitment(message: string): boolean {
  return claimPhrase("COMMITMENT_CLAIMED", message, []) !== null;
}

/**
 * Pressure the shelf never vouched for (2026-11-06, audit A7): "buruan",
 * "terbatas", "unit terakhir", "laris". The one honest form is "tinggal 1
 * unit", checked against the count below. An approved answer that uses the
 * word itself ("Intel: update terbatas") vouches for it.
 */
const URGENCY =
  /\b(?:buruan|buru-buru|(?:stok|stock|unit|jumlah)(?:nya)?\s+(?:sangat\s+|cuma\s+)?terbatas|laris(?:\s+manis)?|kehabisan|keburu\s+habis|cepat\s+habis|cepet\s+abis|(?:unit|stok|stock)\s+(?:yang\s+)?terakhir)\b/gi;

/**
 * Facts the bot said from its own memory in the 27–29 Oct chats (audit A8,
 * production review §2): battery life in hours, "original / belum
 * diganti", ex-iBox or international, screen defects, a warranty term, a
 * street address. Each must appear in a source the turn cites; negation does
 * not excuse one — "gak ada whitespot" was as invented as the opposite.
 */
const UNVOUCHED_FACTS: readonly RegExp[] = [
  // A warranty term is vouched by a source naming the warranty and the term:
  // "Garansi dari kami 1 bulan" vouches for "garansi 1 bulan".
  /\bgaransi\s+(\d+\s*(?:hari|minggu|bulan|tahun))\b/gi,
  // Hours of battery life — not a date or a time ("2026 jam 14.00", "tanggal 7 jam 2").
  /\b\d+(?:\s*[-–]\s*\d+)?\s*jam\b(?!\s*\d)/gi,
  /\bjl\.?\s+\w+/gi,
  /\b(?:original|ori)\b/gi,
  /\bbelum\s+(?:pernah\s+)?(?:di)?ganti\b/gi,
  /\b(?:ex[\s-]*)?ibox\b|\binter\b/gi,
  // An Apple / "resmi" warranty on a unit (MR01 re-test round 4: "garansi
  // Apple sampai Desember", "garansi resmi Apple International").
  /\bwhite\s*spot\b|\bdead\s*pixel\b/gi,
  // An instalment scheme staff do not offer. What staff tell customers
  // (account check 2026-12-28, #2 #47 #58): a credit card, Kredivo or
  // Spaylater, checked out on Shopee, where the tenor is chosen. Anything
  // else — another provider, a tenor or a rate — is refused unless a source
  // says it.
  /\b(?:akulaku|home\s*credit|indodana|atome|gopay\s*later|tenor\s+\d+\s*(?:bulan|bln|x))\b|\bcicilan\s+0\s*%/gi,
];

const squash = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();

/** The first word of `re` in the reply that no source contains, if any. */
function unvouched(
  message: string,
  re: RegExp,
  sources: readonly string[],
): string | null {
  const known = sources.map(squash);
  for (const m of message.matchAll(re)) {
    // A pattern with a group names the part a source must hold, beside the
    // pattern's first word ("garansi" … "1 bulan").
    const said = squash(m[1] ?? m[0]);
    const lead = m[1] ? squash(m[0]).split(" ")[0]! : null;
    if (
      !known.some(
        (k) => k.includes(said) && (lead === null || k.includes(lead)),
      )
    )
      return m[0];
  }
  return null;
}

/**
 * The words a refused draft used, for the retry note and the staff task
 * ("you wrote 'sudah aku tahan'"), or null when the problem has none.
 */
export function claimPhrase(
  problem: ReplyProblem,
  message: string,
  sourceTexts: readonly string[],
): string | null {
  if (problem === "COMMITMENT_CLAIMED") {
    for (const m of message.matchAll(COMMITMENT)) {
      const start = m.index ?? 0;
      const before = message.slice(Math.max(0, start - 36), start);
      // "Transfernya sudah masuk kak?" asks; it claims nothing.
      const end = message.slice(start + m[0].length).match(/[.!?\n]/)?.[0];
      if (end === "?") continue;
      if (!NEGATED_BEFORE.test(before) && !CONDITIONAL_BEFORE.test(before))
        return m[0];
    }
    return null;
  }
  if (problem === "URGENCY_INVENTED")
    return unvouched(message, URGENCY, sourceTexts);
  if (problem === "FACT_NOT_IN_SOURCE") {
    for (const re of UNVOUCHED_FACTS) {
      const hit = unvouched(message, re, sourceTexts);
      if (hit !== null) return hit;
    }
  }
  return null;
}

const ENGLISH_WORDS = new Set(
  "the we have is are what what's for you your can find that this with our maybe would like which how there it's it of to starting from at help looking cheapest i get more on please hello hi".split(
    " ",
  ),
);
const INDONESIAN_WORDS = new Set(
  "kak kakak ada yang mau buat untuk aku kita ya sih dan atau mulai dari bisa lagi apa berapa harga sama juga nggak gak ga ini itu di ke tapi kalau sudah belum boleh dong".split(
    " ",
  ),
);

/**
 * Whether a text reads as English rather than Indonesian (account check
 * 2026-12-28, #19: "1jt an" / "Ooh, okok 👍🙏" got "The cheapest MacBook we
 * have is…"). Counts function words, so a model name or "battery health" in
 * an Indonesian line does not tip it.
 */
export function looksEnglish(text: string): boolean {
  const words = text.toLowerCase().match(/[a-z']+/g) ?? [];
  let en = 0;
  let id = 0;
  for (const w of words) {
    if (ENGLISH_WORDS.has(w)) en += 1;
    else if (INDONESIAN_WORDS.has(w)) id += 1;
  }
  return en >= 3 && en > 2 * id;
}

/** Softer ways of inviting a bargain (audit A5, 2026-11-09). */
const SOFT_OFFER =
  /\bharga(?:nya)?\s+bisa\s+dibantu\b|\bbisa\s+disesuaikan\s+(?:sama|dengan|dgn)\s+budget|\bboleh\s+nawar\b|\bbisa\s+lebih\s+murah\s+kalau\b/gi;

/** Words after "kurang"/"turun" that make it about the price, or nothing at all. */
const PRICE_AFTER =
  /^\s*(?:$|[.,!?]|kak\b|ya\b|dikit\b|sedikit\b|lagi\b|kok\b|sih\b|nih\b|deh\b|harga|hrg|price|rp\b|\d)/i;

/**
 * "Kurangi brightness", "baterainya bisa kurang awet" are advice about the
 * unit, not a price (audit A5): a reduce-word counts only when nothing but
 * the price can be what is reduced. "Cashback dari bank" is the bank's.
 */
function aboutPrice(message: string, m: RegExpMatchArray): boolean {
  const word = m[0].toLowerCase();
  const after = message.slice((m.index ?? 0) + m[0].length);
  if (/cashback/.test(word))
    return !/^\w*\s+(?:dari\s+)?(?:bank|kartu)/i.test(after);
  if (!/kurang|turun/.test(word)) return true;
  if (PRICE_AFTER.test(after)) return true;
  // "bisa turun ke 10jt", "Harganya bisa turun kalau ambil 2": a figure or
  // the word harga in the same clause makes it a price (final review).
  const start = m.index ?? 0;
  const from = Math.max(
    0,
    ...[".", "!", "?", "\n"].map((c) => message.lastIndexOf(c, start) + 1),
  );
  const rest = message.slice(start);
  const stop = rest.search(/[.!?\n]/);
  const clause = message.slice(from, stop < 0 ? message.length : start + stop);
  return PRICE_CONTEXT.test(clause);
}

const PRICE_CONTEXT =
  /harga|hrg|price|\brp\s*\d|\d+(?:[.,]\d+)?\s*(?:jt|juta|rb|ribu|k)\b|\d{1,3}(?:[.,]\d{3}){2,}/i;

/** Does the reply offer a discount or invite a bargain? */
export function offersDiscount(message: string): boolean {
  for (const re of [DISCOUNT_OFFER, SOFT_OFFER]) {
    for (const m of message.matchAll(re)) {
      const before = message.slice(Math.max(0, (m.index ?? 0) - 24), m.index);
      if (!NEGATED_BEFORE.test(before) && aboutPrice(message, m)) return true;
    }
  }
  return false;
}

/**
 * "Tinggal 1 unit", "sisa 2", "only one left": a count of what is left
 * (2026-10-27, honest urgency). Captures the number.
 */
// A figure of money is not a count (2026-12-02: "masih sisa 2,5jt dari
// budget kakak" and "cuma 9,3jt" read as 2 and 9 units left).
const SCARCITY =
  /\b(?:tinggal|sisa|cuma|hanya|tersisa|only)\s+(\d+|satu|dua|tiga|one|two|three)(?![.,]\d|\d|\s*(?:jt|juta|jutaan|rb|ribu|k|m)\b)\s*(?:unit|pcs|biji|lagi|left)?\b|\blast\s+one\b/gi;
const NUMBER_WORD: Record<string, number> = {
  satu: 1,
  one: 1,
  dua: 2,
  two: 2,
  tiga: 3,
  three: 3,
};

/**
 * "Ada 5 unit", "ready 2 unit", "stoknya 4 unit": a count said outright
 * (2026-11-20). Only 1 or 2 may be said, and only the shelf's own.
 */
const STOCK_COUNT =
  /\b(?:ada|ready|redi|stok(?:nya)?|stock(?:nya)?|tersedia)\s+(\d+|satu|dua|tiga)\s*(?:unit|pcs|biji)\b/gi;

/** "Stoknya masih lumayan banyak" — the owner's words for 3 or more. */
const PLENTY =
  /\b(?:stok(?:nya)?|stock(?:nya)?|unit(?:nya)?)\s+(?:masih\s+)?(?:lumayan\s+|cukup\s+)?banyak\b|\bmasih\s+(?:lumayan|cukup)\s+banyak\b/i;

/**
 * The facts a sentence is about: those the units it names cover (narrowed by
 * an "8/256" when it gives one), or every available one when it names none.
 */
function namedFacts(
  sentence: string,
  available: readonly StockFact[],
): StockFact[] {
  const tokens = modelTokens(sentence);
  let named = tokens.length
    ? available.filter((f) => covers(f, tokens))
    : [...available];
  const specs = [...sentence.matchAll(/\b(\d{1,2})\s*\/\s*(\d{3,4})\b/g)].map(
    (x) => `${x[1]}/${x[2]}`,
  );
  if (specs.length) {
    const bySpec = named.filter((f) =>
      specs.some((sp) =>
        f.label.replace(/\s+/g, "").replace(/gb/gi, "").includes(sp),
      ),
    );
    if (bySpec.length) named = bySpec;
  }
  return named;
}

/** Longest message the bot may send. A WhatsApp reply, not a brochure. */
export const MAX_REPLY_CHARS = 1_500;

/** Sentence boundaries that leave "Rp7.500.000" whole. */
const sentences = (text: string): string[] =>
  text
    .split(/(?<=[!?\n])|(?<=\.)\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

/** Where the sentence holding `pos` begins. A dot counts only before a space. */
function clauseStart(text: string, pos: number): number {
  for (let i = pos - 1; i >= 0; i -= 1) {
    const c = text[i];
    if (c === "\n" || c === "!" || c === "?") return i + 1;
    if (c === "." && /\s/.test(text[i + 1] ?? "")) return i + 1;
  }
  return 0;
}

/**
 * The RAM/storage pairs a shelf label carries, as "8/256" or "16/1tb". Labels
 * come written three ways — "8GB · 256GB", "i3 / 8GB / 256GB", "16/512" — and
 * the "·" one never matched a reply's "8/256" (MR01 re-test, 2026-11-23: "Air
 * M2 13" 8/256 ready" was refused against that very unit).
 */
function labelSpecs(label: string): Set<string> {
  const out = new Set<string>();
  for (const m of label.matchAll(
    /(\d{1,2})\s*GB\s*[·/,]\s*(\d{3,4}|[12])\s*(GB|TB)\b/gi,
  ))
    out.add(`${m[1]}/${m[3]!.toUpperCase() === "TB" ? `${m[2]}tb` : m[2]}`);
  return out;
}

/** "16/512" in a sentence must be the unit's own configuration. */
function specFits(fact: StockFact, sentence: string): boolean {
  const specs = [
    ...sentence.matchAll(
      /\b(\d{1,2})\s*(?:gb)?\s*\/\s*(\d{3,4}|[12]\s*tb)(?:\s*gb)?\b/gi,
    ),
  ].map((x) => `${x[1]}/${x[2]!.replace(/\s/g, "").toLowerCase()}`);
  if (specs.length === 0) return true;
  const own = fact.label.replace(/\s+/g, "").replace(/gb/gi, "").toLowerCase();
  const pairs = labelSpecs(fact.label);
  return specs.every((sp) => pairs.has(sp) || own.includes(sp));
}

/**
 * A note written ABOUT the customer, for a colleague, sent TO the customer
 * (MR01 re-test, 2026-11-23): "Pelanggan tanya OS maksimal Pro 2016 … Kita
 * perlu cek akurat", "Kak dia tanya apakah minusnya ada di layar". The bot
 * speaks to the customer as "kakak"; "pelanggan / customer / dia" doing
 * something is the hand-over summary leaking into the reply.
 */
const STAFF_NOTE_ABOUT =
  /\b(pelanggan|customer|cust|konsumen|dia)\s+(tanya|nanya|nanyain|menanyakan|minta|bilang|mau|pengen|ingin|kirim|belum|sudah|udah|tertarik|bingung|heran|komplain|protes|nego|nawar|keberatan|nunggu|menunggu|kecewa|marah|kesal|ragu|confused|asks?|wants?)\b/i;
/**
 * Go-live day, 2026-11-30 — two hand-over lines reached a customer:
 * "Maksudnya apa min? (Pelanggan bingung kenapa kami masih cek detail minus
 * unitnya)" and "Itu bodinya ada dekok dekok gitu ya min? (tanya detail
 * kondisi bodi/lecet)". The bot IS the shop, so it never calls anybody
 * "min" (customers do — "min 10jt" is a minimum, not a person); and a
 * bracket holding a note about the asking is a colleague's memo.
 */
const ADDRESSES_ADMIN = /\b(min|mimin|minn)\b(?!\s*\.?\s*\d)/i;
const BRACKETED_NOTE =
  /\([^)]*\b(tanya|nanya|menanyakan|pelanggan|customer|cust|konsumen|catatan|note|bingung|perlu\s+cek|minta\s+(?:info|detail))\b[^)]*\)/i;

/** Does a line meant for the customer read as a note for a colleague? */
export function readsAsStaffNote(text: string): boolean {
  return (
    STAFF_NOTE_ABOUT.test(text) ||
    ADDRESSES_ADMIN.test(text) ||
    BRACKETED_NOTE.test(text)
  );
}
const STAFF_NOTE = { test: readsAsStaffNote };

/**
 * "Kosong", "tidak ada", "nggak ada" — about the shelf rather than about a
 * feature ("nggak ada kipas"): the same reading as `ADA_ON_SHELF`.
 */
const DENIAL =
  /\b(?:kosong|habis|sold\s*out|out\s*of\s*stock|(?:belum|blm|tidak|tdk|gak|ga|gk|nggak|ngga|enggak|engga)\s+(?:ready|redi|tersedia|available)|(?:tidak|belum|gak|ga|gk|nggak|ngga|enggak|engga)\s+(?:ada|punya|jual|jualan|sedia|nyediain|menyediakan)(?=\s*(?:$|[.,!?;:)]|di\s+(?:stok|stock|toko)\b|(?:kak|kakak|ya|nih|dong|sih|lagi|stok|stock|unit|ready)\b|(?:macbook|mac|air|pro|imac|ipad|mini|m[1-5]|i[3579]|20[0-3]\d)\b|1[1-6]\s*(?:"|”|inch|in\b|-inch))))/i;

/** A "kosong / tidak ada" in a reply that names a machine or a screen size. */
function deniesNamed(message: string): boolean {
  return sentences(message).some((sentence) => {
    const m = DENIAL.exec(sentence);
    if (!m) return false;
    const end = sentence.slice(m.index + m[0].length).search(/[,.;!?]/);
    const clause = sentence.slice(
      0,
      end < 0 ? sentence.length : m.index + m[0].length + end,
    );
    return (
      /\b(macbook|mac|air|pro|imac|ipad|mini)\b/i.test(clause) &&
      (modelTokens(clause).length > 0 || sizesIn(clause).length > 0)
    );
  });
}

/** Screen sizes a text names: 13", 16 inch. */
function sizesIn(text: string): string[] {
  return [
    ...text.matchAll(/\b(1[1-6])(?:[.,]\d)?\s*(?:"|”|inch|in\b|-inch)/gi),
  ].map((m) => m[1]!);
}

/**
 * Does the reply say something is NOT on the shelf that this turn's lookup
 * saw there? (MR01 re-test, 2026-11-23: "Apple silicon (M1, M2, M3) lagi
 * kosong" with 79 Air M1 on sale; "Kita nggak ada MacBook 16 inch" with four.)
 * Only what the lookups returned can contradict it, so with nothing looked up
 * it passes — a model the shop never stocks is a true "tidak ada".
 */
function deniesWhatIsThere(
  message: string,
  available: readonly StockFact[],
  lookedUp: boolean,
): boolean {
  // Not looked up at all this turn: a "tidak ada" about a model or a size is
  // a claim about the shelf made blind (MR01 re-test row 149: "Kami nggak
  // jual MacBook 16 inch", with four on the shelf). Looked up and found
  // nothing: a true "kosong".
  if (!lookedUp) return deniesNamed(message);
  if (available.length === 0) return false;
  for (const sentence of sentences(message)) {
    const m = DENIAL.exec(sentence);
    if (!m) continue;
    // The clause around the denial: from the last "tapi / yang / kalau" (or
    // the sentence start) to the next comma after it.
    const before = sentence.slice(0, m.index);
    const cut = Math.max(
      ...[
        ...before.matchAll(
          /(?:^|[,;]\s*|\s)(tapi|tetapi|sedangkan|kalau|yang)\s/gi,
        ),
      ].map((x) => (x.index ?? 0) + x[0].length),
      0,
    );
    const afterEnd = sentence.slice(m.index + m[0].length).search(/[,.;!?]/);
    const clause = sentence.slice(
      cut,
      afterEnd < 0 ? sentence.length : m.index + m[0].length + afterEnd,
    );
    for (const part of clause.split(
      /[,;()]|\s+(?:dan|atau|sama|serta|&)\s+/i,
    )) {
      const tokens = modelTokens(part);
      const sizes = sizesIn(part);
      if (tokens.length === 0 && sizes.length === 0) continue;
      const ram = [...part.matchAll(/\b(\d{1,2})\s*gb\b/gi)].map((x) => x[1]!);
      if (
        available.some(
          (f) =>
            covers(f, tokens) &&
            sizes.every((sz) =>
              new RegExp(`\\b${sz}(?:[.,]\\d)?\\s*(?:"|”|inch)`, "i").test(
                f.label,
              ),
            ) &&
            ram.every((r) => new RegExp(`\\b${r}\\s*GB`, "i").test(f.label)) &&
            specFits(f, part),
        )
      )
        return true;
    }
  }
  return false;
}

/** "Siklus 1.024", "4.382 mAh", "90%": a battery reading, not a price. */
function isBatteryFigure(text: string, start: number, end: number): boolean {
  const before = text.slice(Math.max(0, start - 24), start);
  const after = text.slice(end, end + 10);
  return (
    /(?:siklus|cycle|cc|kapasitas|baterai|battery|health|bh)\w*\s*:?\s*$/i.test(
      before,
    ) || /^\s*(?:mah|siklus|cycles?|%|gb|tb)\b/i.test(after)
  );
}

/** Numbers in a reply that are plainly not a price. */
const NOT_A_PRICE: readonly RegExp[] = [
  // M1, i5, A2337.
  /\b[a-z]{1,2}\d{1,4}\b(?![.,]\d)/gi,
  // RAM/SSD: 8/256, 16/1TB.
  /\b(?:4|8|16|18|24|32|36|48|64)\s*\/\s*(?:64|128|256|512|1|2)(?:\s*[gt]b)?\b/gi,
  // Screen size, and the number in a model's name.
  /\b1[0-7](?:[.,]\d)?\s*(?:"|”|inch\b|inci\b)/gi,
  /\b(?:macbook|air|pro|mini|imac|ipad|iphone|watch)\s+(?:1[0-7]|[1-9])\b(?![.,-]\d)/gi,
  // A year.
  /\b20[0-3]\d\b/g,
  // Terms and counts, and a time of day.
  /\b\d{1,2}\s*(?:bulan|bln|tahun|thn|hari|minggu|jam|menit|unit|core|pcs|x)\b/gi,
  /\b(?:jam|pukul)\s*\d{1,2}(?:[.:]\d{2})?\b/gi,
];

/**
 * The prices a reply states, as whole rupiah, read as `checkReply` reads them
 * (a link's digits and a battery reading are not prices) — or null when some
 * other figure is left that may be a price this reader cannot read
 * ("7,8-8,3jt", "satunya 7,8"). For the nightly review's code check
 * (reviewCheck.ts), which may only speak when it has read everything.
 */
export function priceFigures(reply: string): number[] | null {
  const text = reply.replace(LINK_RE, " ");
  const spans = amountSpans(text);
  let rest = text;
  for (const a of spans)
    rest =
      rest.slice(0, a.start) + " ".repeat(a.end - a.start) + rest.slice(a.end);
  for (const p of NOT_A_PRICE)
    rest = rest.replace(p, (m) => " ".repeat(m.length));
  for (const m of rest.matchAll(/\d+/g))
    if (!isBatteryFigure(text, m.index, m.index + m[0].length)) return null;
  return spans
    .filter((a) => !isBatteryFigure(text, a.start, a.end))
    .map((a) => Number(a.value));
}

export const covers = (fact: StockFact, tokens: readonly string[]) => {
  const own = new Set(modelTokens(fact.label));
  return tokens.every((t) => own.has(t));
};

/**
 * Check a reply before it is sent.
 *
 * `sourceTexts` is the text of every non-stock source the model cited — an
 * approved answer, the shop's facts, the catalogue — and `unknownSources`
 * counts citations that named nothing. A greeting cites `greeting`, which
 * brings no text with it: such a reply may carry no figure and no claim.
 *
 * `stockFacts` is what the stock lookups returned this turn, present only
 * when the reply cites `stock`. Against them, since 2026-09-29:
 *
 *  - a price must be the price of an AVAILABLE unit, and of a unit the words
 *    beside it name — the Air M2's price is refused in a sentence about the
 *    Air M1, although both came back from one search;
 *  - "ready" (or "ada" beside a named unit) needs an available unit of what
 *    the sentence names. An approved answer can still say "ready" about
 *    nothing in particular, as the owner's generic answers do, but never
 *    about a model — only the shelf can.
 */
/** A web address in a reply, without the punctuation that ends its sentence. */
const LINK_RE = /https?:\/\/\S+/gi;

export function linksIn(message: string): string[] {
  return (message.match(LINK_RE) ?? []).map((u) =>
    u.replace(/[.,!?;:)\]}'"]+$/, ""),
  );
}

/**
 * A link the reply sends that no lookup returned and no source quotes
 * (owner, 2026-10-28). A made-up Shopee address is a customer paying a
 * stranger, so it is refused like an invented price.
 */
function inventsLink(
  message: string,
  input: {
    readonly sourceTexts: readonly string[];
    readonly stockFacts?: readonly StockFact[];
  },
): boolean {
  const known = new Set((input.stockFacts ?? []).flatMap((f) => f.links ?? []));
  return linksIn(message).some(
    (url) => !known.has(url) && !input.sourceTexts.some((t) => t.includes(url)),
  );
}

export function checkReply(input: {
  readonly message: string;
  readonly sourceCount: number;
  readonly unknownSources: number;
  readonly sourceTexts: readonly string[];
  readonly stockFacts?: readonly StockFact[];
  /**
   * This turn's stock lookups as text. They vouch for a WORD — a QC phrase
   * such as "charger original" — and never for a figure: prices are checked
   * per unit through `stockFacts`.
   */
  readonly factTexts?: readonly string[];
  /**
   * The serials the reply says it is about (the reply tool's `units`,
   * 2026-11-09). Its prices and claims are checked against those units only,
   * and one this turn never looked up is refused.
   */
  readonly citedUnits?: readonly string[];
  /**
   * What the customer wrote in the conversation: their own figures ("budget
   * 15jt") may be said back to them.
   */
  readonly customerTexts?: readonly string[];
  /**
   * Tasks open for a colleague on this thread, when the caller knows. Zero
   * means a promise of the team's work ("tim kami bantu foto") has nothing
   * behind it (MR01 re-test, 2026-11-23). Absent, not checked.
   */
  readonly openTasks?: number;
  /** The topics of those tasks, when known. */
  readonly openTopics?: readonly string[];
}): ReplyProblem | null {
  const raw = input.message.trim();
  if (raw === "") return "EMPTY";
  if (raw.length > MAX_REPLY_CHARS) return "TOO_LONG";
  if (input.unknownSources > 0) return "UNKNOWN_SOURCE";
  if (input.sourceCount === 0) return "NO_SOURCE";
  if (
    input.customerTexts !== undefined &&
    looksEnglish(raw) &&
    !input.customerTexts.some(looksEnglish)
  )
    return "WRONG_LANGUAGE";
  if (STAFF_NOTE.test(raw)) return "STAFF_NOTE";
  if (offersDiscount(raw)) return "DISCOUNT_OFFERED";
  if (inventsLink(raw, input)) return "LINK_INVENTED";
  // A link is vouched for above; its digits (".../976133661/…") are not a
  // price and its words are not a claim, so the rest reads the reply without it.
  const message = raw.replace(LINK_RE, " ");

  const facts = input.stockFacts ?? [];
  const cited = (input.citedUnits ?? []).filter(Boolean);
  if (cited.length > 0) {
    const known = new Set(facts.flatMap((f) => (f.serial ? [f.serial] : [])));
    if (cited.some((s) => !known.has(s))) return "UNKNOWN_UNIT";
  }
  const scoped =
    cited.length > 0
      ? facts.filter((f) => f.serial !== undefined && cited.includes(f.serial))
      : facts;
  const available = scoped.filter((f) => f.available);
  const allowed = new Set([
    ...input.sourceTexts.flatMap(amounts),
    ...(input.customerTexts ?? []).flatMap(amounts),
  ]);

  const spans = amountSpans(message);
  for (let i = 0; i < spans.length; i += 1) {
    const a = spans[i]!;
    if (allowed.has(a.value)) continue;
    if (isBatteryFigure(message, a.start, a.end)) continue;
    const priced = available.filter((f) => f.prices.includes(a.value));
    if (priced.length === 0) return "AMOUNT_NOT_IN_SOURCE";
    // Which unit the words beside the figure name: the clause before it, or
    // failing that the clause after ("Rp7.500.000 untuk Air M1").
    const sentenceStart = Math.max(
      clauseStart(message, a.start),
      i > 0 ? spans[i - 1]!.end : 0,
    );
    let tokens = modelTokens(
      afterOutOfStock(message.slice(sentenceStart, a.start)),
    );
    if (tokens.length === 0) {
      const after = message.slice(a.end, spans[i + 1]?.start ?? message.length);
      tokens = modelTokens(after.split(/[.!?\n]/)[0] ?? "");
    }
    if (tokens.length === 0) {
      // "Air 13\" 2018 mulus … / Harganya 4,5jt" (MR01 re-test row 5): a
      // price on its own line belongs to the machine named before it.
      const before = message.slice(0, sentenceStart);
      tokens =
        sentences(before)
          .reverse()
          .map(modelTokens)
          .find((t) => t.length > 0) ?? [];
    }
    // "Air 2018 i5 8/256 … 5,3jt" (round 4): the configuration beside a
    // price must be that unit's too.
    const clause = message.slice(sentenceStart, a.start);
    if (!priced.some((f) => covers(f, tokens) && specFits(f, clause)))
      return "AMOUNT_NOT_IN_SOURCE";
  }

  if (deniesWhatIsThere(message, available, input.stockFacts !== undefined))
    return "STOCK_DENIED";

  const vouched = input.sourceTexts.some((s) => AVAILABILITY.test(s));
  for (const whole of sentences(message)) {
    // What is gone is not a claim about the shelf; only what follows the last
    // "kosong" / "belum ready" can be (2026-11-20: "Air M1 masih belum ready
    // kak" was read as the claim "ready", and refused).
    const sentence = withoutConditional(
      OUT_OF_STOCK.test(whole) ? afterOutOfStock(whole) : whole,
    );
    if (!claimsAvailability(sentence)) continue;
    const tokens = modelTokens(
      OUT_OF_STOCK.test(whole)
        ? sentence.slice(claimStart(sentence))
        : sentence,
    );
    if (tokens.length === 0) {
      // "… Air M1 8,3jt. Kalau mau yang lebih lega, ada juga 16GB" (MR01
      // re-test row 4): a configuration with no machine named is the machine
      // of the sentence before, and the shelf must have it in that size.
      const ram = /\b(\d{1,2})\s*gb\b/i.exec(sentence)?.[1];
      const prev = sentences(message)
        .slice(0, sentences(message).indexOf(whole))
        .reverse()
        .map(modelTokens)
        .find((t) => t.length > 0);
      if (ram && prev) {
        if (
          !available.some(
            (f) =>
              covers(f, prev) &&
              new RegExp(`\\b${ram}\\s*GB`, "i").test(f.label),
          )
        )
          return "AVAILABILITY_NOT_IN_SOURCE";
        continue;
      }
      if (vouched || available.length > 0) continue;
      // "Tim kami ready bantu", "bisa langsung diambil di toko" (round 5):
      // with no machine named, a "ready" is about the shelf only beside a
      // word for stock.
      const stockWord =
        /\b(unit|unitnya|stok|stock|barang|macbook|laptop|imac|ipad)\b/i.test(
          sentence,
        );
      const teamReady =
        /\b(tim|kami|aku|saya)\s+(\w+\s+)?(ready|siap)\b|\bready\s+(bantu|membantu|melayani)\b/i.test(
          sentence,
        );
      const onlyCollect =
        !/\b(ready|redi|tersedia|masih\s*ada|in\s*stock|available)\b/i.test(
          sentence,
        );
      if (teamReady || (onlyCollect && !stockWord)) continue;
      return "AVAILABILITY_NOT_IN_SOURCE";
    }
    // A named unit: only the shelf can say it is there — and ONE unit must be
    // all of each claim (2026-11-09: "Air M1 ready" passed on an Air M2 and
    // an M1 Pro). "Air M1 … dan Air M2 …" is two claims, split at the joins.
    const claim = OUT_OF_STOCK.test(whole)
      ? sentence.slice(claimStart(sentence))
      : sentence;
    for (const part of claim.split(
      /\s+(?:dan|atau|sama|serta|&)\s+|[,;]\s*/i,
    )) {
      const named = modelTokens(part);
      if (named.length === 0) continue;
      if (!available.some((f) => covers(f, named) && specFits(f, part)))
        return "AVAILABILITY_NOT_IN_SOURCE";
    }
  }

  // "Tinggal 1 unit kak" — urgency, and only ever the shelf's own count
  // (2026-10-27). The units the sentence names (all of this turn's when it
  // names none) must ALL have exactly that many left; anything less certain
  // is an invented scarcity, which is the one kind of urgency the owner
  // ruled out.
  //
  // The owner's rule for the count itself (2026-11-20): *"if < 3 say the
  // exact number, if lots of units just say masih lumayan banyak"*. So a
  // number is only ever 1 or 2, and "masih lumayan banyak" needs every unit
  // the sentence names to have 3 or more.
  for (const sentence of sentences(message)) {
    const named = namedFacts(sentence, available);
    for (const m of sentence.matchAll(STOCK_COUNT)) {
      const raw = (m[1] ?? "").toLowerCase();
      const n = NUMBER_WORD[raw] ?? Number(raw);
      if (!(n <= 2) || named.length === 0 || !named.every((f) => f.count === n))
        return "AVAILABILITY_NOT_IN_SOURCE";
    }
    if (
      PLENTY.test(sentence) &&
      (named.length === 0 ||
        !named.every((f) => f.count !== undefined && f.count >= 3))
    )
      return "AVAILABILITY_NOT_IN_SOURCE";
  }
  for (const sentence of sentences(message)) {
    for (const m of sentence.matchAll(SCARCITY)) {
      const raw = (m[1] ?? "1").toLowerCase();
      const n = NUMBER_WORD[raw] ?? Number(raw);
      if (n >= 3) return "AVAILABILITY_NOT_IN_SOURCE";
      const tokens = modelTokens(sentence);
      let named = tokens.length
        ? available.filter((f) => covers(f, tokens))
        : available;
      // "Air M2 8/256 tinggal 1": the configuration narrows it further.
      const specs = [
        ...sentence.matchAll(/\b(\d{1,2})\s*\/\s*(\d{3,4})\b/g),
      ].map((x) => `${x[1]}/${x[2]}`);
      if (specs.length) {
        const bySpec = named.filter((f) =>
          specs.some((sp) =>
            f.label.replace(/\s+/g, "").replace(/gb/gi, "").includes(sp),
          ),
        );
        if (bySpec.length) named = bySpec;
      }
      if (named.length === 0 || !named.every((f) => f.count === n))
        return "AVAILABILITY_NOT_IN_SOURCE";
    }
  }

  // Checked after the shelf's own figures, so a wrong price or count is
  // still reported as what it is.
  if (claimsCommitment(message)) return "COMMITMENT_CLAIMED";
  const wordSources = [...input.sourceTexts, ...(input.factTexts ?? [])];
  for (const m of message.matchAll(URGENCY)) {
    const before = message.slice(Math.max(0, (m.index ?? 0) - 24), m.index);
    if (NEGATED_BEFORE.test(before)) continue;
    if (unvouched(m[0], URGENCY, wordSources) !== null)
      return "URGENCY_INVENTED";
  }
  if (
    UNVOUCHED_FACTS.some((re) => unvouched(message, re, wordSources) !== null)
  )
    return "FACT_NOT_IN_SOURCE";
  if (intelBatteryLife(message, input.customerTexts ?? [], available))
    return "FACT_NOT_IN_SOURCE";
  // An Apple / "resmi" warranty on a unit (round 4: "garansi Apple sampai
  // Desember", "garansi resmi Apple International"). Saying there is NONE —
  // "inter … tidak ada garansi resmi Indonesia" — is not a claim (round 5).
  for (const m of message.matchAll(
    /\bgaransi\s+(?:resmi|apple|internasional|international)\b/gi,
  )) {
    const before = message.slice(Math.max(0, (m.index ?? 0) - 24), m.index);
    if (
      /\b(tidak|tdk|nggak|gak|ga|bukan|tanpa|belum|no)\s+(ada\s+|punya\s+|dapat\s+|dapet\s+)?$/i.test(
        before,
      )
    )
      continue;
    if (!wordSources.some((x) => squash(x).includes(squash(m[0]))))
      return "FACT_NOT_IN_SOURCE";
  }
  // No battery lasts the night under load, and no chip is an "M1 Pro Max"
  // (MR01 re-test rows 173, 55).
  if (
    /\b(semalaman|semalam\s+penuh|berhari-hari|dua\s+hari)\b/i.test(message) &&
    /\b(baterai|batre|battery|tahan|nyaman|awet)\b/i.test(message)
  )
    return "FACT_NOT_IN_SOURCE";
  if (/\bm[1-5]\s+pro\s+max\b/i.test(message)) return "FACT_NOT_IN_SOURCE";
  // MR01 re-test round 4: "MacBook Intel lama (2015–2019) bisa update sampai
  // macOS Tahoe" (only two Intel Pros can), and a cycle count given as a
  // percentage (that is battery health).
  if (
    sentences(message).some(
      (x) =>
        /\btahoe\b/i.test(x) &&
        /\b(intel|i[3579]|201[5-9])\b/i.test(x) &&
        !/\b(tidak|nggak|gak|ga|bukan|belum|ngga)\b/i.test(x) &&
        !/\b(16"?|16\s*inch|four|empat|4\s*port)\b/i.test(x),
    )
  )
    return "FACT_NOT_IN_SOURCE";
  if (/\bcycle\s*count\w*[^.\n]{0,30}\d+\s*%/i.test(message))
    return "FACT_NOT_IN_SOURCE";
  if (TEAM_PROMISE.test(message)) {
    const photoPromise = sentences(message).some(
      (x) => TEAM_PROMISE.test(x) && /\bfoto\w*/i.test(x),
    );
    const topics = input.openTopics;
    if (input.openTasks === 0) return "PROMISE_UNFILED";
    // Photos promised while only some other task is open (round 4: a
    // warranty task let "tim kami bantu kirimkan fotonya" through).
    if (
      photoPromise &&
      topics !== undefined &&
      !topics.some((t) => /photo|media|unit_details/.test(t))
    )
      return "PROMISE_UNFILED";
  }
  return null;
}

/**
 * The team doing something for this customer: photographing, sending,
 * preparing, checking. Said with no task open, nobody does it (MR01 re-test:
 * "tim kami bantu foto semua sisinya pas buka", "Nanti aku minta ke tim ya").
 */
const TEAM_PROMISE =
  /\b(?:tim(?:\s+kami)?|admin(?:\s+kami)?|mereka)\s+(?:nanti\s+)?(?:akan\s+|bakal\s+|bisa\s+|siap\s+|sedang\s+|masih\s+|lagi\s+)?(?:nanti\s+)?(?:bantu\s+)?(?:foto\w*|kabar\w*|hubungi|ambil(?:kan)?\s+foto\w*|kirim(?:in|kan)?|siapin|siapkan|nyiapin|menyiapkan|lihat|cek(?:in|kan)?|carikan|cariin)\b|\b(?:aku|saya)\s+minta(?:kan)?\s+(?:ke\s+)?tim\b/i;

/** "Tahan seharian", "awet 10 jam": how long a battery lasts. */
const BATTERY_LIFE =
  /\b(tahan|awet|kuat|nyaman|bertahan)\b[^.!?\n]{0,40}\b(seharian|sehari\s+penuh|all\s+day|\d+\s*jam)\b/i;
const INTEL_TAG = /\b(i[3579]|intel|20(?:0\d|1\d|20))\b/i;
const SILICON_TAG = /\bm[1-5]\b|apple\s+silicon/i;

/**
 * How long a used Intel battery lasts is nobody's to promise (MR01 re-test,
 * 2026-11-23: "Pro 2016 … biasanya masih nyaman seharian", "Air 2020 i3 …
 * bisa tahan seharian"). Apple silicon's all-day battery is a fact of the
 * chip and passes; the same words about an Intel unit — named in the
 * sentence, or in what the customer just asked — do not.
 */
function intelBatteryLife(
  message: string,
  customerTexts: readonly string[],
  available: readonly StockFact[] = [],
): boolean {
  const asked = customerTexts.slice(-3).join(" ");
  // Round 5: "cc berapa?" about an Air 2020 i3 → "bisa tahan seharian" —
  // the Intel was in the lookup, not in the words.
  const intelShelf =
    available.length > 0 &&
    available.every(
      (f) => INTEL_TAG.test(f.label) && !SILICON_TAG.test(f.label),
    );
  return sentences(message).some(
    (s) =>
      BATTERY_LIFE.test(s) &&
      !SILICON_TAG.test(s) &&
      (INTEL_TAG.test(s) ||
        intelShelf ||
        (INTEL_TAG.test(asked) && !SILICON_TAG.test(asked))),
  );
}

/**
 * A hand-over message is held to the strictest version of the same rule: it
 * cites nothing, so it may carry no figure and promise no stock.
 */
export function checkHoldingMessage(
  message: string,
  /**
   * Texts whose figures the line may repeat — the DP rule from the shop's
   * own settings (2026-10-27), a vouched source like an approved answer.
   */
  vouched: readonly string[] = [],
): ReplyProblem | null {
  return checkReply({
    message,
    sourceCount: 1,
    unknownSources: 0,
    sourceTexts: vouched,
  });
}

/** The DP rule as the bot says it — `sales.dpAmount` / `sales.dpDays`. */
export interface DpTerms {
  readonly amount: number;
  readonly days: number;
}

/** Rp500.000 for seven days — the owner's rule while nobody changed it. */
export const DEFAULT_DP_TERMS: DpTerms = { amount: 500_000, days: 7 };

/**
 * What the bot says when asked to keep a unit (owner, 2026-10-27): the DP and
 * how long it holds, from the settings, and that a person checks the
 * transfer. *"Untuk amankan unitnya bisa DP Rp 500rb kak, unit kami tahan 7
 * hari. Setelah transfer, kirim buktinya ya, tim kami cek dulu 🙏"*
 */
export function dpKeepLine(terms: DpTerms = DEFAULT_DP_TERMS): string {
  const n = terms.amount;
  const amount =
    n >= 1_000_000
      ? `Rp ${String(Math.round(n / 100_000) / 10).replace(".", ",")}jt`
      : `Rp ${Math.round(n / 1_000)}rb`;
  return `Untuk amankan unitnya bisa DP ${amount} kak, unit kami tahan ${terms.days} hari. Setelah transfer, kirim buktinya ya, tim kami cek dulu 🙏`;
}

// --- what the customer hears when a person takes over -----------------------

/**
 * The fallback hand-over lines, used when the model's own is refused or the
 * model is not reachable — and the rules bot's every hand-over.
 *
 * Rewritten 2026-11-16 (owner: *"it always says staff will check and the user
 * has to wait. Instead of that, ask the user and guide them to keep chatting —
 * this is the reason why we have a chatbot, someone to answer at night"*).
 * Each line says ONCE, warmly, that the team confirms one thing — "Untuk
 * garansinya nanti tim kami konfirmasi ya kak" — and is never the whole reply
 * by design: the bot answers what it can beside it and carries the chat on
 * (rules/run.ts `keepTalking`, the worker's `withKeepTalking`). This REVERSES
 * 2026-10-27's "Bentar ya kak, aku cek dulu" lines, which made the customer
 * wait and were repeated per item of a list.
 *
 * The confirm lines share one shape, `Untuk {subject} nanti tim kami {verb}
 * ya kak`, which is what lets voice.ts say each subject once per conversation
 * and merge several into one line ("Untuk garansi dan ongkirnya nanti tim
 * kami konfirmasi dulu ya kak").
 *
 * Outside opening hours the shop's closed line goes on its own line under it;
 * voice.ts keeps it to once per closed period.
 */
export function holdingMessage(
  topic: HandoffTopic,
  open: boolean,
  /** `routeMessage`'s rule, where the line depends on it (closing). */
  rule?: string,
  /** The DP rule for a keep (2026-10-27); the owner's default when absent. */
  dp?: DpTerms,
): string {
  // The owner's own default rule for a keep (2026-10-27): the DP and its
  // days come from the shop's settings, and a person checks the transfer.
  if (topic === "closing" && rule === "keep") return dpKeepLine(dp);
  const line =
    topic === "order_payment" && rule === "dp_proof"
      ? DP_PROOF_LINE
      : ((rule ? RULE_LINE[`${topic}:${rule}`] : undefined) ??
        HOLDING_LINE[topic]);
  return open ? line : `${line}\n${CLOSED_LINE}`;
}

/**
 * The shop is closed (owner, 2026-11-16): said at most once per closed period
 * and only beside a hand-over — never per item of a list (voice.ts).
 */
export const CLOSED_LINE =
  "Tokonya lagi tutup kak, jadi infonya dikabarin pas buka jam 10.00 ya";

const DP_PROOF_LINE = "Makasih kak, bukti DP-nya nanti tim kami cek ya 🙏";

/** One short line per topic (2026-11-16): the team confirms, said once. */
const HOLDING_LINE: Readonly<Record<HandoffTopic, string>> = {
  stock: "Untuk stok unitnya nanti tim kami konfirmasi ya kak",
  unit_details: "Untuk detail unitnya nanti tim kami konfirmasi ya kak",
  recommendation: "Untuk pilihan unitnya nanti tim kami bantu cariin ya kak",
  price: "Untuk harganya nanti tim kami konfirmasi ya kak",
  negotiation: "Untuk nego harganya nanti aku tanyain ke owner dulu ya kak",
  reservation: "Untuk jadwalnya nanti tim kami bantu atur ya kak",
  order_payment: "Makasih kak, buktinya nanti tim kami cek ya 🙏",
  trade_in: "Untuk taksiran harganya nanti tim kami konfirmasi ya kak",
  sell_to_shop: "Untuk taksiran harganya nanti tim kami konfirmasi ya kak",
  shipping_quote: "Untuk ongkirnya nanti tim kami hitungkan ya kak",
  warranty_claim: "Waduh, maaf ya kak 🙏 Nanti tim kami bantu cek ya",
  complaint: "Waduh, maaf ya kak 🙏 Nanti tim kami bantu cek ya",
  media: "Sudah aku terima ya kak, nanti tim kami lihat dulu 🙏",
  photos: "Untuk fotonya nanti tim kami siapin ya kak",
  closing: "Siap kak, nanti tim kami bantu prosesnya ya 🙏",
  // The owner's words (2026-11-16) — and the ONLY line that names an admin:
  // the bot never brings one up unless the customer asked for one.
  human: "Oke kak, aku sambungkan ke admin ya 🙏",
  video_call: "Untuk video call-nya nanti tim kami atur ya kak",
  service: "Untuk servisnya nanti tim kami konfirmasi ya kak",
  other: "Untuk yang ini nanti tim kami konfirmasi ya kak",
};

/**
 * Where one topic covers several asks, the line for the rule that fired
 * (owner, 2026-11-16): a warranty QUESTION is not a grievance to apologise
 * for, and a phone call is not a video call.
 */
const RULE_LINE: Readonly<Record<string, string>> = {
  "video_call:phone": "Untuk telponnya nanti tim kami atur ya kak",
  "video_call:video": "Untuk videonya nanti tim kami siapin ya kak",
  "unit_details:defect":
    "Untuk detail minus unitnya nanti tim kami konfirmasi ya kak",
  "unit_details:photo_detail":
    "Untuk foto detailnya nanti tim kami siapin ya kak",
  "warranty_claim:warranty":
    "Untuk garansinya nanti tim kami konfirmasi ya kak",
  "service:past_purchase": "Untuk pembeliannya nanti tim kami cek ya kak",
  "shipping_quote:address":
    "Siap kak, alamatnya aku teruskan ke tim untuk dihitung ongkirnya ya 🙏",
};

/**
 * The hand-over lines before 2026-11-16, still in `replyText` on older rows:
 * /chat must keep labelling them Bot (`isHoldingLine`).
 */
const OLD_HOLDING_LINES: readonly string[] = [
  "Bentar ya kak, unitnya aku cekin langsung dulu 🙏",
  "Bentar ya kak, aku cariin yang pas dulu 🙏",
  "Untuk harganya aku tanyain dulu ya kak 🙏",
  "Untuk nego harganya aku tanyain ke owner dulu ya kak 🙏",
  "Jadwalnya aku bantu atur dulu ya kak 🙏",
  "Makasih kak, buktinya aku cek dulu ya 🙏",
  "Untuk taksiran harganya aku tanyain ke owner dulu ya kak 🙏",
  "Ongkirnya aku cekin dulu ya kak 🙏",
  "Waduh, maaf ya kak 🙏 Aku bantu cek dulu ya.",
  "Sudah aku terima ya kak, aku lihat dulu 🙏",
  "Fotonya aku siapin dulu ya kak 🙏",
  "Siap kak, aku bantu prosesnya ya 🙏",
  "Siap kak, untuk video call-nya aku atur dulu ya 🙏",
  "Untuk servisnya aku tanyain ke teknisi dulu ya kak 🙏",
  "Bentar ya kak, aku cek dulu 🙏",
  "Siap kak, untuk telponnya aku atur dulu ya 🙏",
  "Siap kak, videonya aku siapin dulu ya 🙏",
  "Bentar ya kak, kondisi unitnya aku cekin langsung dulu 🙏",
  "Siap kak, foto detailnya aku siapin dulu ya 🙏",
  "Untuk garansinya aku tanyain dulu ya kak 🙏",
  "Siap kak, pembeliannya aku cek dulu ya 🙏",
  "Makasih kak, bukti DP-nya aku cek dulu ya 🙏",
  // The admin line before 2026-11-16.
  "Siap kak, aku sambungin ke admin ya 🙏",
  // rules/replies.ts `passedOnToo` — the short line once a customer was told.
  "Siap kak, yang ini sekalian aku tanyain ya 🙏",
  "Noted, I'll check that one too 🙏",
];

/**
 * The "never silent" lines (worker `holdTheLine`, 2026-10-27): what a
 * customer hears when the bot could not answer at all — a model timeout, a
 * turn that kept failing, a message the watchdog found waiting. Rotated, so a
 * second failure in a row never repeats the first's words (owner, 2026-11-16:
 * *"don't repeat yourself"*); `safetyLine` in voice.ts picks.
 */
export const SAFETY_LINES: readonly string[] = [
  "Bentar ya kak, aku cek dulu 🙏",
  "Sebentar ya kak, aku pastiin dulu biar infonya gak salah",
];

/**
 * Is this one of the bot's own fixed hand-over lines (`holdingMessage`, the
 * DP line, the closed-shop line)? /chat labels a reply by who wrote it, and
 * a hand-over row that staff later closed carries a staff id although the bot
 * wrote the line (2026-10-27: "Bentar ya kak, aku cek dulu 🙏" read as Staff).
 */
export function isHoldingLine(text: string | null | undefined): boolean {
  const t = (text ?? "").trim();
  if (t === "") return false;
  const lines = new Set<string>([
    ...Object.values(HOLDING_LINE),
    ...Object.values(RULE_LINE),
    DP_PROOF_LINE,
    ...SAFETY_LINES,
    ...OLD_HOLDING_LINES,
  ]);
  // Read without emoji and punctuation: a reply is stored with emoji
  // stripped (2026-11-09) and with no full stops (2026-11-16).
  const plain = new Set([...lines].map((l) => plainText(l)));
  const base = plainText(
    t.replace(CLOSED_SUFFIX, "").replace(`\n${CLOSED_LINE}`, "").trim(),
  );
  const closed = plainText(CLOSED_LINE);
  const rest = base.endsWith(closed)
    ? base.slice(0, -closed.length).trim()
    : base;
  return (
    plain.has(rest) ||
    /^Untuk amankan unitnya bisa DP Rp .+ tim kami cek dulu\.?$/.test(rest)
  );
}

/**
 * Hand-overs after which the bot carries the chat on in the same reply
 * (owner, 2026-11-16): a question for the team is no reason to stop getting
 * to know the customer. Not after a complaint, a payment, a bargain, a buyer
 * being closed, a file they sent, a delivery address (they are buying) or a
 * request for a person — a needs question there reads as not listening.
 */
export function keepsTalking(_topic: HandoffTopic, _rule?: string): boolean {
  // REVERSED 2026-11-18 (owner: "when it asks information it is too
  // demanding"): no hand-over carries a needs question any more. The topics
  // below are kept for the record of what the 2026-11-16 rule covered.
  void KEEP_TALKING_TOPICS;
  return false;
}

const KEEP_TALKING_TOPICS: ReadonlySet<HandoffTopic> = new Set([
  "stock",
  "unit_details",
  "recommendation",
  "price",
  "photos",
  "video_call",
  "other",
]);

/** The closed-shop sentence before 2026-11-16, on older rows. */
const CLOSED_SUFFIX =
  / Toko lagi tutup, nanti aku kabari pas buka jam 10\.00 ya\.$/;

// --- what a person is left to do ---------------------------------------------

/** `ChatActionKind` in the schema, spelled here so this file stays Prisma-free. */
export type ChatActionKind =
  | "NEGOTIATION"
  | "PRICE"
  | "STOCK"
  | "RESERVATION"
  | "PHOTOS"
  | "OTHER"
  | "CLOSING";

/**
 * The action item a hand-over leaves behind (owner ask 2026-09-29). Coarser
 * than the topic on purpose: one open task per kind per chat, so a customer
 * who asks the price three ways is one PRICE task, not three.
 */
export function actionKindOf(topic: HandoffTopic): ChatActionKind {
  switch (topic) {
    case "negotiation":
      return "NEGOTIATION";
    case "price":
      return "PRICE";
    case "stock":
    case "unit_details":
    case "recommendation":
      return "STOCK";
    case "reservation":
      return "RESERVATION";
    case "photos":
      return "PHOTOS";
    case "closing":
      return "CLOSING";
    default:
      return "OTHER";
  }
}

/**
 * The problems a sentence can be taken out for (MR01 re-test, 2026-11-23): a
 * figure, a "ready", a "kosong", a fact or a push no source vouches for. Not a
 * discount, a commitment, a staff note or an invented link — those mean the
 * draft as a whole went the wrong way, and a person takes it.
 */
export const TRIMMABLE: ReadonlySet<ReplyProblem> = new Set<ReplyProblem>([
  "AMOUNT_NOT_IN_SOURCE",
  "AVAILABILITY_NOT_IN_SOURCE",
  "STOCK_DENIED",
  "FACT_NOT_IN_SOURCE",
  "URGENCY_INVENTED",
  "PROMISE_UNFILED",
]);

/** A trimmed reply must still say something: not a lone question or "Siap kak". */
const MIN_TRIMMED_CHARS = 40;

/**
 * A refused draft with the refused sentences taken out, or null when what is
 * left would say nothing or still fails `check`. Sentences are dropped one at
 * a time, each the first whose removal clears or changes the problem, so a
 * price sentence that leans on the one before it ("Air M2 13" mulus. Harganya
 * 13,3jt.") is judged in its context, not alone. Pure.
 */
export function trimToVouched(
  message: string,
  problem: ReplyProblem,
  check: (text: string) => ReplyProblem | null,
): string | null {
  const lines = message.split("\n").map((l) => sentences(l));
  const flat = () =>
    lines
      .map((l) => l.join(" "))
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  let current: ReplyProblem | null = problem;
  for (let guard = 0; current !== null && guard < 6; guard += 1) {
    if (!TRIMMABLE.has(current)) return null;
    let removed = false;
    outer: for (let li = 0; li < lines.length; li += 1)
      for (let si = 0; si < lines[li]!.length; si += 1) {
        const sentence = lines[li]![si]!;
        const alone = check(sentence);
        const without = lines.map((l, i) =>
          i === li ? l.filter((_, j) => j !== si) : l,
        );
        const text = without
          .map((l) => l.join(" "))
          .join("\n")
          .trim();
        const after = check(text);
        // Never the opening sentence: it names what the reply is about, and
        // without it the rest reads as fragments (MR01 re-test row 150).
        if (li === 0 && si === 0 && modelTokens(sentence).length > 0) continue;
        if (alone === current || after !== current) {
          lines[li] = lines[li]!.filter((_, j) => j !== si);
          current = after;
          removed = true;
          break outer;
        }
      }
    if (!removed) return null;
  }
  if (current !== null) return null;
  // A lead-in whose list went ("… yang ada sekarang:", "… ada juga:") goes
  // with it (MR01 re-test rows 118, 166).
  for (let li = 0; li < lines.length; li += 1) {
    const line = lines[li]!;
    const lastAt = line.length - 1;
    if (lastAt < 0 || !/:\s*$/.test(line[lastAt]!)) continue;
    const next = lines.slice(li + 1).find((l) => l.length > 0);
    if (!next) lines[li] = line.slice(0, lastAt);
  }
  const kept = flat();
  const words = kept.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  if (words.length < MIN_TRIMMED_CHARS) return null;
  if (/^[^.!]*\?$/.test(kept.trim()) && !kept.includes("\n")) return null;
  return kept;
}
