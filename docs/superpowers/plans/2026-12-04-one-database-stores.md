# One database, two stores — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Gading Serpong and Pagedangan run from ONE database (`nusantara_pos_prod`): every store-owned row carries its store, master data lives once, each person has a role per store, Settings splits into Master and Store, and Pagedangan's opening stock is moved in from `nusantara_pos_store2`, which is then retired.

**Architecture:** One Prisma client again. A single executable table (`packages/db/src/storeOwnership.ts`) says, for every Prisma model, whether it is store-owned, a child of a store-owned row, master, chatbot (Gading Serpong only) or an account table; the sync engine reads it through ONE scope entry per collection (`packages/db/src/store/scope.ts`) that filters every projection and stamps every write, and a central commit gate refuses any changeset naming a row of the other store. Accounts get `StaffStore` (role `SUPERADMIN | ADMIN`, Finance and Approve per store); the session's store (`req.store`, unchanged) picks the rows. Pagedangan's data is copied in by a one-transaction move with id remapping, after the migrations have stamped everything `main`; then the second database and every `STORE2_DATABASE_URL` reference go.

**Tech Stack:** TypeScript, Express 5, Prisma 6 / PostgreSQL 16 (hand-written SQL migrations), React + antd 6 + react-i18next, vitest (real Postgres via `TEST_DATABASE_URL`), zsh ops scripts, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-04-one-database-stores-design.md` (binding). It supersedes `docs/superpowers/specs/2026-12-04-store-switcher-design.md`, whose two-database build is live as `v2026.12.04.2` (`docs/stores.md`).

## Global Constraints

- Stores: `main` = Gading Serpong (GS, chatbot yes, no document mark); `store2` = Pagedangan (PGD, chatbot no, document mark `PGD`). One database: `nusantara_pos_prod`.
- Every store-owned table gets `"storeId" TEXT NOT NULL DEFAULT 'main'`, `CHECK ("storeId" IN ('main','store2'))`, an index, and a trigger refusing any UPDATE of `storeId` (moving rows between stores is a non-goal).
- Document numbers: GS unchanged (`PI-2026/12-000006`); PGD `PI-PGD-2026/12-000001` (`<PREFIX>-PGD-<YYYY>/<MM>-<6 digits>`), its own monthly sequence. The 1-argument `next_doc_code(text)` keeps returning GS numbers.
- Roles: `SUPERADMIN` (every store, Master settings, every account, chatbot/WhatsApp/Instagram settings, clearing Activity) and `ADMIN` (their store, its Store settings, its Account tab read-only). Finance and Approve are per store, per person.
- Account mapping: Ersen, Widatech → superadmin, both stores, finance + approve. Dina → GS admin with finance. Hardi, Ririn → GS admin, no finance, no approve. Yopi, Alex → PGD admins on the initial password (`--initial`), no finance, no approve. `agent`, `admin`, `migrasi-b2soft` stay switched off with no store.
- Anti-goals, each tested: a store's rows visible or writable from the other; any loss or renumbering of GS's data; Hardi/Ririn gaining finance or approvals.
- Migrations are additive and must not name people. The legacy `Staff.role/canApprove/canViewFinance/homeStore/stores/canManageStores` columns stay (written in step, never read) until a later release drops them.
- A row of the other store is "not found": 400 `VALIDASI` "… tidak ditemukan." from the sync engine, 404 `TIDAK_DITEMUKAN` from a route.
- `X-Store` / 409 `TOKO_BERUBAH` and the per-store draft keys (`draftKey`, `inboundDraftKey`) stay exactly as built.
- The chatbot only ever sees GS: every chatbot read of a store-owned table filters `storeId = CHATBOT_STORE` (`'main'`).
- Every user-facing string goes through `t("key", "English")` with Indonesian in `apps/web/src/i18n/locales/id.ts` (`apps/web/test/i18n.test.ts` enforces it).
- Money is `BigInt` whole rupiah; `UnitEvent` is append-only (the move inserts events, never updates them); no network I/O inside a transaction; no new JSON columns.
- Tests run against real Postgres: `TEST_DATABASE_URL` (default `postgresql://nusantara@localhost:5432/nusantara_pos_test`); the move's source is `TEST_MOVE_SOURCE_DATABASE_URL` (default `…/nusantara_pos_test_move_source`). Migrate a test database with `DATABASE_URL=<url> pnpm --filter @nusantara/db exec prisma migrate deploy`, then `pnpm --filter @nusantara/db generate`.
- `nusantara_pos_store2` is only ever READ (by the move), then renamed `nusantara_pos_store2_retired` and kept until the owner says delete. `nusantara_pos_app` is never opened.

## Review Focus

- **The same serial in both stores** — Pagedangan receives a serial Gading Serpong holds live: PGD gets its own unit with its own history; GS's unit, timeline and stock are untouched, and a scan in either store finds only its own. Test in Task 11 (`apps/api/test/inbound.test.ts`).
- **A stale or forged id of the other store inside a changeset** — a PGD sale naming a GS customer, a PGD discount on a GS product: refused "tidak ditemukan", nothing written. Tests in Task 3 (discount) and Task 4 (sale).
- **A master change reaching the other store's open tab** — Ersen renames a category while in PGD; a GS tab polling `/api/store/changes` receives it without a reload. Test in Task 3.
- **Access removed while signed in there** — a superadmin removes Hardi from GS while Hardi's session is in GS: his next request is 409 `TOKO_BERUBAH` with the session moved to a store he still has, or 401 when he has none; he is never served from the store he lost. Test in Task 6.
- **A PGD document made through a column-default path** — a hold from the Reservations page, a change request: numbered `RV-PGD-…` / `CR-PGD-…`, and a PGD row carrying a GS number is refused by the database. Test in Task 5.

---

## Rulings on what the spec left open

