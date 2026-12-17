/**
 * Reconciled days are frozen — the server's half (owner ask 2026-12-17:
 * *"the reconciliation should be like freeze so the day before that cannot
 * change anymore"*).
 *
 * The browser refuses a change that would move a frozen day's money
 * (apps/web `lib/reconFreeze.ts`); this refuses it again for every commit,
 * so a stale tab or another till cannot get round it. It runs after the
 * conflict check, so each row's `base` is what the database holds.
 *
 * What is frozen is a SETTLED BANK or CASH movement dated on or before the
 * last frozen day
 * (`frozenThrough`, packages/domain): a sale's payment or refund, a typed
 * income or expense, a supplier payment or deposit, a payment on a debt from
 * before the app, and what a marketplace kept of a payout that landed then.
 * Adding one, changing what it is (amount, method, day, in or out of the
 * balance) or removing it is refused. Money still pending or owed is not a
 * movement and stays editable; so does everything that is not money.
 *
 * And who may un-freeze: a DAILY reconciliation on a frozen day is changed
 * (reopened) or deleted only by a superadmin of the store.
 *
 * Import mode is not checked — it writes history, not corrections.
 */
import { frozenThrough, isFrozenDay, jakartaDateOf } from "@nusantara/domain";
import type { CollectionName } from "@nusantara/store";
import type { Tx } from "../client.js";
import { StoreValidationError } from "./errors.js";

interface FreezePlan {
  readonly name: CollectionName;
  readonly rows: readonly {
    readonly key: string;
    readonly base?: unknown;
    readonly next?: unknown;
  }[];
}

type Obj = Record<string, unknown>;

const str = (v: unknown): string =>
  v === undefined || v === null ? "" : String(v);

/**
 * The methods whose money is in the drawer or the bank — what the daily count
 * adds up (apps/web `accountOfMethod`). A marketplace part (`channel`), money
 * out of the balance (`inBalance: false`), another bank's transfer, a
 * trade-in, a supplier credit or the Shopee seller balance is in neither, so
 * it is not frozen: a Shopee payout recorded today for last week still goes in.
 */
const POT_METHODS = new Set([
  "TUNAI",
  "COD",
  "TRANSFER",
  "KARTU_KREDIT",
  "QRIS",
  "DEBIT",
  "MARKETPLACE",
]);

const inPot = (m: Obj): boolean =>
  m["inBalance"] !== false &&
  (m["channel"] === undefined || m["channel"] === null) &&
  POT_METHODS.has(str(m["method"]));

const settled = (m: Obj) =>
  (m["state"] === undefined || m["state"] === "SETTLED") && inPot(m);

/** What a movement IS, for comparing two versions of it. */
const print = (m: Obj | undefined, day: unknown): string =>
  m === undefined
    ? ""
    : [
        str(m["amount"]),
        str(m["method"]),
        str(day),
        str(m["inBalance"] ?? true),
      ]
        .concat(
          "kind" in m ? [str(m["kind"])] : [],
          "reason" in m ? [str(m["reason"])] : [],
          "state" in m ? [str(m["state"])] : [],
        )
        .join("|");

/** The last frozen day of the store, or null. */
export async function frozenThroughOf(
  tx: Tx,
  store: string,
  now: Date,
): Promise<string | null> {
  const rows = await tx.reconciliation.findMany({
    where: { storeId: store, kind: "DAILY" },
    select: { kind: true, pot: true, periodStart: true, status: true },
  });
  return frozenThrough(rows, jakartaDateOf(now));
}

/**
 * Two versions of a list of movements, by id: the first frozen one that was
 * added, changed or removed — or undefined.
 */
function changedFrozen(
  before: readonly Obj[] | undefined,
  after: readonly Obj[] | undefined,
  through: string,
  dayOf: (m: Obj) => unknown = (m) => m["at"],
  counts: (m: Obj) => boolean = inPot,
): string | undefined {
  const b = new Map((before ?? []).map((m) => [str(m["id"]), m]));
  const a = new Map((after ?? []).map((m) => [str(m["id"]), m]));
  for (const id of new Set([...b.keys(), ...a.keys()])) {
    const was = b.get(id);
    const now = a.get(id);
    const frozen = (m: Obj | undefined) =>
      m !== undefined && counts(m) && isFrozenDay(str(dayOf(m)), through);
    if (!frozen(was) && !frozen(now)) continue;
    const pb = was !== undefined && counts(was) ? print(was, dayOf(was)) : "";
    const pa = now !== undefined && counts(now) ? print(now, dayOf(now)) : "";
    if (pb !== pa) {
      const d = str(dayOf((frozen(was) ? was : now)!));
      return d.length > 10 ? jakartaDateOf(d) : d;
    }
  }
  return undefined;
}

