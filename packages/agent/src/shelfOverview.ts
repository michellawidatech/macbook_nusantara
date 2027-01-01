/**
 * "What do you have, and from how much?" answered by code (2026-12-28).
 *
 * The 100-chat check of 2026-12-28 found the AI answering the shop's own ad
 * button "MacBook Intel series yang ready apa aja ya?" with 9–16 lines of
 * prices — some wrong, some of the range left out, once no answer at all —
 * and a bare "harga?" with a floor (3,5jt) the shelf did not have, or with
 * the ad's Air-vs-Pro blurb instead of a price. All of it is one fact the
 * shelf already knows: the lowest sell price per line. So it is said by code,
 * from the same `price_list` lookup the day's price list uses, in a few
 * lines, and then the one question that narrows it.
 *
 * Pure: the detectors and the text. `shelfOverviewTurn` (rules/run.ts) does
 * the lookup.
 */

/** The shop's WhatsApp ad button, which carries no question of its own. */
const AD_PRESET =
  /halo!?\s*bisakah\s+saya\s+mendapatkan\s+info\s+selengkapnya\s+tentang\s+ini\??/gi;

/** Without the ad button's sentence, which says nothing about what they want. */
function withoutAdPreset(text: string): string {
  return text.replace(AD_PRESET, " ").trim();
}

/**
 * "MacBook Intel series yang ready apa aja ya?" — the ad button — and the
 * same asked by hand ("intel ada apa aja", "stok intel yg ready"). Not a
 * question about ONE Intel unit: a year, a processor or a size names one, and
 * the ordinary turn answers that.
 */
