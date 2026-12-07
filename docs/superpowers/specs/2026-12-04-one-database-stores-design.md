# One database, two stores (business units) — design

2026-12-04 · status: **draft, awaiting owner approval** (builder-checked) · supersedes
`2026-12-04-store-switcher-design.md` (two databases, live as v2026.12.04.2)

## Intent

Owner, 2026-12-04, the same evening the two-database version went live: *"Make
it just use 1 database but different business unit"*, with Settings split into
**Master** (both stores) and **Store** (that store only), salespeople and staff
accounts merged into **Account**, and roles per store. The driver is shared
master data: with two databases every master setting would have to be copied
between them.

Everything the switcher delivered stays as the user sees it: one address
(`pos.macbooknusantara.com`), "Macbook Nusantara" with the location under it,
the store dropdown for superadmins, sign-in landing in the account's store,
the chatbot only in Gading Serpong.

## Decisions (owner, 2026-12-04)

| | |
|---|---|
| Stores | Gading Serpong (`main`, GS) and Pagedangan (`store2`, PGD) |
| Database | ONE — `nusantara_pos_prod`. `nusantara_pos_store2` is merged into it and retired |
| Catalogue (models, variants, sell prices) | **per store**. PGD starts with only the 19 variants it stocks |
| Customers | **per store** |
| Stock, sales, invoices, payments, money, opname, service, reservations, discounts | per store (always) |
| Document numbers | **per store, with a store mark**: GS unchanged (`PI-2026/12-000006`), PGD `PI-PGD-2026/12-000001` |
| Logins | one login per person, a **role per store** |
| Roles | **superadmin**: every store, Master settings, every account. **admin**: their store, its Store settings |
| Accounts | superadmin: **Ersen, Widatech** (both stores). admin GS: **Dina, Hardi, Ririn**. admin PGD: **Yopi, Alex** |
| Chatbot | Gading Serpong only (unchanged) |
| Who manages accounts | **superadmin only** — adding people, roles, sign-in, Finance/Approve. Admins see their store's Account tab, read-only. Also superadmin only: chatbot, WhatsApp, Instagram settings and clearing Activity |
| Finance & approvals | **per store, per person**. GS keeps today's (Dina finance; Ersen, Widatech both). PGD: ~~superadmins only for now~~ — **owner change 2026-12-05: Yopi and Alex see Pagedangan's finance**; approvals stay superadmin-only |
| Bank, QRIS/EDC, cash | **separate per store** — each store's payments, cash and bank reconciliation stand alone |
| Same serial in both stores | **a record per store** — serial unique per store, each with its own history |

### Settings: Master vs Store

| Today's tab | Becomes |
|---|---|
| Warehouses & locations | **Store** |
| Battery bands | **Master** |
| Marketplace | **Master** |
| Shop identity | **Store** |
| DP | **Master** |
| Product categories (incl. grading) | **Master** |
| Suppliers | **Master** — removed from Settings (it has its own page) |
| Reasons | **Master** |
| Channels | **Master** |
| Salespeople | merged into **Account** |
| Staff accounts | merged into **Account** |
| Account | **Store** — that store's people and their roles |
| Activity | **Store** |
| Scanner | **Store** |

Master settings: superadmin only. Store settings: superadmin, and that store's
admin.

## Approaches

| | |
|---|---|
| **A. One database, a store on every store-owned row** — *owner's choice* | `storeId` on the store-owned tables; master tables shared. Master data lives once. Costs: every store-owned query and the sync engine's projection filter by store, and every write stamps it — a missed filter shows one store's rows in the other, so the filter lives in ONE place per collection and is tested per collection. |
| B. Keep two databases, copy master settings between them | Rejected by the owner: a copy that drifts is the failure. |

## The design

### Data

- **Store-owned (gets `storeId`, NOT NULL, default `main` for every existing
  row):** Location (and through it Rack), CatalogModel (and through it Sku,
  photos, axes), Unit, Customer, PurchaseOrder, Order, Payment, Reservation,
  OpnameSession, ServiceVisit, Discount, Settlement, Expense, ManualIncome,
  Reconciliation, BankStatementLine, Shift, PettyCash, StockMove,
  StockAdjustment, StockIn, UnitReturn, SupplierReturn, SupplierDeposit,
  CustomerPurchase, WarrantyClaim, ChangeRequest, AuditLog, StoreChange,
  IdempotencyKey, and every other table whose rows belong to one store's
  stock or money. Children reach their store through the parent (an
  OrderItem through its Order) unless a query needs it directly.
