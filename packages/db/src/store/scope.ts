/**
 * Which store a collection's rows belong to — the ONE place per collection
 * (one database, two stores, 2026-12-04; docs/superpowers/specs/2026-12-04-one-database-stores-design.md:
 * "a missed filter shows one store's rows in the other, so the filter lives
 * in ONE place per collection and is tested per collection").
 *
 * - `master`  — shared: both stores read and write the same rows.
 * - `chatbot` — Gading Serpong's alone (`CHATBOT_STORE`): projected there,
 *               empty everywhere else, and never written from elsewhere.
 * - `store`   — each row belongs to one store, through its own `storeId` or
 *               through a parent's; `where` is the filter that says so.
 *
 * Every adapter's `project` spreads `scopeWhere` into its `where`; every
 * create of a store-model row spreads `stampOf`. And because a filter only
 * hides rows, the commit's gate (`assertChangesetInStore`) refuses any
 * changeset that NAMES a row of the other store — by its key or by an id
 * inside the row — before an adapter sees it.
 */
import type { CollectionName } from "@nusantara/store";
import type { Prisma, Tx } from "../client.js";
import { OWNERSHIP, idsInOtherStore } from "../storeOwnership.js";
import { CHATBOT_STORE, type StoreKey } from "../stores.js";
import type { ProjectContext, WriteContext } from "./context.js";
import { StoreValidationError } from "./errors.js";

export type CollectionScope =
  | { kind: "master" }
  | { kind: "chatbot" }
  | {
      kind: "store";
      model: Prisma.ModelName;
      where: (store: StoreKey) => Record<string, unknown>;
    };

const master: CollectionScope = { kind: "master" };
const chatbot: CollectionScope = { kind: "chatbot" };
/** A model with its own `storeId`. */
const own = (model: Prisma.ModelName): CollectionScope => ({
  kind: "store",
  model,
  where: (store) => ({ storeId: store }),
});
/** A model that reaches its store through a parent. */
const through = (
  model: Prisma.ModelName,
  relation: string,
): CollectionScope => ({
  kind: "store",
  model,
  where: (store) => ({ [relation]: { storeId: store } }),
});

export const COLLECTION_SCOPE: {
  readonly [C in CollectionName]: CollectionScope;
} = {
  paymentMethods: master,
  warehouses: own("Location"),
  racks: through("Rack", "location"),
  suppliers: master,
  reasons: master,
  qcDescriptions: master,
  reservationSources: master,
  referralSources: master,
  // The projection leads with the store's accounts (`adapters/reference.ts`);
  // the rows this filter names are the old, inactive salespeople.
  salesmen: own("Salesperson"),
  categories: master,
  models: own("CatalogModel"),
  gradingCriteria: master,
  gradingRules: master,
  skus: own("Sku"),
  customers: own("Customer"),
  discounts: own("Discount"),
  knowledge: chatbot,
  deposits: own("SupplierDeposit"),
  pos: own("PurchaseOrder"),
  units: own("Unit"),
  reservations: own("Reservation"),
  orders: own("Order"),
  customerPurchases: own("CustomerPurchase"),
  returns: own("UnitReturn"),
  opnames: own("OpnameSession"),
  services: own("ServiceVisit"),
  settlements: own("Settlement"),
  events: through("UnitEvent", "unit"),
  stockMoves: own("StockMove"),
  unitNotes: through("UnitNote", "unit"),
  writeDowns: through("UnitWriteDown", "unit"),
  stockIns: own("StockIn"),
  adjustments: own("StockAdjustment"),
  expenses: own("Expense"),
  incomes: own("ManualIncome"),
  paymentLog: through("PaymentLog", "payment"),
  settlementLog: through("SettlementLog", "settlement"),
  reconciliations: own("Reconciliation"),
  statementLines: own("BankStatementLine"),
  chats: chatbot,
  corrections: chatbot,
  personas: chatbot,
  reservationRequests: chatbot,
};

/** The filter a collection's projection spreads into its `where`; `{}` when shared. */
export function scopeWhere(
  ctx: ProjectContext,
  name: CollectionName,
): Record<string, unknown> {
  const scope = COLLECTION_SCOPE[name];
  return scope.kind === "store" ? scope.where(ctx.store) : {};
}

/**
 * What a create of the collection's row spreads into its `data`: the store,
 * when the row carries its own. A row that reaches its store through a parent
 * has none to set — the parent, already gated, is the store's.
 */