const asList = (row: unknown, field: string): Obj[] | undefined => {
  const v = (row as Obj | undefined)?.[field];
  return Array.isArray(v) ? (v as Obj[]) : undefined;
};

/** Refuse a commit that would move a frozen day's money. */
export async function assertNotFrozen(
  tx: Tx,
  store: string,
  staffId: string,
  plans: readonly FreezePlan[],
  now: Date,
): Promise<void> {
  const watched = new Set<CollectionName>([
    "orders",
    "expenses",
    "incomes",
    "pos",
    "deposits",
    "customers",
    "settlements",
    "reconciliations",
  ]);
  if (!plans.some((p) => watched.has(p.name))) return;
  const through = await frozenThroughOf(tx, store, now);
  if (through === null) return;

  const refuse = (collection: CollectionName, key: string, day: string) =>
    new StoreValidationError(
      `Tanggal ${day} sudah direkonsiliasi dan dibekukan; uangnya tidak bisa diubah. Minta owner membuka kembali hari itu di Rekonsiliasi.`,
      collection,
      key,
    );

  for (const p of plans) {
    for (const r of p.rows) {
      let day: string | undefined;
      switch (p.name) {
        case "orders":
          day =
            changedFrozen(
              asList(r.base, "payments"),
              asList(r.next, "payments"),
              through,
              undefined,
              settled,
            ) ??
            changedFrozen(
              asList(r.base, "refunds"),
              asList(r.next, "refunds"),
              through,
            );
          break;
        case "expenses":
        case "incomes":
          day = changedFrozen(
            r.base === undefined ? [] : [r.base as Obj],
            r.next === undefined ? [] : [r.next as Obj],
            through,
            (m) => m["date"],
          );
          break;
        case "deposits":
          day = changedFrozen(
            r.base === undefined ? [] : [r.base as Obj],
            r.next === undefined ? [] : [r.next as Obj],
            through,
          );
          break;
        case "pos":
          day = changedFrozen(
            asList(r.base, "payments"),
            asList(r.next, "payments"),
            through,
          );
          break;
        case "customers":
          day = changedFrozen(
            asList(r.base, "openingPayments"),
            asList(r.next, "openingPayments"),
            through,
          );
          break;
        case "settlements": {
          const row = (r.next ?? r.base) as Obj | undefined;
          const same =
            r.base !== undefined &&
            r.next !== undefined &&
            str((r.base as Obj)["received"]) ===
              str((r.next as Obj)["received"]) &&
            JSON.stringify((r.base as Obj)["fees"], (_k, v: unknown) =>
              typeof v === "bigint" ? v.toString() : v,
            ) ===
              JSON.stringify((r.next as Obj)["fees"], (_k, v: unknown) =>
                typeof v === "bigint" ? v.toString() : v,
              );
          if (same || row === undefined) break;
          const pay = await tx.payment.findUnique({
            where: { id: str(row["paymentId"]) },
            select: {
              paidAt: true,
              status: true,
              voidedAt: true,
              channel: true,
              inBalance: true,
              method: { select: { code: true } },
            },
          });
          if (
            pay?.paidAt &&
            pay.status === "LUNAS" &&
            pay.voidedAt === null &&
            inPot({
              method: pay.method.code,
              channel: pay.channel,
              inBalance: pay.inBalance,
            }) &&
            isFrozenDay(pay.paidAt.toISOString(), through)
          )
            day = jakartaDateOf(pay.paidAt);
          break;
        }
        case "reconciliations": {
          const was = r.base as Obj | undefined;
          if (
            was === undefined ||
            was["kind"] !== "DAILY" ||
            !isFrozenDay(str(was["periodStart"]), through)
          )
            break;
          const changed =
            r.next === undefined ||
            str((r.next as Obj)["status"]) !== str(was["status"]) ||
            str((r.next as Obj)["actualBalance"]) !== str(was["actualBalance"]);
          if (!changed) break;
          const owner = await tx.staffStore.findFirst({
            where: { staffId, store, role: "SUPERADMIN" },
            select: { staffId: true },
          });
          if (owner === null)
            throw new StoreValidationError(
              `Rekonsiliasi ${str(was["periodStart"])} sudah dibekukan; hanya owner yang bisa membukanya kembali atau menghapusnya.`,
              p.name,
              r.key,
            );
          break;
        }
        default:
          break;
      }
      if (day !== undefined) throw refuse(p.name, r.key, day);
    }
  }
}
