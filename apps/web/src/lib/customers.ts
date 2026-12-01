/**
 * What it takes to be a customer, and what to call one on screen.
 *
 * ## The owner's ask (2026-09-24)
 *
 * > *"When we record a new transaction and the user owe something, they need
 * > to add names or phone number (either is fine)."*
 *
 * A debt is money somebody has to go and collect, and a name or a telephone
 * number is enough to find the person. So a customer record needs ONE of the
 * two, not both — the form used to demand both at the till, which is what made
 * "just put the number down" impossible on a queue — and a customer recorded
 * by number alone is shown BY that number wherever a name would have been.
 * The store contract holds the same rule (`packages/store`: a customer with
 * neither is refused), so a nameless, numberless row cannot reach Postgres
 * from any screen.
 *
 * The B2Soft customers arrived the other way round — a name and no number
 * (owner answer 2026-09-13) — and they pass the same test.
 *
 * Pure: no React, no store. `test/customers.test.ts` is the spec.
 */

/** The two things that find a person. Either may be missing; not both. */
export interface CustomerContact {
  readonly name?: string | null;
  readonly phone?: string | null;
}

const clean = (s: string | null | undefined): string => (s ?? "").trim();

/** Is there a name or a number to reach this person by? */
export function hasContact(c: CustomerContact): boolean {
  return clean(c.name) !== "" || clean(c.phone) !== "";
}

/**
 * The name, or the number when no name was given.
 *
 * Empty only for a record that has neither, which no form writes any more;
 * a caller with a fallback word (walk-in, none) checks the record exists
 * rather than this string.
 */
export function customerLabel(c: CustomerContact): string {
  return clean(c.name) || clean(c.phone);
}

/**
 * "Name · phone", from whichever parts there are — for a picker's option,
 * where the number tells two Budis apart. A part that is missing is left
 * out, and a name that IS the number (a label already resolved by
 * `customerLabel`) is not printed twice.
 */
export function customerLine(c: CustomerContact): string {
  const name = clean(c.name);
  const phone = clean(c.phone);
  if (name === "" || name === phone) return phone || name;
  return phone === "" ? name : `${name} · ${phone}`;
}

/**
 * One telephone number however it was typed: digits only, and a leading
 * `0` read as Indonesia's `62` — `0812-1029-7405`, `+62 812 1029 7405` and
 * `6281210297405` are the same person. Empty when there are no digits.
 */
export function phoneKey(phone: string | null | undefined): string {
  const d = clean(phone).replace(/\D/g, "");
  return d.startsWith("0") ? `62${d.slice(1)}` : d;
}

/**
 * The customer already saved under this number, if any — `exceptId` leaves
 * out the record being edited.
 *
 * ## Why (owner report 2026-12-01)
 *
 * `Customer.phone` is UNIQUE in PostgreSQL, and the till's *Add customer*
 * created a second record for a number the shop already had. The server
 * refused it, the store took it back off the screen — and the sale, still
 * naming the customer that never existed, was refused after it
 * (`Order_customerId_fkey`), twice, with nothing on screen saying why. An
 * exact match is what the database refuses; the same number spelt another
 * way (`08…` at the counter, `+62…` from the chatbot) is the same person, so
 * it is found too rather than filed twice.
 */
export function customerWithPhone<C extends CustomerContact & { id: string }>(
  customers: readonly C[],
  phone: string | null | undefined,
  exceptId?: string,
): C | undefined {
  const exact = clean(phone);
  if (exact === "") return undefined;
  const key = phoneKey(exact);
  return customers.find(
    (c) =>
      c.id !== exceptId &&
      (clean(c.phone) === exact || (key !== "" && phoneKey(c.phone) === key)),
  );
}