export function stampOf(
  ctx: WriteContext,
  name: CollectionName,
): { storeId: StoreKey } | Record<string, never> {
  const scope = COLLECTION_SCOPE[name];
  return scope.kind === "store" && OWNERSHIP[scope.model].kind === "store"
    ? { storeId: ctx.store }
    : {};
}

/** Is the collection shown in this store at all? The chatbot's only in its own. */
export function visibleIn(store: StoreKey, name: CollectionName): boolean {
  return COLLECTION_SCOPE[name].kind !== "chatbot" || store === CHATBOT_STORE;
}

/**
 * A string that could be a row's id: what the gate looks up. No minimum
 * length beyond one character: production's warehouses are `wh-01`..`wh-04`
 * (five), and the demo shop's ids are shorter still (`c-1`). A value is only
 * ever refused when it IS the id of the other store's row, so a short
 * ordinary value — a status, a grade, a payment code — costs a lookup, not a
 * refusal: no store-owned id equals one (ids are cuids, `prefix_…`, `b2s-…`
 * or `wh-0n`, never a code or a word).
 */
const ID_SHAPED = /^[A-Za-z0-9_-]{1,64}$/;

function idLeaves(value: unknown, out: Set<string>): void {
  if (typeof value === "string") {
    if (ID_SHAPED.test(value)) out.add(value);
  } else if (Array.isArray(value)) {
    for (const v of value) idLeaves(v, out);
  } else if (value !== null && typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) {
      idLeaves(v, out);
    }
  }
}

/** The row a chatbot collection reads, for the refusal's words. */
const CHATBOT_MODEL: Partial<Record<CollectionName, string>> = {
  knowledge: "AgentKnowledge",
  chats: "WaMessage",
  corrections: "AgentCorrection",
  personas: "Persona",
  reservationRequests: "ReservationProposal",
};

/**
 * Refuse a changeset that names a row of another store — "not found", as a
 * row the browser could not have seen. Called by `commitStore` right after
 * the store lock, in every mode, before any number is taken or row locked:
 *
 * (a) any change to a chatbot collection outside `CHATBOT_STORE`;
 * (b) any row key, or any id-shaped string inside a row's base or next,
 *     that is a row of another store (`idsInOtherStore`);
 * (c) a `units` row with a base whose serial has no live unit in `store` —
 *     units are keyed by serial, which (b) cannot see.
 */
export async function assertChangesetInStore(
  tx: Tx,
  store: StoreKey,
  plans: readonly {
    name: CollectionName;
    rows: readonly { key: string; base?: unknown; next?: unknown }[];
  }[],
): Promise<void> {
  for (const p of plans) {
    if (visibleIn(store, p.name)) continue;
    const key = p.rows[0]?.key ?? "";
    throw new StoreValidationError(
      `${CHATBOT_MODEL[p.name] ?? p.name} ${key} tidak ditemukan.`,
      p.name,
      key,
    );
  }

  // Which row of the changeset names each candidate id, for the refusal.
  const namedBy = new Map<string, { name: CollectionName; key: string }>();
  for (const p of plans) {
    for (const r of p.rows) {
      const ids = new Set<string>();
      // A unit's key is its serial, never an id — (c) is its check.
      if (p.name !== "units") ids.add(r.key);
      idLeaves(r.base, ids);
      idLeaves(r.next, ids);
      for (const id of ids) {
        if (!namedBy.has(id)) namedBy.set(id, { name: p.name, key: r.key });
      }
    }
  }
  const foreign = await idsInOtherStore(tx, store, [...namedBy.keys()]);
  // Name the row itself when the changeset is about one, else what it names.
  const first =
    foreign.find((f) => namedBy.get(f.id)?.key === f.id) ?? foreign[0];
  if (first !== undefined) {
    const at = namedBy.get(first.id);
    throw new StoreValidationError(
      `${first.model} ${first.id} tidak ditemukan.`,
      at?.name,
      at?.key,
    );
  }

  const based = (plans.find((p) => p.name === "units")?.rows ?? [])
    .filter((r) => r.base !== undefined)
    .map((r) => r.key);
  if (based.length > 0) {
    const live = await tx.unit.findMany({
      where: { serial: { in: based }, storeId: store, archivedAt: null },
      select: { serial: true },
    });
    const here = new Set(live.map((u) => u.serial));
    const missing = based.find((s) => !here.has(s));
    if (missing !== undefined) {
      throw new StoreValidationError(
        `Unit ${missing} tidak ditemukan.`,
        "units",
        missing,
      );
    }
  }
}
