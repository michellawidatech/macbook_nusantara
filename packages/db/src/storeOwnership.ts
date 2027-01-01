/**
 * Which store a row of every Prisma model belongs to — one database, two
 * stores (docs/superpowers/specs/2026-12-04-one-database-stores-design.md,
 * the "Every Prisma model" table of
 * docs/superpowers/plans/2026-12-04-one-database-stores.md, which this IS).
 *
 * - `store`   — the row carries its own `storeId` (NOT NULL, default `main`,
 *               CHECK main|store2, indexed, never updated; migration
 *               20261204180000_store_columns).
 * - `child`   — reaches its store through a required foreign key (`fk`) to a
 *               store-owned `parent`, which may itself be a child.
 * - `master`  — shared by both stores.
 * - `chatbot` — Gading Serpong's alone, unscoped (the chatbot only serves GS).
 * - `account` — global login data.
 *
 * The record type lists every model the schema has, so a model added without
 * a decision does not compile; test/storeOwnership.test.ts checks every
 * decision against the schema itself (Prisma's DMMF).
 */
import { Prisma, type PrismaClient, type Tx } from "./client.js";
import type { StoreKey } from "./stores.js";

export type Ownership =
  | { kind: "store" }
  | { kind: "child"; fk: string; parent: Prisma.ModelName }
  | { kind: "master" }
  | { kind: "chatbot" }
  | { kind: "account" };

const store: Ownership = { kind: "store" };
const master: Ownership = { kind: "master" };
const chatbot: Ownership = { kind: "chatbot" };
const account: Ownership = { kind: "account" };
const child = (fk: string, parent: Prisma.ModelName): Ownership => ({
  kind: "child",
  fk,
  parent,
});