| Question | Ruling |
|---|---|
| Default `'main'` is a silent leak when a PGD write forgets to stamp | Kept (the spec and a rollback to `v2026.12.04.2` need it). Caught by: the per-collection matrix, a catch-all test that loads the whole demo shop into PGD and counts zero `main` rows (Task 4), composite FKs on the three denormalised children, and the code-mark CHECK on documents. |
| Which `AppSetting` keys are per store | `shop.*` (Shop identity), `story.*` (the price-list story names a location and contacts) and `finance.*` (opening cash/bank, Shopee base — "bank, QRIS/EDC, cash separate per store"). Stored unprefixed for `main` (GS unchanged) and as `store2:<key>` for PGD. Everything else (`battery.*`, `marketplace.*`, `sales.dpAmount`, `sales.dpDays`, `chatbot.*`) is master. Scanner settings are device-local (`localStorage`), unchanged. |
| A person's default warehouse (`Staff.defaultLocationId`) points at a store-owned row | Moves to `StaffStore.defaultLocationId` (per store); the migration copies it into the GS row. |
| Who counts as superadmin in the backfill (the migration may not name people) | `Staff.canManageStores = true` (set live for Ersen and Widatech only). Everyone else non-service becomes ADMIN of `homeStore` with today's `canApprove`/`canViewFinance` — so Dina keeps finance, Hardi/Ririn keep nothing. |
| `canApprove` changes are `widatech`-only today (`APPROVAL_ADMIN_USERNAME`) | Kept on top of the superadmin rule; the spec does not lift it. |
| Suppliers and categories are master, but admins add them while working | Server gate: an EDIT or REMOVAL (a row with a base) of `categories, gradingCriteria, gradingRules, reasons, reservationSources, referralSources, paymentMethods, qcDescriptions`, or a change to a master setting field, needs SUPERADMIN. Inserts stay open (inline "add new" at Inbound/Inventory). Suppliers are not gated (own page, added at Inbound). |
| Activity tab is "Store" but was owner-only | Viewing: any account of that store, rows of that store only. Clearing: superadmin, that store's rows only (`audit_log_clear(p_store)`). |
| Where master-collection changes go in the change feed | One `StoreChange` row per store, so both stores' open tabs see it. |
| Document codes on child tables (`UnitEvent.code` TX, `OrderAdjustment.code`, `Shipment.code`) | Stay globally unique: generated codes carry the store mark so they never collide; `Shipment` is unused and numbered by hand. |
| Salespeople in reports after the merge | New sales name an account (`Order.salesStaffId`); old `Salesperson` rows become inactive and keep naming historic sales; the Account tab carries the Sales / Units sold / Upsell columns the Salespeople tab had. |
| What the move copies besides the named rows | Locations referenced by the moved rows (and their racks); `shop.*`/`story.*` settings as `store2:` keys. Never `finance.*` (they are GS's copies), discounts, activity log, change feed, idempotency keys. Anything not moved is listed in the report. |
| A release before this one after the move | The installer refuses the rollback once PGD has rows in the one database or a PGD admin exists (it would show PGD's stock in GS and ignore roles). |

## Every Prisma model

Decision: **store** = own `storeId`; **child** = reaches its store through a required FK (named) to a store-owned parent; **master** = shared; **chatbot** = GS only, unscoped; **account** = global login data. "Per-store unique" lists the uniqueness that changes in Task 11; blank = unchanged. This table IS `OWNERSHIP` in `packages/db/src/storeOwnership.ts` (Task 1), checked against the Prisma DMMF.

| # | Model | Decision | Via / note | Per-store unique (Task 11) |
|---|---|---|---|---|
| 1 | Location | store | | `(storeId, code)` |
| 2 | Supplier | master | own page, not in Settings | |
| 3 | PurchaseOrder | store | code mark CHECK | `(storeId, code)` |
| 4 | PurchaseOrderItem | child | `poId` → PurchaseOrder | |
| 5 | PurchaseOrderItemSerial | child | `itemId` → PurchaseOrderItem | |
| 6 | PurchaseOrderFee | child | `poId` → PurchaseOrder | |
| 7 | PurchaseOrderPackage | child | `poId` → PurchaseOrder | |
| 8 | ArrivalPhoto | child | `poId` → PurchaseOrder | |
| 9 | SupplierReturn | store | code mark CHECK | `(storeId, code)` |
| 10 | SupplierReturnItem | child | `returnId` → SupplierReturn | |
| 11 | Category | master | | |
| 12 | CategoryAttribute | master | | |
| 13 | CategoryAttributeOption | master | | |
| 14 | CategoryVariantAxis | master | | |
| 15 | CatalogModel | store | `@@unique([id, storeId])` for composite FKs | `(storeId, categoryId, name, year)`; live `productKey` → `(storeId, productKey)` |
| 16 | ModelIdentifier | store | denormalised: composite FK `(modelId, storeId)` → CatalogModel | `(storeId, identifier)` |
| 17 | ModelNotDuplicate | child | `aModelId` → CatalogModel | |
| 18 | ModelAxis | child | `modelId` → CatalogModel | |
| 19 | ModelAxisValue | child | `axisId` → ModelAxis | |
| 20 | ModelPhoto | child | `modelId` → CatalogModel | |
| 21 | Sku | store | denormalised: composite FK `(modelId, storeId)` → CatalogModel; live `variantKey` is already per model | `(storeId, code)` |
| 22 | Unit | store | | `(storeId, serial)` |
| 23 | UnitAttribute | child | `unitId` → Unit | |
| 24 | UnitWriteDown | child | `unitId` → Unit | |
| 25 | UnitEvent | child | `unitId` → Unit; `code` stays global (TX codes marked) | |
| 26 | UnitNote | child | `unitId` → Unit | |
| 27 | UnitNotePhoto | child | `noteId` → UnitNote | |
| 28 | OpnameSession | store | code mark CHECK | `(storeId, code)` |
| 29 | StockMove | store | | |
| 30 | OpnameCount | child | `sessionId` → OpnameSession | |
| 31 | OpnameScan | child | `sessionId` → OpnameSession | |
| 32 | QcDescription | master | | |
| 33 | ReferralSource | master | | |
| 34 | Customer | store | | `(storeId, phone)` |
| 35 | Order | store | code mark CHECK; gains `salesStaffId` (Task 8) | `(storeId, code)` |
| 36 | OrderItem | child | `orderId` → Order | |
| 37 | TradeIn | child | `orderId` → Order | |
| 38 | Payment | store | | |
| 39 | PaymentMethod | master | the "Channels" of money | |
| 40 | OrderAdjustment | child | `orderId` → Order; `code` stays global (marked) | |
| 41 | Discount | store | | `(storeId, code)` |
| 42 | DiscountSku | child | `discountId` → Discount | |
| 43 | Staff | account | legacy role columns kept, unread | |
| 44 | StaffSession | account | `store` column already there | |
| 45 | Shift | store | dormant | |
| 46 | ReservationSource | master | | |
| 47 | Reservation | store | code mark CHECK | `(storeId, code)` |
| 48 | ReservationItem | child | `reservationId` → Reservation | |
| 49 | Shipment | child | `orderId` → Order; dormant, hand-numbered, `code` stays global | |
| 50 | ShipmentItem | child | `shipmentId` → Shipment | |
| 51 | ShipmentEvent | child | `shipmentId` → Shipment | |
| 52 | WarrantyClaim | store | code mark CHECK | `(storeId, code)` |
| 53 | PostalCode | master | reference data | |
| 54 | PriceLog | child | `skuId` → Sku | |
| 55 | PriceReq | child | `skuId` → Sku | |
| 56 | AuditLog | store | index `(storeId, at DESC)`; chatbot rows default `main` | |
| 57 | Outbox | chatbot | | |
| 58 | IdempotencyKey | store | `(key, staffId)` stays; a replay from the other store is refused | |
| 59 | FinSettings | store | dormant; one row per store | `(storeId)` |
| 60 | OpexItem | store | dormant | |
| 61 | AppSetting | master table | per-store keys prefixed `store2:` (see Rulings) | |
| 62 | PettyCash | store | dormant; one row per store | `(storeId)` |
| 63 | PettyCashEntry | store | own column: its `shiftId` is optional | |
| 64 | DailyQuota | chatbot | | |
| 65 | AppleDbCache | master | | |
| 66 | WaRawEvent | chatbot | | |
| 67 | WaMessage | chatbot | | |
| 68 | ChatMemoryChunk | chatbot | | |
| 69 | ChatReviewRun | chatbot | | |
| 70 | ChatReviewThread | chatbot | | |
| 71 | ChatReviewFlag | chatbot | | |
| 72 | ChatMedia | chatbot | | |
| 73 | StockWatch | chatbot | names GS models/skus only | |
| 74 | WaThreadMemory | chatbot | | |
| 75 | ChatAction | chatbot | | |
| 76 | CustomerProfile | chatbot | | |
| 77 | CustomerProfileFact | chatbot | | |
| 78 | ReservationProposal | chatbot | the bot's proposals, GS reservations only | |
| 79 | ReservationProposalItem | chatbot | | |
| 80 | AgentRun | chatbot | | |
| 81 | AgentRunStep | chatbot | | |
| 82 | AgentEvaluation | chatbot | | |
| 83 | AgentCache | chatbot | | |
| 84 | AgentKnowledge | chatbot | `knowledge` collection | |
| 85 | Persona | chatbot | | |
| 86 | AgentCorrection | chatbot | | |
| 87 | IgRawEvent | chatbot | | |
| 88 | IgMedia | chatbot | | |
| 89 | IgComment | chatbot | | |
| 90 | IgContact | chatbot | | |
| 91 | IgConnection | chatbot | | |
| 92 | IgSettings | chatbot | | |
| 93 | Rack | child | `locationId` → Location | |
| 94 | Reason | master | | |
| 95 | Salesperson | store | historic GS rows, all set inactive (Task 8) | |
| 96 | GradingCriterion | master | | |
| 97 | GradingOption | master | | |
| 98 | GradingRule | master | | |
| 99 | GradingRuleOption | master | | |
| 100 | SkuAxisValue | child | `skuId` → Sku | |
| 101 | AppleDbHiddenModel | master | | |
| 102 | StockIn | store | | |
| 103 | StockAdjustment | store | | |
| 104 | CustomerAddress | child | `customerId` → Customer | |
| 105 | OrderFee | child | `orderId` → Order | |
| 106 | UnitReturn | store | code mark CHECK | `(storeId, code)` |
| 107 | Expense | store | | |
| 108 | CustomerPurchase | store | code mark CHECK | `(storeId, code)` |
| 109 | CustomerPurchaseItem | child | `purchaseId` → CustomerPurchase | |
| 110 | ManualIncome | store | | |
| 111 | PaymentLog | child | `paymentId` → Payment | |
| 112 | Settlement | store | | |
| 113 | SettlementFee | child | `settlementId` → Settlement | |
| 114 | SettlementLog | child | `settlementId` → Settlement | |
| 115 | ServiceVisit | store | | |
| 116 | ServiceFee | child | `visitId` → ServiceVisit | |
| 117 | SupplierDeposit | store | | |
| 118 | DepositAllocation | child | `depositId` → SupplierDeposit | |
| 119 | OpnameScopeLocation | child | `sessionId` → OpnameSession | |
| 120 | OpnameScopeRack | child | `sessionId` → OpnameSession | |
| 121 | OpnameScopeCategory | child | `sessionId` → OpnameSession | |
| 122 | OpnameScopeCondition | child | `sessionId` → OpnameSession | |
| 123 | OpnameSurplus | child | `sessionId` → OpnameSession | |
| 124 | StoreChange | store | index `(storeId, id)`; master changes written once per store | |
| 125 | Reconciliation | store | `@@unique([id, storeId])` for the composite FK | `(storeId, kind, pot, periodStart)` |
| 126 | ReconciliationEdit | child | `reconciliationId` → Reconciliation | |
| 127 | BankStatementLine | store | denormalised: composite FK `(reconciliationId, storeId)` → Reconciliation | |
| 128 | BankStatementMatch | child | `lineId` → BankStatementLine | |
| 129 | ReconciliationAside | child | `reconciliationId` → Reconciliation | |
| 130 | ChangeRequest | store | code mark CHECK; decided in its own store | `(storeId, code)` |
| 131 | StaffStore (new, Task 2) | account | | |

Unique keys that stay global, and why: `UnitEvent.code`, `OrderAdjustment.code`, `Shipment.code` (above); `PurchaseOrderItemSerial (itemId, serial)`, `OpnameScan`/`OpnameSurplus (sessionId, serial)`, `BankStatementLine (reconciliationId, lineNo)`, `UnitAttribute`, `SkuAxisValue`, `DiscountSku`, `ReservationProposal*`, `ReconciliationAside_*_active_key`, `OrderItem_unitId_unreturned_key`, `Expense.serviceFeeId` (all keyed by a parent or row id that is already in one store); `IdempotencyKey (key, staffId)`; every master and chatbot unique; `Staff.username`; `AppSetting.key` (prefix).

---

### Task 1: Store columns, the ownership table, store-marked document numbers

**Files:**
- Create: `packages/db/prisma/migrations/20261204180000_store_columns/migration.sql`
- Create: `packages/db/src/storeOwnership.ts`, `packages/db/src/docCodes.ts`
- Modify: `packages/db/prisma/schema.prisma` (the 36 **store** models: `storeId String @default("main")` + `@@index([storeId])`, `AuditLog @@index([storeId, at(sort: Desc)])`, `StoreChange @@index([storeId, id])`; `CatalogModel`/`Reconciliation @@unique([id, storeId])`; Sku, ModelIdentifier, BankStatementLine relations become `fields: [<fk>, storeId], references: [id, storeId], onDelete: Restrict`), `packages/db/src/stores.ts` (add `docMark`, `short`, `CHATBOT_STORE`, `isStoreKey`), `packages/db/src/index.ts`
- Test: `packages/db/test/storeOwnership.test.ts`, `packages/db/test/oneDatabase.test.ts`

**Interfaces:**
- Consumes: `StoreKey`, `STORES`, `MAIN_STORE` from `packages/db/src/stores.ts`.
- Produces:
  - `StoreDef` gains `readonly short: "GS" | "PGD"` and `readonly docMark: string | null` (`main` → `null`, `store2` → `"PGD"`); `export const CHATBOT_STORE: StoreKey = "main"`; `export function isStoreKey(key: string): key is StoreKey`.
  - `type Ownership = { kind: "store" } | { kind: "child"; fk: string; parent: Prisma.ModelName } | { kind: "master" } | { kind: "chatbot" } | { kind: "account" }`; `OWNERSHIP: { readonly [M in Prisma.ModelName]: Ownership }` (the table above, rows 1–130).
  - `storeModels(): Prisma.ModelName[]` (kind `store`) and `storeOwnedModels(): Prisma.ModelName[]` (`store` + `child`).
  - `idsInOtherStore(db: PrismaClient | Tx, store: StoreKey, ids: readonly string[]): Promise<{ model: Prisma.ModelName; id: string }[]>` — one `UNION ALL` over every store-owned model, children joined up their FK chain to the first table with `storeId`.
  - `countRowsInStore(db: PrismaClient | Tx, store: StoreKey): Promise<Record<string, number>>` — per store-owned model, rows belonging to `store`.
  - `nextDocCode(tx: Tx, prefix: string, store: StoreKey): Promise<string>` (`SELECT next_doc_code($prefix, $store)`).
  - SQL: `next_doc_code(p_prefix text, p_store text)` (GS: today's sequences `doccode_<prefix>_<yyyy>_<mm>`; PGD: `doccode_pgd_<prefix>_<yyyy>_<mm>`, format `<P>-PGD-<YYYY>/<MM>-<000001>`; unknown store raises); `next_doc_code(p_prefix text)` = `next_doc_code(p_prefix, 'main')`; `doc_code_advance(p_code text) RETURNS void` (SECURITY DEFINER; parses either form, `setval` to `greatest(current, n)`, creating the sequence); `audit_log_clear(p_store text) RETURNS integer` and the 0-arg form redefined to clear `main` only; trigger function `store_id_immutable()`; per coded table (PurchaseOrder, SupplierReturn, OpnameSession, Order, Reservation, WarrantyClaim, CustomerPurchase, ChangeRequest, UnitReturn) `CHECK ((code LIKE '%-PGD-%') = ("storeId" = 'store2'))` named `"<Table>_code_store_mark"`. Grants: EXECUTE on the 2-arg `next_doc_code` to `nusantara_app, nusantara_agent`; on `doc_code_advance` and `audit_log_clear(text)` to `nusantara_app`.

- [ ] **Step 1: Write the failing tests**

`packages/db/test/storeOwnership.test.ts`:
```ts
it("places every Prisma model exactly once", () => {
  expect(Object.keys(OWNERSHIP).sort()).toEqual(Prisma.dmmf.datamodel.models.map((m) => m.name).sort());
});
it("gives every store table a storeId and every child a required foreign key to a store-owned parent", () => {
  // via Prisma.dmmf: kind "store" ⇒ field storeId (String, required, default "main");
  // kind "child" ⇒ `fk` is a required scalar of a relation whose model is `parent`, and `parent` is store or child
  expect(problems).toEqual([]);
});
it("finds a row of the other store by id, through its parents", async () => {
  // main: Location, Sku (+ model), Unit, UnitEvent, UnitNote, UnitNotePhoto
  expect(await idsInOtherStore(db, "store2", [unitId, eventId, photoId])).toEqual(
    expect.arrayContaining([{ model: "Unit", id: unitId }, { model: "UnitEvent", id: eventId }, { model: "UnitNotePhoto", id: photoId }]));
  expect(await idsInOtherStore(db, "main", [unitId, eventId, photoId])).toEqual([]);
});
```
`packages/db/test/oneDatabase.test.ts`:
```ts
it("gives every store table a storeId that defaults to main and knows only main and store2") // information_schema + pg_constraint, for each storeModels(): default 'main'::text, NOT NULL, CHECK present → missing = []
it("refuses to move a row to the other store") // UPDATE "Location" SET "storeId"='store2' rejects /store_id_immutable/
it("numbers Gading Serpong exactly as before and Pagedangan with its mark") // next_doc_code('PI','main') ~ /^PI-\d{4}\/\d{2}-\d{6}$/; next_doc_code('PI','store2') ends "-000001" then "-000002" and matches /^PI-PGD-\d{4}\/\d{2}-\d{6}$/; next_doc_code('PI') continues main's sequence (+1)
it("refuses a Pagedangan document with a Gading Serpong number, and the reverse") // INSERT Order storeId store2 code 'SI-2026/12-000999' rejects /Order_code_store_mark/; main with 'SI-PGD-2026/12-000999' rejects likewise
it("advances a store's numbering past a moved code") // doc_code_advance('PI-PGD-2026/12-000005') → SELECT last_value FROM doccode_pgd_pi_2026_12 = 5; advancing with 000003 leaves 5
it("keeps a variant in its product's store") // Sku with storeId 'main' on a store2 CatalogModel rejects (foreign key)
it("clears only one store's activity") // AuditLog rows in both; audit_log_clear('store2') = 1 and main's row remains; audit_log_clear() clears main only
```

- [ ] **Step 2: Run them to verify they fail**

Run: `TEST_DATABASE_URL=postgresql://nusantara@localhost:5432/nusantara_pos_test pnpm --filter @nusantara/db exec vitest run test/storeOwnership.test.ts test/oneDatabase.test.ts`
Expected: FAIL — `Cannot find module '../src/storeOwnership.js'` and `column "storeId" does not exist`.

- [ ] **Step 3: Write the migration and schema** as the Produces block states. The column add is one `ALTER TABLE … ADD COLUMN "storeId" TEXT NOT NULL DEFAULT 'main'` per store table (metadata-only on PG16); CHECKs, indexes and the immutability trigger are generated by one `DO $$ … FOREACH t IN ARRAY ARRAY[…36 names…]` loop so the list appears once. End with a `DO $check$` that raises if any store table lacks the column (the repo's pattern). Then `pnpm --filter @nusantara/db generate` and fix the compile errors the three composite relations cause (`pnpm -r typecheck`).

- [ ] **Step 4: Implement `storeOwnership.ts` and `docCodes.ts`**; export both from `src/index.ts`.

- [ ] **Step 5: Migrate the test database and run the tests**

Run: `DATABASE_URL=postgresql://nusantara@localhost:5432/nusantara_pos_test pnpm --filter @nusantara/db exec prisma migrate deploy && TEST_DATABASE_URL=… pnpm --filter @nusantara/db exec vitest run test/storeOwnership.test.ts test/oneDatabase.test.ts && pnpm -r typecheck`
Expected: PASS (10 tests); typecheck clean.

- [ ] **Step 6: Run the db suite** — `TEST_DATABASE_URL=… pnpm --filter @nusantara/db test` → all pass (nothing else changed behaviour).

- [ ] **Step 7: Commit** — `git commit -m "feat(db): one database — storeId on every store-owned table, the ownership table, Pagedangan's marked document numbers"`

### Task 2: Accounts — StaffStore, the backfill, access functions

**Files:**
- Create: `packages/db/prisma/migrations/20261204180100_staff_store/migration.sql`, `packages/db/src/staffAccess.ts`
- Modify: `packages/db/prisma/schema.prisma` (enum `StoreRole { SUPERADMIN ADMIN }`; model `StaffStore { staffId, store, role, canApprove @default(false), canViewFinance @default(false), defaultLocationId String?; @@id([staffId, store]) }`, relations to Staff and Location `onDelete: Restrict`), `packages/db/src/storeOwnership.ts` (row 131: `account`), `packages/db/src/index.ts`
- Test: `packages/db/test/staffAccess.test.ts`

**Interfaces:**
- Consumes: `StoreKey`, `STORES`, `MAIN_STORE`, `SERVICE_ACCOUNT_USERNAMES`.
- Produces:
  - SQL `staff_store_backfill() RETURNS integer` — for every non-service `Staff` with no `StaffStore` row: `canManageStores` ⇒ a `SUPERADMIN` row for `main` and `store2` with the account's `canApprove`/`canViewFinance`; otherwise one `ADMIN` row for `homeStore` with them; `defaultLocationId` copied into the `homeStore` row. Returns rows inserted. The migration creates and calls it. `CHECK (store IN ('main','store2'))`. Grants: `SELECT, INSERT, UPDATE, DELETE ON "StaffStore" TO nusantara_app`; EXECUTE on the function to `nusantara_app`.
  - `type StoreRole = "SUPERADMIN" | "ADMIN"`; `interface StoreAccess { store: StoreKey; role: StoreRole; canApprove: boolean; canViewFinance: boolean; defaultLocationId: string | null }`.
  - `accessOf(db: PrismaClient | Tx, staffId: string): Promise<StoreAccess[]>` (in `STORES` order).
  - `homeStoreOf(access: readonly StoreAccess[]): StoreKey | undefined` — first `ADMIN` row in `STORES` order; else `main` when any row is `SUPERADMIN`; else `undefined`.
  - `setStoreAccess(tx: Tx, input: { staffId: string; store: StoreKey; role: StoreRole; canApprove: boolean; canViewFinance: boolean }): Promise<void>` — SUPERADMIN ⇒ a SUPERADMIN row in every store (new rows take the given flags; existing rows keep theirs except `store`'s); ADMIN on an account that was SUPERADMIN ⇒ only `store`'s row remains. Calls `syncLegacyColumns`.
  - `removeStoreAccess(tx: Tx, staffId: string, store: StoreKey): Promise<void>` — refuses (`StoreAccessError`) a SUPERADMIN and the last row of an account; calls `syncLegacyColumns`.
  - `syncLegacyColumns(tx: Tx, staffId: string): Promise<void>` — `role` = OWNER iff SUPERADMIN else STAFF; `homeStore` = `homeStoreOf`; `stores` = row stores; `canManageStores` = SUPERADMIN; `canApprove`/`canViewFinance` = the home row's.
  - `setDefaultLocation(tx: Tx, staffId: string, store: StoreKey, locationId: string | null): Promise<void>` — refuses a location of another store.
  - `class StoreAccessError extends Error`.

- [ ] **Step 1: Write the failing tests** (`packages/db/test/staffAccess.test.ts`):
```ts
it("backfills the owner's mapping", async () => {
  // fixtures: ersen & widatech (OWNER, canManageStores, approve, finance), dina (OWNER, finance only),
  // hardi & ririn (STAFF, nothing), agent (service, inactive); then SELECT staff_store_backfill()
  expect(rows).toEqual([
    ["dina","main","ADMIN",false,true], ["ersen","main","SUPERADMIN",true,true], ["ersen","store2","SUPERADMIN",true,true],
    ["hardi","main","ADMIN",false,false], ["ririn","main","ADMIN",false,false],
    ["widatech","main","SUPERADMIN",true,true], ["widatech","store2","SUPERADMIN",true,true],
  ]); // ordered by username, store; no row for agent
});
it("runs again without touching an account that already has access") // second call returns 0, rows unchanged
it("lands an admin in their store and a superadmin in Gading Serpong") // homeStoreOf([{store2 ADMIN}]) = "store2"; superadmin → "main"; [] → undefined
it("makes a superadmin a superadmin in every store") // setStoreAccess(dina, store2, SUPERADMIN) → main & store2 both SUPERADMIN
it("demotes a superadmin to an admin of one store") // setStoreAccess(ersen, store2, ADMIN) → only store2 ADMIN
it("refuses to remove a superadmin or an account's last store") // removeStoreAccess rejects StoreAccessError twice
it("keeps the old columns honest for a rollback") // Yopi ADMIN store2 → role STAFF, homeStore store2, stores {store2}, canManageStores false
it("keeps a default warehouse per store, and refuses one of the other store")
```

- [ ] **Step 2: Run to verify failure** — `TEST_DATABASE_URL=… pnpm --filter @nusantara/db exec vitest run test/staffAccess.test.ts` → FAIL (`relation "StaffStore" does not exist`).

- [ ] **Step 3: Migration + schema + `staffAccess.ts`** per Produces; `generate`.

- [ ] **Step 4: Migrate the test database, run the tests** → PASS (8). `pnpm -r typecheck` clean. The ownership test from Task 1 passes with 131 models.

- [ ] **Step 5: Commit** — `git commit -m "feat(db): a role per store — StaffStore, the backfill from today's accounts, access functions"`

### Task 3: The sync engine's store scope, its gate, and the reference and catalogue collections

**Files:**
- Create: `packages/db/src/store/scope.ts`, `packages/store/src/settingsScope.ts`
- Modify: `packages/db/src/store/context.ts`, `project.ts`, `commit.ts`, `changes.ts`, `index.ts`; `packages/db/src/store/adapters/reference.ts`, `catalogue.ts`, `singletons.ts`; `packages/store/src/index.ts`
- Test: `packages/db/test/storeIsolation.test.ts` (new), `packages/db/test/store.test.ts` (callers pass `store: "main"`)

**Interfaces:**
- Consumes: `OWNERSHIP`, `idsInOtherStore`, `CHATBOT_STORE` (Task 1); `StaffStore`, `setDefaultLocation` (Task 2).
- Produces:
  - `ProjectContext { readonly staffId: string; readonly store: StoreKey }`; `WriteContext` constructor `(tx, staffId, store: StoreKey, mode, now?)` with `readonly store`; `CommitInput.store: StoreKey` (required); `snapshotStore(db, ctx)`, `storeChangesSince(db, ctx, after)` unchanged in shape, now store-filtered.
  - `type CollectionScope = { kind: "master" } | { kind: "chatbot" } | { kind: "store"; model: Prisma.ModelName; where: (store: StoreKey) => Record<string, unknown> }`.
  - `COLLECTION_SCOPE: { readonly [C in CollectionName]: CollectionScope }` — the ONE place per collection:

    | master | `paymentMethods, suppliers, reasons, qcDescriptions, reservationSources, referralSources, categories, gradingCriteria, gradingRules` |
    |---|---|
    | chatbot | `knowledge, chats, corrections, personas, reservationRequests` |
    | store, `{ storeId }` | `warehouses (Location), salesmen (Salesperson; Task 8 adds accounts), models, skus, customers, discounts, deposits (SupplierDeposit), pos, units, reservations, orders, customerPurchases, returns (UnitReturn), opnames, services (ServiceVisit), settlements, stockMoves, stockIns, adjustments (StockAdjustment), expenses, incomes (ManualIncome), reconciliations, statementLines` |
    | store, through a parent | `racks {location:{storeId}}`, `events / unitNotes / writeDowns {unit:{storeId}}`, `paymentLog {payment:{storeId}}`, `settlementLog {settlement:{storeId}}` |
  - `scopeWhere(ctx: ProjectContext, name: CollectionName): Record<string, unknown>` (`{}` for master) — every adapter's `project` spreads it into its `where`; `stampOf(ctx: WriteContext, name: CollectionName): { storeId: StoreKey } | Record<string, never>` — every create of a store-model row spreads it (rows of other store models an adapter writes, e.g. a Payment from an order, set `storeId: ctx.store` directly).
  - `visibleIn(store: StoreKey, name: CollectionName): boolean` — chatbot collections only in `CHATBOT_STORE`; `project.ts` returns `[]` for an invisible collection without calling its adapter.
  - `assertChangesetInStore(tx: Tx, store: StoreKey, plans: readonly { name: CollectionName; rows: readonly { key: string; base?: unknown; next?: unknown }[] }[]): Promise<void>` — called by `commitStore` right after the store lock, in every mode. Refuses with `StoreValidationError("<Model> <id> tidak ditemukan.", collection, key)`: (a) any plan for a chatbot collection outside `CHATBOT_STORE`; (b) any row key, or any string leaf of `base`/`next` shaped like an id (`/^[A-Za-z0-9_-]{6,64}$/`), that `idsInOtherStore` finds; (c) a `units` row with a base whose serial has no live unit in `store`.
  - `recordStoreChanges(tx: Tx, store: StoreKey, entries: Iterable<readonly [string, string]>): Promise<void>` — entries of master collections and of the `settings`/`appleDbHidden` singletons are written once per store in `STORES`.
  - `lockRows(tx, table, column, keys, store?: StoreKey)` — `store` required when `column === "serial"` (adds `AND "storeId" = $2`); `WriteContext.findUnitId(serial)` is scoped to `ctx.store`.
  - `packages/store/src/settingsScope.ts`: `STORE_SETTING_PREFIXES = ["shop.", "story.", "finance."] as const`; `storedSettingKey(store: string, key: string): string` (`main` or a master key → `key`; else `` `${store}:${key}` ``); `SETTING_FIELD_SCOPE: { readonly [F in keyof SettingsRow]: "master" | "store" }` (for the API's gate in Task 6).
  - `projectSettings(tx, store)`, `writeSettings(ctx, base, next)` read/write through `storedSettingKey`; `projectMyWarehouse(tx, ctx)` reads `StaffStore.defaultLocationId` for `(staffId, store)` and falls back to the store's first active `TOKO` location; `writeMyWarehouse` refuses a location outside `ctx.store` with its existing "Gudang … tidak ditemukan." and then calls `setDefaultLocation`; `myWarehouseId` change rows are recorded in `ctx.store`; `activePersonaId` projects `""` outside `CHATBOT_STORE`.

- [ ] **Step 1: Write the failing tests** (`packages/db/test/storeIsolation.test.ts`). Fixture: `truncateAll`; an actor with SUPERADMIN rows in both stores; the demo shop (`apps/web/src/mock/seed.ts`, as `store.test.ts` loads it) committed with `mode: "import"` into the SOURCE store — for `store2` through `asPagedangan(shop)`, a helper that rewrites every document code `XX-YYYY/MM-…` to `XX-PGD-YYYY/MM-…`. `beforeAll` asserts the source snapshot has ≥ 1 row in every collection under test; a collection the demo lacks gets one row through `commitStore` in the test's `ensureRow(name)` — never a skip.
```ts
const T3 = ["warehouses","racks","salesmen","models","skus","customers","discounts","expenses","incomes"] as const;
/** The writes tried from the other store: an update and a removal of its row; for an
 *  append-only collection (events, stockIns, paymentLog, settlementLog — refused before
 *  the gate otherwise) an insert of a copy under a fresh key, which still names the
 *  other store's unit / payment / settlement. */
const APPEND_ONLY_NAMES: readonly CollectionName[] = ["events", "stockIns", "paymentLog", "settlementLog"]; // commit.ts's APPEND_ONLY
const attempts = (name: CollectionName, row: Row) => APPEND_ONLY_NAMES.includes(name)
  ? [{ key: `x_${keyOf(name, row)}`, next: { ...row, id: `x_${keyOf(name, row)}` } }]
  : [{ key: keyOf(name, row), base: row, next: row }, { key: keyOf(name, row), base: row }];
describe.each([["main","store2"],["store2","main"]] as const)("from %s to %s", (source, other) => {
  it.each(T3)("%s: the other store's row is neither returned nor writable", async (name) => {
    const own = (await snapshotStore(db, { staffId: ACTOR, store: source })).db[name] as Row[];
    const seen = (await snapshotStore(db, { staffId: ACTOR, store: other })).db[name] as Row[];
    expect(own.length).toBeGreaterThan(0);
    expect(seen).toEqual([]);
    for (const change of attempts(name, own[0]!)) {
      await expect(commitStore(db, { staffId: ACTOR, store: other, changes: { collections: { [name]: { rows: [change] } } } }))
        .rejects.toThrow(/tidak ditemukan/);
    }
    expect(comparable((await snapshotStore(db, { staffId: ACTOR, store: source })).db[name])).toBe(comparable(own));
  });
});
it("sends master lists to both stores") // every master collection: snapshot(main)[name] deep-equals snapshot(store2)[name]
it("shows a master change to the other store's open tab") // cursor c from store2; commit a categories edit as main; storeChangesSince(db,{store:"store2"},c).rows.categories has the row
it("keeps a Pagedangan change out of Gading Serpong's feed") // commit a store2 customer; storeChangesSince(main, c).rows.customers undefined
it("refuses a Pagedangan discount on a Gading Serpong product") // store2 commit inserting a discount whose modelId is a main model → /tidak ditemukan/; no Discount row with storeId store2
it("keeps shop identity per store and battery bands shared") // store2 writes shopName "MN Pagedangan" + batteryGoodMin 85; main settings: shopName unchanged, batteryGoodMin 85; AppSetting key "store2:shop.name" exists
it("keeps each person's default warehouse per store") // myWarehouseId set in store2 to a store2 location; main's projection unchanged; a main location from store2 → /tidak ditemukan/
it("sends Pagedangan no chatbot rows and refuses its knowledge writes") // snapshot(store2): knowledge/chats/corrections/personas/reservationRequests = [], activePersonaId ""; a knowledge insert as store2 → /tidak ditemukan|toko ini/
```

- [ ] **Step 2: Run to verify failure** — `TEST_DATABASE_URL=… pnpm --filter @nusantara/db exec vitest run test/storeIsolation.test.ts` → FAIL (type error: `store` not in `ProjectContext`).

- [ ] **Step 3: Implement** `scope.ts`, `settingsScope.ts`, the context/project/commit/changes plumbing, and scope the adapters in `reference.ts`, `catalogue.ts`, `singletons.ts` (every `findMany/findFirst/findUnique/count/aggregate` on a store model gets `scopeWhere`/`storeId`; every create gets `stampOf`; `sortOrder` maxima are per store). `storeChangesSince` keeps global min/max for the RESET rule and filters rows by `ctx.store`. Callers outside `packages/db` (`apps/api/src/routes/store.ts`, `routes/changeRequests.ts`, `apps/worker/src/actions.ts`) pass `MAIN_STORE` with a trailing `// store: Task 6` or `// store: Task 10` so the repo compiles; those tasks remove every marker.

- [ ] **Step 4: Run** `storeIsolation.test.ts` and `store.test.ts` → PASS (18 matrix + 7 named; store.test unchanged in count).

- [ ] **Step 5: Commit** — `git commit -m "feat(store): one scope per collection — projections filtered and writes stamped by store, a gate refusing the other store's rows, master changes fanned out"`

### Task 4: The documents and ledger collections

**Files:**
- Modify: `packages/db/src/store/adapters/units.ts`, `stock.ts`, `documents.ts`, `reconciliation.ts`, `requests.ts`; `packages/db/src/store/commit.ts` (numbers via `next_doc_code(prefix, ctx.store)`; `verifyLedger` and `unitsBefore` scoped to `ctx.store`)
- Test: `packages/db/test/storeIsolation.test.ts`

**Interfaces:**
- Consumes: everything Task 3 produces; `nextDocCode` (Task 1).
- Produces: no new names. Every adapter in these files uses `scopeWhere`/`stampOf`; raw SQL in `units.ts` (lines ~1032, ~1073) filters through `"Unit"."storeId"`; `unit_event_drop`, `reconciliation_*_drop` are only ever handed ids the gate has passed.

- [ ] **Step 1: Write the failing tests** (same file):
```ts
const T4 = ["deposits","pos","units","reservations","orders","customerPurchases","returns","opnames","services","settlements",
  "events","stockMoves","unitNotes","writeDowns","stockIns","adjustments","paymentLog","settlementLog","reconciliations","statementLines"] as const;
// the it.each matrix of Task 3 now runs over [...T3, ...T4]
it("covers every store-owned collection") // expect([...T3, ...T4].sort()).toEqual(COLLECTION_NAMES.filter((n) => COLLECTION_SCOPE[n].kind === "store").sort())
it("leaves nothing in Gading Serpong when the demo shop is loaded into Pagedangan") // after the store2 load: every entry of countRowsInStore(db, "main") is 0, except StoreChange (master changes fan out to both stores by design)
it("numbers a Pagedangan sale SI-PGD-… and a Gading Serpong sale as before") // live commits with provisional "SI-2026/12-Tabc1234": result.codes → /^SI-PGD-\d{4}\/\d{2}-000001$/ (store2) and /^SI-\d{4}\/\d{2}-\d{6}$/ (main)
it("refuses a Pagedangan sale that names a Gading Serpong customer") // store2 order with customerId of a main customer → /tidak ditemukan/; no store2 Order row
it("sells a Pagedangan unit and only Pagedangan's ledger moves") // store2 sale of a store2 serial; main units/events snapshots unchanged
```

- [ ] **Step 2: Run to verify failure** → FAIL (T4 collections leak: e.g. `orders: expected [] to equal …`).

- [ ] **Step 3: Implement** the scoping in the five adapter files and the commit's numbering.

- [ ] **Step 4: Run** `storeIsolation.test.ts`, `store.test.ts`, `txn.test.ts`, `invariants.test.ts` → PASS (matrix 58 + named).

- [ ] **Step 5: Commit** — `git commit -m "feat(store): documents and the ledger per store — every collection proven invisible and unwritable from the other store"`

### Task 5: The db functions outside the engine take the store

**Files:**
- Modify: `packages/db/src/withUnitLocks.ts`, `appendUnitEvent.ts`, `reservations.ts`, `reservationRequests.ts`, `inbound.ts`, `units.ts`, `purchaseOrders.ts`, `changeRequests.ts`, `seed.ts`, `import-b2soft-cli.ts`
- Test: `packages/db/test/storeFunctions.test.ts` (new); existing `inbound.test.ts`, `txn.test.ts`, `invariants.test.ts`, `seed.test.ts` pass `store: "main"`

**Interfaces:**
- Consumes: `nextDocCode`, `recordStoreChanges(tx, store, …)`, `CHATBOT_STORE`.
- Produces (rule: an input object gains `readonly store: StoreKey`; positional functions take `store` right after the client):
  - `withUnitLocks(tx: Tx, store: StoreKey, serials: readonly string[]): Promise<LockedUnit[]>`
  - `AppendUnitEventInput.store`; a transfer's code is `nextDocCode(tx, "TX", store)`.
  - `CreateHoldInput.store`, `CreateVisitInput.store`, `ReleaseHoldInput.store`, `rescheduleHold`'s input `.store`; `reprojectHold(tx, store, id)`, `reprojectHolds(tx, store, …)`, `heldSerials(tx, store, …)`, `listHolds(db, store, …)`, `getHold(db, store, id)`. Reservations are created with `code: await nextDocCode(tx, "RV", store)`; customers are found by `{ storeId: store, phone }`; the advisory lock key becomes `` `hold:${store}:${phone}` ``.
  - `ReceiveUnitInput.store`, `AcceptUnitsInput.store` (the location and SKU must be the store's → `NotFoundError`).
  - `unitTimeline(db, store, serial)`, `searchUnits(db, store, query)`; `listPurchaseOrders(db, store, query)`, `purchaseOrderDetail(db, store, id)`, `setPurchaseOrderClosed(tx, store, …)`.
  - `CreateChangeRequestInput.store`, `ListChangeRequestsInput.store`, `DecideInput.store` — `code: nextDocCode(tx, "CR", store)`; approving a request of another store is `NotFoundError`; the approved changeset commits with `store: request.storeId`.
  - `approveRequest`/`rejectRequest`/`getRequest` (the bot's proposals) work in `CHATBOT_STORE` only.
  - `seed(db, { …, store?: StoreKey })` (default `main`); the B2Soft import passes `store: "main"`.

- [ ] **Step 1: Write the failing tests** (`storeFunctions.test.ts`):
```ts
it("does not find a Gading Serpong serial from Pagedangan") // appendUnitEvent({ store: "store2", serial: gsSerial, … }) rejects NotFoundError; the unit's events unchanged
it("numbers a Pagedangan hold made from the Reservations page RV-PGD-…") // createHold({ store: "store2", … }).code ~ /^RV-PGD-\d{4}\/\d{2}-000001$/   (Review Focus)
it("numbers a Pagedangan change request CR-PGD-…, and the database refuses a Gading Serpong number on it") // createChangeRequest(store2).code ~ /^CR-PGD-/; a raw INSERT with storeId store2 and code 'CR-2026/12-000001' rejects /code_store_mark/   (Review Focus)
it("numbers a Pagedangan transfer TX-PGD-…")
it("receives a unit into Pagedangan and refuses a Gading Serpong warehouse for it") // receiveUnit(store2, store2 location) → Unit.storeId store2; with a main locationId → NotFoundError
it("searches and shows only the store's units") // searchUnits(db,"store2",{q:gsSerial}) = []; unitTimeline(db,"store2",gsSerial) rejects NotFoundError
it("decides a change request only in its own store") // approveChangeRequest({ store: "main", id: pgdRequestId }) rejects NotFoundError
it("lists only the store's purchase orders and holds")
```

- [ ] **Step 2: Run to verify failure** — `TEST_DATABASE_URL=… pnpm --filter @nusantara/db exec vitest run test/storeFunctions.test.ts` → FAIL (type errors on `store`).

- [ ] **Step 3: Implement**; update every caller inside `packages/db` (callers in apps come in Tasks 6 and 10 — until then pass `MAIN_STORE` at those call sites so the repo compiles; each such interim line carries `// store: Task 6` or `// store: Task 10` and those tasks remove every one: `grep -rn "store: Task" apps packages` must be empty at the end of Task 10).

- [ ] **Step 4: Run** the whole db suite → PASS; `pnpm -r typecheck` clean.

- [ ] **Step 5: Commit** — `git commit -m "feat(db): holds, intake, transfers, invoices and change requests per store, numbered with the store's mark"`

### Task 6: The API on one client — sessions with a role per store, superadmin checks, every route scoped

**Files:**
- Modify: `apps/api/src/app.ts` (one router set: no `storeRouters`, no `stores` dep, no per-store dispatcher; chatbot routers answer 404 when `req.store !== CHATBOT_STORE`), `apps/api/src/index.ts` (one client), `apps/api/src/config.ts` (drop `stores`), `apps/api/src/auth/middleware.ts`, `apps/api/src/routes/auth.ts`, `routes/store.ts`, `routes/katalog.ts` (raw SQL filters `u."storeId"`), `routes/inbound.ts`, `routes/reservations.ts`, `routes/changeRequests.ts`, `routes/kontrol.ts`, `middleware/idempotency.ts`, every `requireOwner` caller (`app.ts`, `routes/chat.ts`, `chatV2.ts`, `inbox.ts`, `kontrol.ts`, `whatsapp.ts`, `instagram.ts`, `staff.ts`); every `auditLog.create` in `apps/api/src` sets `storeId: req.store`
- Create: `apps/api/src/auth/masterScope.ts`, `apps/api/test/access.ts` (test helper)
- Test: `apps/api/test/stores.test.ts` (rewritten for one database), and every API test fixture that signs in

**Interfaces:**
- Consumes: `accessOf`, `homeStoreOf`, `StoreRole` (Task 2); `ProjectContext.store`, `COLLECTION_SCOPE`, `SETTING_FIELD_SCOPE` (Task 3); the Task 5 functions.
- Produces:
  - `AuthenticatedStaff { id; username; name; role: StoreRole; canApprove: boolean; canViewFinance: boolean; canViewAudit: boolean; mustChangePassword: boolean; stores: readonly StoreKey[] }` — role and both switches are the `StaffStore` row of `req.store`; `req.store: StoreKey` is always set after `requireAuth`.
  - `requireAuth`: a session whose store the account no longer has → session moved to `homeStoreOf(access)` and 409 `TOKO_BERUBAH`; no store at all → session revoked, 401.
  - `requireSuperadmin(logger: Logger): RequestHandler` — 403 `AKSES_DITOLAK` + `authz.denied` log unless `role === "SUPERADMIN"`. `requireOwner` is deleted.
  - Login lands on `homeStoreOf(access)`; none → 403 `TOKO_TIDAK_ADA` ("Akun ini belum punya toko."), no session. `POST /api/auth/store {store}` → 403 `TOKO_DITOLAK` unless the account has a row for `store`.
  - `staffAnswer(staff: AuthenticatedStaff, store: StoreKey)` (replaces `storeAnswer`) → `{ id, username, name, role, canApprove, canViewFinance, canViewAudit, mustChangePassword, store: { key, name }, stores: { key, name }[], chatbot: boolean }` for login, `/me`, `/password`, `/store`.
  - `MASTER_GUARDED: ReadonlySet<CollectionName>` = `categories, gradingCriteria, gradingRules, reasons, reservationSources, referralSources, paymentMethods, qcDescriptions`; `assertMasterWritable(viewer: AuthenticatedStaff, changes: unknown): void` — 403 `AKSES_DITOLAK` for a non-superadmin whose changeset has a row with a base in a guarded collection, or a `settings` change to a field whose `SETTING_FIELD_SCOPE` is `master`. Called in `POST /api/store/commit` before `assertApprovalNotNeeded`.
  - `GET /api/kontrol/audit` — any signed-in account, `storeId = req.store` only; `DELETE /api/kontrol/audit` — `requireSuperadmin`, `audit_log_clear(req.store)`.
  - Idempotency: rows stamped `storeId: req.store`; a stored key whose store differs is refused like a different body (422).
  - `apps/api/test/access.ts`: `backfillAccess(db: PrismaClient): Promise<void>` (`SELECT staff_store_backfill()`) and `grantAccess(db, staffId, store, role, flags?)`.

- [ ] **Step 1: Write the failing tests** (`apps/api/test/stores.test.ts`, one `TEST_DATABASE_URL`; accounts: ersen & widatech superadmin, dina GS admin + finance, hardi GS admin, yopi PGD admin):
```ts
it("lands Yopi in Pagedangan as an admin, without the chatbot") // login → store.key "store2", role "ADMIN", chatbot false, stores [{key:"store2"}]
it("lands Ersen in Gading Serpong with both stores") // role "SUPERADMIN", stores.length 2
it("refuses Hardi a switch to Pagedangan") // 403 TOKO_DITOLAK; session still main
it("refuses an account with no store a session") // 403 TOKO_TIDAK_ADA; no StaffSession row
it("moves a session whose store was taken away, and serves nothing from it") // delete hardi's main row, give him store2 → GET /api/store 409 TOKO_BERUBAH, session.store "store2"; remove all → 401   (Review Focus)
it("does not show Yopi a Gading Serpong unit") // GET /api/katalog/unit/<gs serial> as yopi → 404
it("has no chatbot routes in Pagedangan") // /api/chat/…, /api/inbox, /api/whatsapp/…, /api/instagram/…, /api/reservations/requests, /api/audit/… as a store2 session → 404
it("refuses a tab loaded for the other store, and writes nothing") // X-Store: main on a store2 session → 409 TOKO_BERUBAH
it("lets an admin edit its store's warehouses but not the master lists") // yopi commit editing a store2 warehouse → 200; editing a reason (base present) → 403 AKSES_DITOLAK; inserting a new reason → 200; changing batteryGoodMin → 403
it("gives Pagedangan's finance and approvals to superadmins only") // yopi GET /api/store → expenses []; ersen in store2 → expenses present
it("shows Activity per store, and lets only a superadmin clear it") // dina GET /api/kontrol/audit → only main rows; dina DELETE → 403; ersen DELETE in store2 → only store2 rows gone
it("keeps chatbot, WhatsApp and Instagram settings to superadmins") // dina PUT /api/chat/model → 403; ersen → 200
```

- [ ] **Step 2: Run to verify failure** — `TEST_DATABASE_URL=… pnpm --filter @nusantara/api exec vitest run test/stores.test.ts` → FAIL.

- [ ] **Step 3: Implement** per Produces; remove every `// store: Task 6` placeholder.

- [ ] **Step 4: Run the whole API suite** — `TEST_DATABASE_URL=… pnpm --filter @nusantara/api test`. Fix every fixture that signs in: add `await backfillAccess(db)` after its staff rows are created, and `canManageStores: true` on the fixture account a test uses for a superadmin-only route. Expected: PASS, all files.

- [ ] **Step 5: Commit** — `git commit -m "feat(api): one database — the session's store picks the rows, a role per store, superadmin checks, master lists guarded"`

### Task 7: Accounts per store — the API and the CLIs; the mirror goes

**Files:**
- Modify: `apps/api/src/routes/staff.ts`, `apps/api/src/cli/upsert-staff.ts`, `apps/api/src/cli/seed-accounts.ts`, `deploy/macmini/ops/run` (usage text)
- Delete: `apps/api/src/auth/mirror.ts`, `apps/api/src/cli/storeAccess.ts`
- Test: `apps/api/test/accounts.test.ts`

**Interfaces:**
- Consumes: `accessOf`, `setStoreAccess`, `removeStoreAccess`, `StoreAccessError` (Task 2); `requireSuperadmin`, `req.store` (Task 6); `APPROVAL_ADMIN_USERNAME`.
- Produces (all on `req.store`; every write audited as `entity: "StaffStore"`, `entityId: "<staffId>:<store>"`):
  - `GET /api/staff` (any signed-in account) → `{ accounts: StoreAccount[] }`, `StoreAccount = { id, username, name, active, hasPassword, role: StoreRole, canApprove, canViewFinance, stores: StoreKey[] }` — the people with a row for `req.store`, service accounts excluded.
  - `POST /api/staff` (superadmin) `{ username, name, role, canApprove?, canViewFinance? }` → 201 as today's create answer; ADMIN of `req.store`, or SUPERADMIN everywhere.
  - `PATCH /api/staff/:id` (superadmin) `{ name?, active? }`.
  - `PUT /api/staff/:id/access` (superadmin) `{ role, canApprove, canViewFinance }` — adds an existing account to `req.store` or changes its row; a change of `canApprove` still needs `me.username === APPROVAL_ADMIN_USERNAME` (403 `AKSES_DITOLAK`).
  - `DELETE /api/staff/:id/access` (superadmin) — 400 `VALIDASI` for a superadmin, the account's last store, or oneself.
  - `POST /api/staff/:id/reset-password` (superadmin) — unchanged.
  - CLI `staff --username <u> --name '<n>' --role SUPERADMIN|ADMIN [--store main|store2] [--finance on|off] [--approve on|off] (--initial | password on stdin)`; `--role ADMIN` requires `--store`; `staff --list` prints `username store role finance approve` per row. `--stores/--home/--manage-stores` are gone. `accounts --owner ersen` makes salespeople GS admins and the owner a superadmin.

- [ ] **Step 1: Write the failing tests** (`apps/api/test/accounts.test.ts`, replacing the store-access cases):
```ts
it("shows an admin its store's people, read-only") // hardi GET /api/staff → usernames [dina, ersen, hardi, ririn, widatech]; POST/PATCH/PUT/DELETE → 403
it("shows Pagedangan's people in Pagedangan") // ersen in store2 → [alex, ersen, widatech, yopi]
it("lets a superadmin add a Pagedangan admin on the initial password") // POST {username:"yopi", role:"ADMIN"} in store2 → one StaffStore row (store2, ADMIN, false, false); mustChangePassword true
it("makes a superadmin a superadmin in every store") // PUT /api/staff/<dina>/access {role:"SUPERADMIN"} → rows main & store2
it("lets only widatech change who may approve") // ersen PUT canApprove → 403; widatech → 200
it("refuses to remove a superadmin, an account's last store, or oneself") // three 400s
it("never gives Hardi finance or approvals by any route but a superadmin's switch") // after every other test step, hardi's rows are false/false
it("lists and sets access from the staff command") // staff --list output contains "yopi  store2  ADMIN  off  off"
```

- [ ] **Step 2: Run to verify failure** → FAIL.

- [ ] **Step 3: Implement**; delete `mirror.ts` and `storeAccess.ts` and their imports.

- [ ] **Step 4: Run** `pnpm --filter @nusantara/api test` → PASS; `grep -rn "mirrorStaff\|storeAccess\|canManageStores" apps/api/src` → only the legacy-column write inside `syncLegacyColumns` callers, none in api.

- [ ] **Step 5: Commit** — `git commit -m "feat(accounts): a role per store — people per store, superadmins manage them, the copy into Pagedangan's database is gone"`

### Task 8: Salespeople become accounts

**Files:**
- Create: `packages/db/prisma/migrations/20261204180200_sales_accounts/migration.sql` (`ALTER TABLE "Order" ADD COLUMN "salesStaffId" TEXT REFERENCES "Staff"(id) ON DELETE RESTRICT`; `UPDATE "Salesperson" SET active = false`)
- Modify: `packages/db/prisma/schema.prisma` (`Order.salesStaffId String?`, relation `"OrderSalesStaff"`), `packages/store/src/collections.ts` (`salesmen: spec("id", true, false)`), `packages/db/src/store/adapters/reference.ts` (`salesmen`), `packages/db/src/store/adapters/documents.ts` (orders), `packages/db/src/store/scope.ts`
- Test: `packages/db/test/salesAccounts.test.ts`

**Interfaces:**
- Consumes: `StaffStore` (Task 2), `scopeWhere` (Task 3).
- Produces: the `salesmen` projection = the active, non-service accounts with a `StaffStore` row for `ctx.store` as `{ id: staff.id, name, active: true }` (by name), followed by the store's `Salesperson` rows as `{ id, name, active: false }`; read-only on the wire. Orders: a `salesmanId` that is such an account's id writes `salesStaffId`; a `Salesperson` id of the store keeps `salespersonId` (an old sale edited); anything else → `StoreValidationError("Penjual … tidak ditemukan.")`. Projection: `salesmanId: o.salesStaffId ?? o.salespersonId ?? undefined`.

- [ ] **Step 1: Write the failing tests:**
```ts
it("lists the store's accounts, then its old salespeople as inactive") // main: [dina, ersen, hardi, ririn, widatech] active, then old Salesperson rows active=false; store2: [alex, ersen, widatech, yopi]
it("records a new sale's salesperson as an account") // commit an order with salesmanId = hardi's staff id → Order.salesStaffId = hardi, salespersonId null
it("keeps a historic sale's old salesperson") // an order with salespersonId projects that id; editing its note keeps salespersonId
it("refuses a salesperson of the other store") // store2 order with salesmanId = hardi (no store2 row) → /tidak ditemukan/
it("refuses a salespeople edit through the store") // commit to salesmen → /tidak bisa diubah/
```

- [ ] **Step 2: Run to verify failure** → FAIL.
- [ ] **Step 3: Implement**, migrate the test database, `generate`.
- [ ] **Step 4: Run** `salesAccounts.test.ts`, `store.test.ts`, `storeIsolation.test.ts` → PASS. The demo shop's salesmen are committed as Salesperson rows in import mode, which stays allowed (`mode: "import"` may insert `salesmen`); in the isolation matrix `salesmen` now expects `/tidak bisa diubah/` for its write attempts (the collection is read-only from any store) while its "not returned" half is unchanged.
- [ ] **Step 5: Commit** — `git commit -m "feat(sales): the salesperson picker is the store's accounts; old salespeople stay, inactive, on their sales"`

### Task 9: Web — roles, Settings split into Master and Store, the Account tab

**Files:**
- Create: `apps/web/src/routes/settings/AccountSettings.tsx`
- Delete: `apps/web/src/routes/settings/StaffAccountsSettings.tsx`
- Modify: `apps/web/src/lib/session.ts`, `apps/web/src/lib/staffApi.ts`, `apps/web/src/routes/settings/SettingsPage.tsx` (drop the `sup`, `sm`, `staff` tabs and the old `acc` body), `apps/web/src/routes/MorePage.tsx`, `routes/chatbot/BotSettings.tsx`, `ChatbotPage.tsx`, `BotSwitches.tsx`, `apps/web/src/i18n/locales/id.ts`
- Test: `apps/web/test/settingsGroups.test.tsx`, `apps/web/test/accountSettings.test.tsx` (new); `settingsPared.test.tsx` (its first case adds the supplier on the Suppliers page only), `storeSwitcher.test.tsx` (Staff fixtures `role: "SUPERADMIN"`, the "Staff accounts, per store" cases removed)

**Interfaces:**
- Consumes: the staff answer and `/api/staff` endpoints (Tasks 6–7).
- Produces:
  - `Staff.role: "SUPERADMIN" | "ADMIN"` (no `canManageStores`); `export function isSuperadmin(staff: Pick<Staff, "role"> | null | undefined): boolean`.
  - `StoreAccount` type; hooks `useStoreAccounts()`, `useCreateAccount()`, `useUpdateAccount()` (name/active), `useSetAccess()`, `useRemoveAccess()`, `useResetPassword()`.
  - `AccountSettings({ me }: { me: Staff })` — card "My account" (change password, default warehouse = `myWarehouseId`) and table "People in {{store}}": name, username, role, Sign-in, Finance, Approve, Sales, Units sold, Upsell (the Salespeople tab's columns: sales whose `salesmanId` is the account, plus those of the inactive old salesperson with the same name, case-insensitive, so history carries over); add / edit / remove-from-this-store controls only when `isSuperadmin(me)`, otherwise the note "Only a superadmin can change accounts."
  - `SettingsPage` (owner, 2026-12-04: *"separate first with a 2 layer vertical list"*): a **vertical list on the left with two layers** — group headings, the items under each — and the chosen item's content on the right (on a phone: the list first, the item's content on its own screen with a back arrow). Group 1, only for a superadmin: heading "Master — both stores", items `bat` Battery bands, `mkt` Marketplace, `dp` DP, `cat` Product categories, `rsn` Reasons, `src` Channels. Group 2: heading "Store — {{store}}", items `wh` Warehouses & locations, `shop` Shop identity, `acc` Account, `activity` Activity (its Clear button only for a superadmin), `scan` Scanner. An admin sees the Store group only. The selected item is in the URL (`?item=wh`), as the tab key was.
  - New i18n keys (English / Indonesian): `settings.groupStore` "Store — {{store}}" / "Toko — {{store}}"; `settings.groupMaster` "Master — both stores" / "Master — semua toko"; `settings.roleSuperadmin` "Superadmin" / "Superadmin"; `settings.roleAdmin` "Admin" / "Admin"; `settings.peopleIn` "People in {{store}}" / "Orang di {{store}}"; `settings.accountsReadOnly` "Only a superadmin can change accounts." / "Hanya superadmin yang bisa mengubah akun."; `settings.addPerson` "Add person" / "Tambah orang"; `settings.removeFromStore` "Remove from this store" / "Keluarkan dari toko ini"; `settings.signIn` "Sign-in" / "Bisa masuk".

- [ ] **Step 1: Write the failing tests:**
```ts
// settingsGroups.test.tsx
it("shows an admin the Store group only") // list items: "Warehouses & locations","Shop identity","Account","Activity","Scanner"; no "Master — both stores", "Battery bands", "Suppliers", "Salespeople", "Staff accounts"
it("shows a superadmin both groups") // a vertical list: the "Master — both stores" heading with items "Battery bands","Marketplace","DP","Product categories","Reasons","Channels"
it("names the store in the Store group") // "Store — Pagedangan" for staff.store.key "store2"
// accountSettings.test.tsx (fetch mocked)
it("shows an admin the store's people without controls") // rows for each account; no "Add person"; switches disabled; the read-only note shown
it("lets a superadmin add a person to this store") // "Add person" → POST /api/staff {role:"ADMIN"}
it("removes a person from this store but not a superadmin") // the remove action is absent on superadmin rows
it("keeps the salespeople's sales figures on the Account tab") // account "Dina" shows the units of the old salesperson row "DINA" plus her own new sales
```

- [ ] **Step 2: Run to verify failure** — `pnpm --filter @nusantara/web exec vitest run test/settingsGroups.test.tsx test/accountSettings.test.tsx` → FAIL.
- [ ] **Step 3: Implement**; replace every `role === "OWNER"` check listed in Files with `isSuperadmin`.
- [ ] **Step 4: Run** `pnpm --filter @nusantara/web test` (includes `i18n.test.ts`) and `pnpm --filter @nusantara/web typecheck` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(web): Settings in two groups — Master for superadmins, the store's own for its admins — and one Account tab for the store's people"`

### Task 10: The chatbot and the worker see Gading Serpong only, from one database

**Files:**
- Modify: `packages/agent/src/tools.ts`, `packages/agent/src/systemFacts.ts`; `apps/worker/src/main.ts`, `loop.ts` (drop `otherStores` and the `expire-other-store` pass), `expire.ts` (drop `expireDpHoldsIn`; `expireDpHolds` runs over both stores' holds), `followUp.ts`, `watchPass.ts`, `actions.ts`, `reviewPass.ts`, `draft.ts`; `apps/api/src/routes/inbox.ts`, `inboxV2.ts`, `chatV2.ts` (raw SQL), `reservationRequests.ts`
- Test: `packages/agent/test/stock.test.ts`, `packages/agent/test/crm.test.ts`, `apps/worker/test/expire.test.ts`, `apps/worker/test/agentRole.test.ts` (the "another store's database" case rewritten)

**Interfaces:**
- Consumes: `CHATBOT_STORE`, `releaseHold({ store, … })`, `recordStoreChanges(tx, store, …)`.
- Produces: every chatbot read of Unit, Sku, CatalogModel, Customer, Order, Reservation, Location, UnitNote (through its unit) and StockMove carries `storeId: CHATBOT_STORE` (one constant `const GS = { storeId: CHATBOT_STORE } as const` per file); the bot's creates (customer, visit, stock watch) pass `store: CHATBOT_STORE` explicitly. `expireDpHolds` releases each run-out hold with its own `reservation.storeId`; a DP-decision chat task is raised only for a `main` hold.

- [ ] **Step 1: Write the failing tests:**
```ts
it("never offers a Pagedangan unit") // stock.test: a store2 unit of the same model in stock, none in main → searchStock answers out of stock; checkSerial(pgdSerial) → not found
it("never finds a Pagedangan customer by phone") // crm.test: lookupCustomer with a phone only store2 has → no customer
it("releases run-out DP holds of both stores from one database, each in its own store's change feed") // expire.test: one main + one store2 hold past heldUntil → both BATAL; StoreChange rows: reservations key with storeId main and store2 respectively; a dpDecision task only for main
it("leaves Pagedangan out of the shop facts") // systemFacts' locations list has no store2 location
```
- [ ] **Step 2: Run to verify failure** — `TEST_DATABASE_URL=… pnpm --filter @nusantara/agent exec vitest run test/stock.test.ts test/crm.test.ts` and `… --filter @nusantara/worker exec vitest run test/expire.test.ts` → FAIL.
- [ ] **Step 3: Implement**; remove every `// store: Task 10` placeholder.
- [ ] **Step 4: Run** `pnpm --filter @nusantara/agent test`, `pnpm --filter @nusantara/worker test`, `pnpm --filter @nusantara/api test` → PASS; `grep -rn "store: Task" apps packages` → empty; `grep -rn "STORE2_DATABASE_URL\|resolveStoreDatabaseUrl\|configuredStores" apps` → empty.
- [ ] **Step 5: Commit** — `git commit -m "feat(chatbot): the bot and the worker read Gading Serpong only, from the one database; DP holds of both stores run out by one rule"`

### Task 11: Uniqueness per store

**Files:**
- Create: `packages/db/prisma/migrations/20261204180300_per_store_uniques/migration.sql`
- Modify: `packages/db/prisma/schema.prisma` (the "Per-store unique" column of the model table; the plain `@@index([storeId])` is dropped where a new compound unique now leads with `storeId`); every call site the compiler then flags (`findUnique`/`upsert` by `serial`, `code`, `phone`, `identifier`; e.g. `reservations.ts` customer upsert becomes `where: { storeId_phone: { storeId: store, phone } }`, `catalogue.ts` `sku.findUnique({ where: { code } })` and `modelIdentifier.findUnique({ where: { identifier } })`); every raw `ON CONFLICT` naming a changed key (`grep -rn "ON CONFLICT" packages apps deploy`)
- Test: `packages/db/test/oneDatabase.test.ts`, `apps/api/test/inbound.test.ts`, `packages/db/test/storeFunctions.test.ts`

**Interfaces:**
- Consumes: Tasks 1–10.
- Produces: Prisma compound unique inputs `storeId_serial`, `storeId_code` (Location, Sku, Discount, and the nine coded tables), `storeId_phone`, `storeId_identifier`, `storeId_categoryId_name_year`, `storeId_kind_pot_periodStart`; partial index `"CatalogModel_productKey_live"` on `("storeId", "productKey")`.

- [ ] **Step 1: Write the failing tests:**
```ts
it.each([["Unit","serial"],["Sku","code"],["Location","code"],["Customer","phone"],["Discount","code"],["ModelIdentifier","identifier"]])(
  "lets %s.%s repeat across stores but not within one") // insert the same value in main and store2 → ok; again in store2 → rejects unique violation
it("refuses a document code twice in one store") // two store2 Orders with "SI-PGD-2026/12-000007" → unique violation (across stores a code cannot repeat: the mark CHECK)
it("keeps a product's live key per store") // same productKey live in both stores ok; twice live in one rejects
it("books a hold for the same phone in each store as two customers") // storeFunctions: createHold main & store2 with phone 0812… → two Customer rows
it("lets Pagedangan receive a serial Gading Serpong holds live, as its own unit") // inbound.test: POST /api/inbound receive as yopi with a GS in-stock serial → 201; two Unit rows; GS unit's events unchanged; GET /api/katalog/unit/<serial> as dina shows GS's sku, as yopi PGD's   (Review Focus)
```
- [ ] **Step 2: Run to verify failure** → FAIL (`Unique constraint failed on the fields: (serial)`).
- [ ] **Step 3: Migration + schema**, `generate`, then `pnpm -r typecheck` and fix every flagged call site (each becomes the compound key with the caller's `store`).
- [ ] **Step 4: Run** `pnpm test` (whole repo, `--concurrency=1`) → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(db): serials, codes, phones and product keys unique per store — the same serial is a record in each store"`

### Task 12: Moving Pagedangan in

**Files:**
- Create: `packages/db/src/movePagedangan.ts`, `apps/api/src/cli/move-pagedangan.ts`
- Modify: `packages/db/src/index.ts`, `deploy/macmini/build-release.mjs` and `deploy/macmini/ops/run` (subcommand `move-pagedangan`), `turbo.json` (`TEST_MOVE_SOURCE_DATABASE_URL` in `passThroughEnv`)
- Test: `packages/db/test/movePagedangan.test.ts`

**Interfaces:**
- Consumes: `countRowsInStore`, `OWNERSHIP` (Task 1); `doc_code_advance` (Task 1); `takeStoreLock`; the per-store uniques (Task 11).
- Produces:
```ts
export const MOVED_ID_PREFIX = "pgd_";
export interface MoveInput {
  readonly source: PrismaClient;   // nusantara_pos_store2; raw queries only (it stays at migration 20261204120000_stores)
  readonly target: PrismaClient;   // nusantara_pos_prod, or a rehearsal copy
  readonly staffId: string;        // who ran it — the one AuditLog line
  readonly commit: boolean;        // false: the very same transaction, rolled back after the checks
  readonly now?: Date;
  readonly onBeforeCommit?: () => Promise<void>; // tests only
}
export interface MoveReport {
  readonly moved: Readonly<Record<string, { source: number; moved: number }>>; // per model
  readonly addedCategories: readonly string[];
  readonly addedSuppliers: readonly string[];
  readonly notMoved: Readonly<Record<string, number>>;
  readonly committed: boolean;
}
export class MoveRefusedError extends Error {}
export async function movePagedangan(input: MoveInput): Promise<MoveReport>;
```
  CLI: `ops/run move-pagedangan [--from-database nusantara_pos_store2] [--to-database nusantara_pos_prod|nusantara_pos_rehearsal] [--by ersen] [--commit]` — URLs are `DATABASE_URL` with the database renamed; any other `--to-database` is refused; without `--commit` it prints the report and "dry run — rolled back".
- The move, in order (one target transaction, timeout 600 s, the store commit lock held):
  1. **Refuse** (`MoveRefusedError`, naming the table and count) when the source has any row in Order, Customer, Reservation, OpnameSession, ServiceVisit, Expense, ManualIncome, Settlement, SupplierDeposit, CustomerPurchase, UnitReturn, SupplierReturn, Reconciliation, ChangeRequest, WarrantyClaim, or a Payment without `poId`; and when `countRowsInStore(target, "store2")` is not all zero ("already moved").
  2. **Select** from the source (REPEATABLE READ, `SELECT to_jsonb(t) FROM "<T>" t …`, remembering `max(StoreChange.id)`): every Unit and its UnitEvent, UnitAttribute, UnitNote, UnitNotePhoto, UnitWriteDown, StockIn, StockAdjustment; every PurchaseOrder and its items, item serials, fees, packages, arrival photos, and Payments with `poId`; every StockMove; the Skus those name (+ SkuAxisValue) and their CatalogModels (+ ModelIdentifier, ModelAxis, ModelAxisValue, ModelPhoto); the Locations those name (+ Racks); AppSetting `shop.*` and `story.*`.
  3. **Master by natural key**: Category by `name` (missing → inserted with its attributes and options, variant axes, grading criteria/options/rules), Supplier by `name` (missing → inserted), CategoryAttribute by `(categoryId, key)`, PaymentMethod by `code` and Reason by `(activity, label)` (missing → refuse), Staff by `id` (missing → refuse).
  4. **Ids**: every moved store-owned or child row is inserted with id `pgd_<source id>`, every FK rewritten through the map; `storeId = 'store2'`; settings as `store2:<key>`.
  5. **Codes**: a code already marked (`PI-PGD-2026/12-000001`) is kept; an unmarked one gains the mark (`X-YYYY/MM-N` → `X-PGD-YYYY/MM-N`); each is passed to `doc_code_advance`.
  6. **Verify** before commit: `countRowsInStore(tx, "store2")` equals the selected count for every model; every moved unit's `status` and `locationId` equal its last event's; GS's counts (`countRowsInStore(tx, "main")`) equal what they were before; the source's `max(StoreChange.id)` is unchanged (else refuse: "Pagedangan changed during the move"). One AuditLog row (`storeId 'store2'`, entity `Store`, entityId `store2`, action `CREATE`, `after` = "moved: <n> units, <n> variants, <n> invoices").

- [ ] **Step 1: Write the failing tests** (`movePagedangan.test.ts`; target = `TEST_DATABASE_URL` with GS data from `seed`; source = `TEST_MOVE_SOURCE_DATABASE_URL`, migrated, holding a copy of GS's catalogue and a GS location WITH THE SAME IDS as the target's, categories Monitor/PC/Desk Phone/Other, supplier MIX ITEM LOT, invoice `PI-PGD-2026/12-000001` with 6 units and their intake events, one counted StockMove, `shop.name` "Macbook Nusantara Pagedangan", and a `finance.openingCash`):
```ts
it("moves the opening stock in as Pagedangan's, with new ids where ids collide") // report.moved.Unit = {source:6,moved:6}; every store2 Unit.id starts "pgd_"; the GS location/sku with the shared id still main and unchanged
it("adds the master additions once") // Category names Monitor/PC/Desk Phone/Other each exactly once; Supplier "MIX ITEM LOT" once; report.addedCategories has the 4
it("keeps the invoice number and continues it") // PurchaseOrder code "PI-PGD-2026/12-000001" storeId store2; last_value of doccode_pgd_pi_2026_12 = 1
it("copies shop identity but never Gading Serpong's opening balances") // AppSetting "store2:shop.name" = "Macbook Nusantara Pagedangan"; no "store2:finance.%" key
it("leaves every moved unit's projection equal to its ledger")
it("writes nothing on a dry run, and reports the same counts") // commit:false → countRowsInStore(target,"store2") all 0; report equal to a committed run's
it("refuses to move twice") // second committed run rejects MoveRefusedError /already/
it("refuses a source that recorded a sale") // an Order in the source → MoveRefusedError /Order/; nothing written
it("refuses when Pagedangan changed during the move") // onBeforeCommit inserts a StoreChange in the source → rejects; nothing written
it("leaves Gading Serpong's data exactly as it was") // snapshotStore(target,{store:"main"}) before == after (comparable)
```
- [ ] **Step 2: Run to verify failure** — `TEST_DATABASE_URL=… TEST_MOVE_SOURCE_DATABASE_URL=… pnpm --filter @nusantara/db exec vitest run test/movePagedangan.test.ts` → FAIL (module not found).
- [ ] **Step 3: Implement** `movePagedangan.ts` and the CLI.
- [ ] **Step 4: Run** → PASS (10).
- [ ] **Step 5: Commit** — `git commit -m "feat(ops): move Pagedangan in — one transaction, new ids where they collide, counted before it commits, rehearsable as a dry run"`

### Task 13: One database in ops, the pipeline and the docs

**Files:**
- Modify: `packages/db/src/stores.ts` (delete `urlEnv`, `configuredStores`, `resolveStoreDatabaseUrl`), `packages/db/src/environment.ts` (`STORE2_DATABASE` → `RETIRED_STORE_DATABASES = ["nusantara_pos_store2", "nusantara_pos_store2_retired", "nusantara_pos_rebuild_store2"]`, refused as `DATABASE_URL`), `packages/db/test/stores.test.ts`, `packages/db/test/environment.test.ts`; `deploy/macmini/ops/nusantara-deploy` (installer 6), `deploy/macmini/build-release.mjs` (RELEASE line `one-database=1`), `deploy/macmini/ops/backup` (one database), `deploy/macmini/ops/purge-unit`, `release-unit`, `void-sale`, `fix-skus` (a `store` variable, default `main`, in every serial/code lookup), `deploy/macmini/ops/reset-transactions` (refuses while any `storeId <> 'main'` row exists); `.github/workflows/ci.yml` (test job: `nusantara_pos_test_move_source` + `TEST_MOVE_SOURCE_DATABASE_URL` instead of `…_store2`; deploy job: the store2 migrate and verify steps removed); `turbo.json` (drop `TEST_STORE2_DATABASE_URL`); `docs/stores.md` (rewritten: one database, roles, the cutover runbook of Task 14), `docs/environments.md`, `docs/deploy-pipeline.md`, `CLAUDE.md` (the stores lines)
- Create: `deploy/macmini/ops/retire-store2` (one-time, `sudo`): refuses unless `nusantara_pos_prod` has a `store2` Location; removes `STORE2_DATABASE_URL` from `common.env` and its pgpass line; `ALTER DATABASE nusantara_pos_store2 RENAME TO nusantara_pos_store2_retired`; installs installer 6; restarts the services
- Delete: `deploy/macmini/ops/setup-stores`, `deploy/macmini/ops/store2-clear-copied.sql`
- Test: `packages/db/test/rollbackGuard.test.ts`

**Interfaces:**
- Consumes: the schema of Tasks 1–2.
- Produces: installer 6 — `INSTALLER_VERSION=6`; `knows_one_database() { grep -q '^one-database=' $1/RELEASE }`; a single line `ONE_DATABASE_IN_USE_SQL=…` whose query returns `1` when `exists(select 1 from "Location" where "storeId" <> 'main') or exists(select 1 from "Unit" where "storeId" <> 'main') or exists(select 1 from "StaffStore" where store <> 'main' and role = 'ADMIN')`, else `0`; `refuse_pre_one_database <next> <now>` called from `cmd_install` and `cmd_rollback` beside `refuse_pre_stores`: refuses ("<next> predates one database and Pagedangan lives in it — it would show Pagedangan's stock in Gading Serpong and ignore roles") when `now` knows one-database, `next` does not, and the query answers anything but `0`.

- [ ] **Step 1: Write the failing tests:**
```ts
// rollbackGuard.test.ts — reads the ONE_DATABASE_IN_USE_SQL line out of deploy/macmini/ops/nusantara-deploy and runs it
it("lets a rollback through while everything is Gading Serpong's") // fresh migrated DB → "0"
it("refuses once Pagedangan has a warehouse") // + Location storeId store2 → "1"
it("refuses once Pagedangan has an admin") // + StaffStore (yopi, store2, ADMIN) → "1"
// environment.test.ts
it("refuses Pagedangan's old database, renamed or not, as DATABASE_URL") // nusantara_pos_store2 and nusantara_pos_store2_retired → DatabaseEnvironmentError
```
- [ ] **Step 2: Run to verify failure** → FAIL.
- [ ] **Step 3: Implement**; `zsh -n deploy/macmini/ops/nusantara-deploy deploy/macmini/ops/retire-store2 deploy/macmini/ops/backup` → no output.
- [ ] **Step 4: Run** `pnpm test`, `pnpm typecheck`, `pnpm lint` → PASS; `grep -rn "STORE2_DATABASE_URL\|STORE2_URL\|nusantara_pos_test_store2" apps packages deploy .github turbo.json` → only `retire-store2` and the environment refusal list.
- [ ] **Step 5: Commit** — `git commit -m "chore(deploy): one database — Pagedangan's database leaves the deploy, the backup and the code; installer 6 refuses a rollback past one database"`

### Task 14: Release and cut over (with the owner's go-ahead)

**Files:** none (runbook; it lives in `docs/stores.md` from Task 13).

**Interfaces:**
- Consumes: the release with Tasks 1–13; `ops/run move-pagedangan`, `ops/run staff`, `ops/retire-store2`.
- Produces: production on one database; `nusantara_pos_store2_retired` kept.

- [ ] **Step 1: Green branch** — `pnpm test && pnpm typecheck && pnpm lint` → all pass; CI green on the PR.
- [ ] **Step 2: Tag** (owner's go-ahead; Ersen and Widatech asked not to open Pagedangan until Step 5) — the deploy backs up and migrates `nusantara_pos_prod` only: every row `main`, accounts backfilled. Expected in the job log: four new migrations applied, grants `t|f|t|f|t`. Pagedangan is empty in the app until the move; GS behaves as before.
- [ ] **Step 3: Check the accounts** — `ssh mac@nusantara-mini 'sudo -u _nusantara /opt/nusantara/current/ops/run staff --list'` → exactly: ersen main/store2 SUPERADMIN on/on; widatech the same; dina main ADMIN finance on, approve as today; hardi and ririn main ADMIN off/off. Anything else is fixed with `ops/run staff` before going on.
- [ ] **Step 4: Rehearse** — dry run against production (the full transaction, rolled back; it holds the store commit lock for its few seconds, so a GS save waits rather than interleaves): `… ops/run move-pagedangan` → report shows Unit 417/417, Sku 19/19, PurchaseOrder 1/1 (`PI-PGD-2026/12-000001`), added categories Monitor, PC, Desk Phone, Other, added supplier MIX ITEM LOT, "dry run — rolled back". Optionally on a copy: `ops/backup pre-move`, restore that dump into `nusantara_pos_rehearsal` (`createdb` + `pg_restore` as the Postgres owner), `… ops/run move-pagedangan --to-database nusantara_pos_rehearsal --commit`, check, `dropdb nusantara_pos_rehearsal`.
- [ ] **Step 5: Move** — `… ops/run move-pagedangan --by ersen --commit` → the same counts and "committed".
- [ ] **Step 6: Pagedangan's admins** — `… ops/run staff --username yopi --name 'Yopi' --role ADMIN --store store2 --initial` and the same for `alex` / `Alex`; `staff --list` shows both store2 ADMIN off/off.
- [ ] **Step 7: Switch the configuration** — `scp deploy/macmini/ops/{retire-store2,nusantara-deploy} mac@nusantara-mini:/tmp/ && ssh -t mac@nusantara-mini "sudo zsh /tmp/retire-store2"` → `STORE2_DATABASE_URL` gone from `common.env`, database renamed `nusantara_pos_store2_retired`, installer 6, services healthy.
- [ ] **Step 8: Smoke test** — Ersen: GS stock unchanged; switch to Pagedangan: 417 units across its 19 variants, invoice `PI-PGD-2026/12-000001`, Master group visible. Yopi: lands in Pagedangan, Store group only, no Financial & Report, no chatbot. Dina: GS, finance visible, no Master group. Next nightly backup dumps one database.