- **Master (shared, no store):** Category and its attributes/axes, grading,
  Supplier, PaymentMethod (channels), ReferralSource, ReservationSource,
  QcDescription, Reason, battery bands / marketplace / DP settings.
- **Settings keys** in `AppSetting`: shop identity and scanner become per store
  (key prefixed by store); the rest stay master.
- **Accounts:** `Staff` is global (login, name, password, active). A new
  `StaffStore (staffId, store, role, canApprove, canViewFinance)` — role
  `SUPERADMIN | ADMIN` — replaces today's `homeStore`/`stores`/
  `canManageStores` and the `OWNER/STAFF` role; Finance and Approve move onto
  it, so they are per store. Superadmins have a row for every store. Home
  store = the account's admin store, or GS for a superadmin. Today's accounts
  map: Ersen, Widatech → superadmin (both stores, finance+approve); Dina →
  GS admin with finance; Hardi, Ririn → GS admin; Yopi, Alex → new PGD admins
  on the starting password. The system accounts (`agent`, `admin`,
  `migrasi-b2soft`) stay switched off.
- **Salespeople** (Dina, Ersen, Hardi, Ririn — all already accounts) become
  accounts: the salesperson picker lists the store's accounts; historic sales
  keep pointing at their old salesperson rows.
- **Salespeople** become accounts: the salesperson picker lists the store's
  accounts. Historic sales keep their salesperson names (the old rows stay,
  inactive, for reports).
- **Document numbers:** the `next_doc_code` default gains the store: PGD rows
  get `PI-PGD-…`, `SI-PGD-…`; GS unchanged.
- **Chatbot tables** stay unscoped — they are GS's.
- **Serials:** unique per store (`storeId, serial`), not globally.

### Moving Pagedangan in (one migration, one transaction, before go-live)

From `nusantara_pos_store2` into `nusantara_pos_prod`, store `store2`, with new
ids where they would collide (both started as copies):
Pagedangan has recorded nothing but its opening stock (checked 2026-12-04:
no sales, payments, customers, reservations or sessions), so the move is small
and can run any time: its 19 stocked variants and their models; its master additions (categories
Monitor, PC, Desk Phone, Other; supplier MIX ITEM LOT) as master rows; its
warehouse(s) as PGD warehouses; the opening-stock invoice
(`PI-PGD-2026/12-000001`), its 417 units, their ledger lines. Verified by
counts before and after; `nusantara_pos_store2` kept (renamed `…_retired`)
until the owner says delete.

### Server

- One Prisma client again. `req.store` stays (from the session); every
  store-owned query and the sync engine's per-collection projection take it.
  Writes stamp it. A row of the other store is "not found".
- `X-Store` / `TOKO_BERUBAH` and per-store drafts stay as built.
- Role checks: Master settings, account management, chatbot/WhatsApp/
  Instagram settings, clearing Activity — superadmin; Store settings —
  superadmin or that store's admin; Finance and approvals — the per-store
  switches.

### Web

- Settings page: two groups, **Master** (superadmin only) and **Store**
  (the tabs above). Account tab: the store's people, role, sign-in on/off,
  finance/approve switches.

### Ops

- Deploy back to one database: the `store2` migrate/verify step and
  `STORE2_DATABASE_URL` are removed after the move; backups dump one database.

## Non-goals

Moving units between stores; reports across stores (superadmin could later);
per-store chatbot.

## Anti-goals

A store's rows visible or writable from the other; any loss or renumbering of
GS's existing data; Hardi/Ririn gaining finance or approvals without a word
from the owner.

## Left to the builder

Exact per-table list (by the rule above), index choices, the projection
filter's shape, the move script's id mapping, test layout — with one test per
store-owned collection proving the other store's row is invisible and
unwritable.
