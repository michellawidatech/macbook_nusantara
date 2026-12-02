/**
 * `calculate` — arithmetic done by code, never by the model (owner,
 * 2026-12-02: *"if there is any math calculation problem pls use tool use /
 * code instead of AI"*). The bot had told a customer with a 12jt budget that
 * the M1 16GB was "lebih mahal dari budget kakak" — a comparison it made in
 * its head. A total, a difference, what is left after a DP or a per-month
 * figure is asked of this tool, and its answer is a source the reply's
 * figures are checked against (converse.ts adds it to the source texts).
 *
 * The grammar is the shop's own way of writing money: `9,5jt`, `500rb`,
 * `Rp 1.250.000`, `10%`, and + - * x × / : with brackets. Pure: no I/O, no
 * `eval`. Every result is whole rupiah, rounded half away from zero, because
 * that is the only money the shop has.
 */

import { shortPrice } from "./rules/replies.js";

export interface CalcResult {
  readonly expression: string;
  /** Whole rupiah, digits only (negative for a shortfall). */
  readonly result: string;
  /** "Rp 9.500.000", the way a reply writes it. */
  readonly rupiah: string;
  /** "9,5jt", the way a casual reply writes it. */
  readonly short: string;
}

type Token =
  | { readonly kind: "num"; readonly value: number }
  | { readonly kind: "op"; readonly value: "+" | "-" | "*" | "/" }
  | { readonly kind: "paren"; readonly value: "(" | ")" };

/** A figure the shop's way: "9,5jt", "500rb", "1.250.000", "Rp 7.500.000". */
function parseNumber(raw: string, unit: string): number {
  const u = unit.toLowerCase();
  if (u === "%") return Number(raw.replace(",", ".")) / 100;
  if (u.startsWith("j") || u === "m") {
    // "9,5jt" is a decimal; "1.500jt" would be odd but reads as grouping.
    return Number(raw.replace(/\.(?=\d{3}\b)/g, "").replace(",", ".")) * 1e6;
  }
  if (u === "rb" || u.startsWith("ribu") || u === "k") {
    return /[.,]\d{3}$/.test(raw)
      ? Number(raw.replace(/[.,]/g, "")) * 1e3
      : Number(raw.replace(",", ".")) * 1e3;
  }
  // A bare figure: dots and commas group thousands ("1.250.000"), except a
  // single comma before one or two digits, which is a decimal ("2,5").
  if (/^\d+,\d{1,2}$/.test(raw)) return Number(raw.replace(",", "."));
  return Number(raw.replace(/[.,]/g, ""));
}

function tokenize(expression: string): Token[] | null {
  const out: Token[] = [];
  const src = expression.toLowerCase().replace(/rp\.?/g, " ");
  const re =
    /\s*(?:(\d+(?:[.,]\d+)*)\s*(jt|juta|m|rb|ribu|k|%)?|([+\-*/x×:])|([()]))/y;
  let i = 0;
  while (i < src.length) {
    if (/\s/.test(src[i]!)) {
      i += 1;
      continue;
    }
    re.lastIndex = i;
    const m = re.exec(src);
    if (!m || m[0].length === 0) return null;
    i = re.lastIndex;
    if (m[1] !== undefined) {
      const value = parseNumber(m[1], m[2] ?? "");
      if (!Number.isFinite(value)) return null;
      out.push({ kind: "num", value });
    } else if (m[3] !== undefined) {
      const op = m[3] === "x" || m[3] === "×" ? "*" : m[3] === ":" ? "/" : m[3];
      out.push({ kind: "op", value: op as "+" | "-" | "*" | "/" });
    } else if (m[4] !== undefined) {
      out.push({ kind: "paren", value: m[4] as "(" | ")" });
    }
  }
  return out;
}

/** Recursive descent: expr := term (± term)*, term := factor (×÷ factor)*. */
function evaluate(tokens: Token[]): number | null {
  let pos = 0;
  const peek = () => tokens[pos];
  const factor = (): number | null => {
    const t = peek();
    if (!t) return null;
    if (t.kind === "op" && t.value === "-") {
      pos += 1;
      const v = factor();
      return v === null ? null : -v;
    }
    if (t.kind === "num") {
      pos += 1;
      return t.value;
    }
    if (t.kind === "paren" && t.value === "(") {
      pos += 1;
      const v = expr();
      const close = peek();
      if (v === null || !close || close.kind !== "paren" || close.value !== ")")
        return null;
      pos += 1;
      return v;
    }
    return null;
  };
  const term = (): number | null => {
    let v = factor();
    while (v !== null) {
      const t = peek();
      if (!t || t.kind !== "op" || (t.value !== "*" && t.value !== "/")) break;
      pos += 1;
      const r = factor();
      if (r === null) return null;
      if (t.value === "/" && r === 0) return null;
      v = t.value === "*" ? v * r : v / r;
    }
    return v;
  };
  const expr = (): number | null => {
    let v = term();
    while (v !== null) {
      const t = peek();
      if (!t || t.kind !== "op" || (t.value !== "+" && t.value !== "-")) break;
      pos += 1;
      const r = term();
      if (r === null) return null;
      v = t.value === "+" ? v + r : v - r;
    }
    return v;
  };
  const v = expr();
  return v === null || pos !== tokens.length ? null : v;
}

const RUPIAH = (n: number) =>
  `${n < 0 ? "-" : ""}Rp ${String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;

/** The tool's answer, or `{ error }` for an expression it cannot read. */
export function calculate(
  expression: string,
): CalcResult | { readonly error: string } {
  const text = (expression ?? "").slice(0, 200);
  const tokens = tokenize(text);
  const raw = tokens && tokens.length > 0 ? evaluate(tokens) : null;
  if (raw === null || !Number.isFinite(raw) || Math.abs(raw) > 1e13)
    return {
      error:
        "Could not read that. Write it with numbers and + - * / ( ), e.g. 12jt - 9,5jt or (15000000 - 500000) / 12.",
    };
  const n = Math.sign(raw) * Math.round(Math.abs(raw));
  return {
    expression: text,
    result: String(n),
    rupiah: RUPIAH(n),
    short: n > 0 ? shortPrice(String(n)) : RUPIAH(n),
  };
}