export const OWNERSHIP: { readonly [M in Prisma.ModelName]: Ownership } = {
  Location: store,
  Supplier: master,
  PurchaseOrder: store,
  PurchaseOrderItem: child("poId", "PurchaseOrder"),
  PurchaseOrderItemSerial: child("itemId", "PurchaseOrderItem"),
  PurchaseOrderFee: child("poId", "PurchaseOrder"),
  PurchaseOrderPackage: child("poId", "PurchaseOrder"),
  ArrivalPhoto: child("poId", "PurchaseOrder"),
  SupplierReturn: store,
  SupplierReturnItem: child("returnId", "SupplierReturn"),
  Category: master,
  CategoryAttribute: master,
  CategoryAttributeOption: master,
  CategoryVariantAxis: master,
  CatalogModel: store,
  ModelIdentifier: store,
  ModelNotDuplicate: child("aModelId", "CatalogModel"),
  ModelAxis: child("modelId", "CatalogModel"),
  ModelAxisValue: child("axisId", "ModelAxis"),
  ModelPhoto: child("modelId", "CatalogModel"),
  Sku: store,
  Unit: store,
  UnitAttribute: child("unitId", "Unit"),
  UnitWriteDown: child("unitId", "Unit"),
  UnitEvent: child("unitId", "Unit"),
  UnitNote: child("unitId", "Unit"),
  UnitNotePhoto: child("noteId", "UnitNote"),
  OpnameSession: store,
  StockMove: store,
  OpnameCount: child("sessionId", "OpnameSession"),
  OpnameScan: child("sessionId", "OpnameSession"),
  QcDescription: master,
  ReferralSource: master,
  Customer: store,
  Order: store,
  OrderItem: child("orderId", "Order"),
  TradeIn: child("orderId", "Order"),
  Payment: store,
  PaymentMethod: master,
  OrderAdjustment: child("orderId", "Order"),
  Discount: store,
  DiscountSku: child("discountId", "Discount"),
  Staff: account,
  StaffSession: account,
  StaffStore: account,
  Shift: store,
  ReservationSource: master,
  Reservation: store,
  ReservationItem: child("reservationId", "Reservation"),
  Shipment: child("orderId", "Order"),
  ShipmentItem: child("shipmentId", "Shipment"),
  ShipmentEvent: child("shipmentId", "Shipment"),
  WarrantyClaim: store,
  PostalCode: master,
  PriceLog: child("skuId", "Sku"),
  PriceReq: child("skuId", "Sku"),
  AuditLog: store,
  Outbox: chatbot,
  IdempotencyKey: store,
  FinSettings: store,
  OpexItem: store,
  AppSetting: master,
  PettyCash: store,
  PettyCashEntry: store,
  DailyQuota: chatbot,
  AppleDbCache: master,
  WaRawEvent: chatbot,
  WaMessage: chatbot,
  ChatMemoryChunk: chatbot,
  ChatReviewRun: chatbot,
  ChatReviewThread: chatbot,
  ChatReviewFlag: chatbot,
  ChatReviewReport: chatbot,
  ChatReviewItem: chatbot,
  ChatReviewItemThread: chatbot,
  ChatMedia: chatbot,
  StockWatch: chatbot,
  WaThreadMemory: chatbot,
  ChatAction: chatbot,
  CustomerProfile: chatbot,
  CustomerProfileFact: chatbot,
  ReservationProposal: chatbot,
  ReservationProposalItem: chatbot,
  AgentRun: chatbot,
  AgentRunStep: chatbot,
  AgentEvaluation: chatbot,
  AgentCache: chatbot,
  AgentKnowledge: chatbot,
  Persona: chatbot,
  AgentCorrection: chatbot,
  IgRawEvent: chatbot,
  IgMedia: chatbot,
  IgComment: chatbot,
  IgContact: chatbot,
  IgConnection: chatbot,
  IgSettings: chatbot,
  Rack: child("locationId", "Location"),
  Reason: master,
  Salesperson: store,
  GradingCriterion: master,
  GradingOption: master,
  GradingRule: master,
  GradingRuleOption: master,
  SkuAxisValue: child("skuId", "Sku"),
  AppleDbHiddenModel: master,
  StockIn: store,
  StockAdjustment: store,
  CustomerAddress: child("customerId", "Customer"),
  OrderFee: child("orderId", "Order"),
  UnitReturn: store,
  Expense: store,
  CustomerPurchase: store,
  CustomerPurchaseItem: child("purchaseId", "CustomerPurchase"),
  ManualIncome: store,
  PaymentLog: child("paymentId", "Payment"),
  Settlement: store,
  SettlementFee: child("settlementId", "Settlement"),
  SettlementLog: child("settlementId", "Settlement"),
  ServiceVisit: store,
  ServiceFee: child("visitId", "ServiceVisit"),
  SupplierDeposit: store,
  DepositAllocation: child("depositId", "SupplierDeposit"),
  OpnameScopeLocation: child("sessionId", "OpnameSession"),
  OpnameScopeRack: child("sessionId", "OpnameSession"),
  OpnameScopeCategory: child("sessionId", "OpnameSession"),
  OpnameScopeCondition: child("sessionId", "OpnameSession"),
  OpnameSurplus: child("sessionId", "OpnameSession"),
  StoreChange: store,
  Reconciliation: store,
  ReconciliationEdit: child("reconciliationId", "Reconciliation"),
  BankStatementLine: store,
  BankStatementMatch: child("lineId", "BankStatementLine"),
  ReconciliationAside: child("reconciliationId", "Reconciliation"),
  ChangeRequest: store,
};

const MODEL_NAMES = Object.keys(OWNERSHIP) as Prisma.ModelName[];

/** Models carrying their own `storeId`. */
export function storeModels(): Prisma.ModelName[] {
  return MODEL_NAMES.filter((m) => OWNERSHIP[m].kind === "store");
}

/** Models whose rows belong to one store: their own `storeId`, or a parent's. */
export function storeOwnedModels(): Prisma.ModelName[] {
  return MODEL_NAMES.filter((m) => {
    const kind = OWNERSHIP[m].kind;
    return kind === "store" || kind === "child";
  });
}

// --- SQL over the table ----------------------------------------------------

const quote = (identifier: string) => `"${identifier.replace(/"/g, '""')}"`;