export function asksIntelRange(text: string): boolean {
  const t = withoutAdPreset(text).toLowerCase();
  if (!/\bintel\b/.test(t)) return false;
  if (/\b(20[01]\d|202\d|i[3579]|core\s*i?[3579])\b/.test(t)) return false;
  if (/\b(1[1-6])\s*(inch|inchi|in|")/.test(t)) return false;
  return /\b(ready|ada|apa\s*(aja|saja|ja)|stok|stock|series|seri|list|daftar|harga|hrg|brp|berapa|tersedia|available)\b/.test(
    t,
  );
}

/** Something particular is named: a line, a chip, a year, a spec, a unit. */
const NAMES_SOMETHING =
  /\b(air|pro|imac|ipad|mini|studio|iphone|watch|display|m[1-5]|20[01]\d|202\d|intel|i[3579]|\d{1,2}\s*(gb|tb)|\d{2}\s*(inch|inchi|"))\b|\b(yang|yg)\s+(ini|itu|tadi|tsb|kemarin|pertama|kedua|ketiga|di\s*atas)\b|\b(ini|itu|tsb|tersebut)\s*\??$/i;

/** Money that is not the price of a unit on the shelf. */
const OTHER_MONEY =
  /\b(ongkir|ongkos|kirim|dp|cicil\w*|kredit|tukar|trade|tt|garansi|servis|service|ganti|baterai|battery|charger|jual|sewa|rental|admin|biaya|pajak|ppn)\b/i;

/** A price word. "brp"/"berapa" alone may ask the time or how long. */
const PRICE =
  /\b(harga\w*|hrg\w*|price\w*|prize|bandrol|banderol|cek\s*harga)\b/i;
const HOW_MUCH = /\b(brp|brapa|berapa\w*|brpan|kisaran|range)\b/i;
const NOT_PRICE_ASK =
  /\b(jam|lama|hari|minggu|bulan|tahun|kali|siklus|persen|cycle|orang|unit\s+lagi)\b/i;

/**
 * A price question that names nothing ("harga?", "Bro hargax", "laptop harga
 * brp kah", "cek hrg kk", "brp harganya, dimana tempatnya") — what the shop
 * sells from, not one unit's price. Never right after the bot showed units:
 * "harganya?" then asks about those, and the ordinary turn answers it.
 */
export function asksBarePrice(
  text: string,
  opts: { readonly unitInFocus: boolean },
): boolean {
  if (opts.unitInFocus) return false;
  const t = withoutAdPreset(text);
  if (!t) return false;
  if (t.split(/\s+/).length > 16) return false;
  if (NAMES_SOMETHING.test(t) || OTHER_MONEY.test(t)) return false;
  if (PRICE.test(t)) return true;
  return (
    HOW_MUCH.test(t) &&
    /\b(laptop|macbook|mac|mcbook|makbuk)\b/i.test(t) &&
    !NOT_PRICE_ASK.test(t)
  );
}

/** One line of the day's price list, as `price_list` returns it. */
export interface OverviewLine {
  readonly product: string;
  readonly variant: string;
  /** Lowest sell price of the line's units, whole rupiah. */
  readonly min: bigint;
  readonly max: bigint;
}

/** Apple silicon carries its chip in the name or leads the label with it. */
export function isAppleSilicon(l: Pick<OverviewLine, "product" | "variant">) {
  return /\bM\d+\b/.test(l.product) || /^\s*M\d+\b/.test(l.variant);
}

/** "MacBook Pro 13" 2017" → { family: "Pro 13"", year: 2017 }. */
function familyOf(product: string): { family: string; year: number | null } {
  const name = product.replace(/^\s*MacBook\s+/i, "").trim();
  const year = /\b(20[01]\d|202\d)\b/.exec(name);
  const family = name
    .replace(/\b(20[01]\d|202\d)\b/, "")
    .replace(/\bM\d+(\s+(Pro|Max|Ultra))*\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return { family, year: year ? Number(year[1]) : null };
}

/**
 * A price the way people text it, when that is exact (Rp 2.500.000 →
 * "2,5jt"), else the full figure — never a rounded one, which would be a
 * different price.
 */
export function chatPrice(amount: bigint): string {
  const n = Number(amount);
  if (n >= 1_000_000 && n % 10_000 === 0)
    return `${String(n / 1_000_000).replace(".", ",")}jt`;
  if (n > 0 && n < 1_000_000 && n % 1_000 === 0) return `${n / 1_000}rb`;
  return `Rp${n.toLocaleString("id-ID")}`;
}

interface Family {
  readonly family: string;
  readonly min: bigint;
  readonly max: bigint;
  readonly from: number | null;
  readonly to: number | null;
}

function families(lines: readonly OverviewLine[]): Family[] {
  const by = new Map<string, Family>();
  for (const l of lines) {
    if (l.min <= 0n) continue;
    const { family, year } = familyOf(l.product);
    if (!family) continue;
    const f = by.get(family);
    const lo = (a: number | null, b: number | null) =>
      a === null ? b : b === null ? a : Math.min(a, b);
    const hi = (a: number | null, b: number | null) =>
      a === null ? b : b === null ? a : Math.max(a, b);
    by.set(
      family,
      f
        ? {
            family,
            min: l.min < f.min ? l.min : f.min,
            max: l.max > f.max ? l.max : f.max,
            from: lo(f.from, year),
            to: hi(f.to, year),
          }
        : { family, min: l.min, max: l.max, from: year, to: year },
    );
  }
  return [...by.values()].sort((a, b) =>
    a.min === b.min ? a.family.localeCompare(b.family) : a.min < b.min ? -1 : 1,
  );
}

/** At most this many lines; the rest are said as "and more". */
export const OVERVIEW_MAX_LINES = 5;

/**
 * The Intel MacBooks on the shelf, a line per family with its years and its
 * lowest price — or null when there are none.
 */
export function intelOverview(
  lines: readonly OverviewLine[],
  lang: "id" | "en",
): string | null {
  const fams = families(
    lines.filter((l) => /^MacBook\b/i.test(l.product) && !isAppleSilicon(l)),
  );
  if (fams.length === 0) return null;
  const years = (f: Family) =>
    f.from === null
      ? ""
      : f.from === f.to
        ? ` ${f.from}`
        : ` ${f.from}–${f.to}`;
  const from = lang === "en" ? "from" : "mulai";
  const shown = fams.slice(0, OVERVIEW_MAX_LINES);
  const body = shown
    .map((f) => `• ${f.family}${years(f)} ${from} ${chatPrice(f.min)}`)
    .join("\n");
  const more =
    fams.length > shown.length
      ? lang === "en"
        ? "\nand more"
        : "\ndan masih ada lagi"
      : "";
  return lang === "en"
    ? `Yes kak 😊 The Intel MacBooks we have:\n${body}${more}\n\nWhat will you use it for? I'll help you pick`
    : `Ada kak 😊 MacBook Intel yang ready:\n${body}${more}\n\nRencananya buat apa kak? Nanti aku bantu pilihin ya`;
}

/**
 * What a MacBook costs here, per line (Air, Pro): the lowest Intel and the
 * lowest Apple-silicon price — or null when nothing is priced.
 */
export function priceOverview(
  lines: readonly OverviewLine[],
  lang: "id" | "en",
): string | null {
  const macs = lines.filter((l) => /^MacBook\b/i.test(l.product) && l.min > 0n);
  if (macs.length === 0) return null;
  const lowest = (ls: readonly OverviewLine[]) =>
    ls.reduce<bigint | null>(
      (m, l) => (m === null || l.min < m ? l.min : m),
      null,
    );
  const top = macs.reduce((m, l) => (l.max > m ? l.max : m), 0n);
  const from = lang === "en" ? "from" : "mulai";
  const rows: string[] = [];
  for (const [name, re] of [
    ["MacBook Air", /^MacBook\s+Air\b/i],
    ["MacBook Pro", /^MacBook\s+Pro\b/i],
  ] as const) {
    const line = macs.filter((l) => re.test(l.product));
    const intel = lowest(line.filter((l) => !isAppleSilicon(l)));
    const silicon = lowest(line.filter(isAppleSilicon));
    const parts = [
      ...(intel !== null ? [`Intel ${from} ${chatPrice(intel)}`] : []),
      ...(silicon !== null
        ? [
            `${lang === "en" ? "Apple M" : "M1 ke atas"} ${from} ${chatPrice(silicon)}`,
          ]
        : []),
    ];
    if (parts.length) rows.push(`• ${name}: ${parts.join(", ")}`);
  }
  if (rows.length === 0) return null;
  return lang === "en"
    ? `It depends on the model kak 😊\n${rows.join("\n")}\nup to ${chatPrice(top)} for the newest\n\nWhat will you use it for, and roughly what budget? I'll help you pick`
    : `Harganya tergantung tipe kak 😊\n${rows.join("\n")}\nsampai ${chatPrice(top)} untuk yang terbaru\n\nRencananya buat apa dan budget kisaran berapa kak? Nanti aku bantu pilihin ya`;
}
