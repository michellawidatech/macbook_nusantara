/**
 * WhatsApp refuses a text over 4,096 characters (go-live 2026-11-30: the
 * bot's whole-shop price list was 4,251 and was refused six times with a
 * 400). Baileys never enforced it, so nothing upstream keeps a reply short;
 * the send splits it instead.
 *
 * Splits at a blank line, then a line break, then a space, so a unit's line
 * is never cut in half; only a single run of text longer than the limit is
 * cut mid-word. Measured in code points, with headroom under 4,096.
 */

export const WHATSAPP_TEXT_LIMIT = 4_000;

export function splitForWhatsApp(
  body: string,
  limit: number = WHATSAPP_TEXT_LIMIT,
): string[] {
  const out: string[] = [];
  let rest = body.trim();
  while ([...rest].length > limit) {
    const head = [...rest].slice(0, limit).join("");
    // The latest paragraph break, else line break, else space — each only if
    // it keeps a reasonable part; a run with none of them is cut hard.
    const floor = limit / 4;
    const para = head.lastIndexOf("\n\n");
    const line = head.lastIndexOf("\n");
    const space = head.lastIndexOf(" ");
    const at =
      para > floor
        ? para
        : line > floor
          ? line
          : space > floor
            ? space
            : head.length;
    out.push(rest.slice(0, at).trimEnd());
    rest = rest.slice(at).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}