function dmmfModel(name: Prisma.ModelName) {
  const model = Prisma.dmmf.datamodel.models.find((m) => m.name === name);
  if (model === undefined) throw new Error(`storeOwnership: no model ${name}`);
  return model;
}

/**
 * `FROM "<model>" t0 JOIN <parent> t1 ON … JOIN …` up the chain of children
 * to the first table with a `storeId`, and that column. Table and column
 * names are the model and field names: the schema maps none of them.
 */
function storePath(name: Prisma.ModelName): { from: string; storeId: string } {
  let from = `${quote(name)} t0`;
  let at = name;
  let alias = 0;
  for (let own = OWNERSHIP[at]; own.kind === "child"; own = OWNERSHIP[at]) {
    const { fk, parent } = own;
    const relation = dmmfModel(at).fields.find(
      (f) =>
        f.kind === "object" &&
        f.type === parent &&
        f.relationFromFields?.length === 1 &&
        f.relationFromFields[0] === fk,
    );
    const references = relation?.relationToFields?.[0];
    if (references === undefined) {
      throw new Error(
        `storeOwnership: ${at}.${fk} is not a relation to ${parent}`,
      );
    }
    from += ` JOIN ${quote(parent)} t${alias + 1} ON t${alias + 1}.${quote(references)} = t${alias}.${quote(fk)}`;
    alias += 1;
    at = parent;
  }
  if (OWNERSHIP[at].kind !== "store") {
    throw new Error(`storeOwnership: ${name} does not reach a store table`);
  }
  return { from, storeId: `t${alias}."storeId"` };
}

let idsSql: string | undefined;
let countSql: string | undefined;

/** One UNION ALL over every store-owned model with a single-column text id. */
function idsInOtherStoreSql(): string {
  idsSql ??= storeOwnedModels()
    .flatMap((name) => {
      const id = dmmfModel(name).fields.find((f) => f.isId);
      if (id === undefined) return []; // a composite key: no one id names it
      // A numbered row (`StoreChange`, the change feed's own log) is never
      // named by a changeset, and its number as text would match any digit
      // string in one — a phone, a code — and refuse it as the other store's.
      if (id.type !== "String") return [];
      const { from, storeId } = storePath(name);
      const column = `t0.${quote(id.name)}`;
      return [
        `SELECT '${name}' AS model, ${column} AS id FROM ${from}` +
          ` WHERE ${column} = ANY($1::text[]) AND ${storeId} <> $2::text`,
      ];
    })
    .join("\nUNION ALL\n");
  return idsSql;
}

function countRowsInStoreSql(): string {
  countSql ??= storeOwnedModels()
    .map((name) => {
      const { from, storeId } = storePath(name);
      return `SELECT '${name}' AS model, count(*)::bigint AS n FROM ${from} WHERE ${storeId} = $1::text`;
    })
    .join("\nUNION ALL\n");
  return countSql;
}

/**
 * Of `ids`, the rows of a store-owned model that belong to a store other than
 * `store` — what the sync engine's gate refuses as "not found". Children are
 * judged by the store of the table their chain of parents ends at.
 */
export async function idsInOtherStore(
  db: PrismaClient | Tx,
  store: StoreKey,
  ids: readonly string[],
): Promise<{ model: Prisma.ModelName; id: string }[]> {
  if (ids.length === 0) return [];
  const rows = await db.$queryRawUnsafe<
    { model: Prisma.ModelName; id: string }[]
  >(idsInOtherStoreSql(), [...ids], store);
  return rows.map((r) => ({ model: r.model, id: r.id }));
}

/** Per store-owned model, how many of its rows belong to `store`. */
export async function countRowsInStore(
  db: PrismaClient | Tx,
  store: StoreKey,
): Promise<Record<string, number>> {
  const rows = await db.$queryRawUnsafe<{ model: string; n: bigint }[]>(
    countRowsInStoreSql(),
    store,
  );
  return Object.fromEntries(rows.map((r) => [r.model, Number(r.n)]));
}
