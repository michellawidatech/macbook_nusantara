# Two stores in one POS — design

2026-12-04 · status: **draft, awaiting owner approval**

## Intent

The owners run a second store, **Pagedangan**, beside the current one,
**Gading Serpong** — both "Macbook Nusantara", each with its own stock, sales
and money. Owner, 2026-12-04: *"This is a major change. So I need this to
be just 1 web. Clean up the previous one. When they have access (now only Ko
Ersen and widatech), when we click the Macbook Nusantara logo in the top left,
they can choose the store (drop down), no need different subdomain"* — and
*"when they login we must automatically map that account to the appropriate
store"*. Earlier the same day: *"if there are fixes and features, do to both"*,
same name and logo, no chatbot for the second store.

This **replaces** the same day's `dashboard.macbooknusantara.com` design (a
second install on its own subdomain, `docs/dashboard.md`). That install was
deployed but never published — the Cloudflare route was never added — so
nobody has used it.

## Goals

- One address, `pos.macbooknusantara.com`, one sign-in, one app, one release.
- Every account has a **home store** and lands in it at sign-in, with no
  choice to make.
- Accounts allowed into both stores (Ersen, Widatech today) see a **store
  dropdown under the logo**; picking a store switches the whole app to it.
- The two stores' stock, sales, invoices, money, customers and settings never
  mix.
- Every fix and feature reaches both stores (one codebase, one release).
- The second store has no chatbot.

## Non-goals

- Moving a unit from one store to the other, and reports across both stores
  (owner chose option A knowing this, 2026-12-04).
- A store per subdomain; more than two stores (the design allows a third, but
  nothing is built for it).
- Changing who may manage accounts (owner-only, as today).

## Anti-goals — a failure even if it works

- A sale, payment or unit written to the **other** store's database.
- A staff member of one store able to see or open the other store.
- Anything on the live shop's data changed by the rollout beyond additive
  columns.
- A till's half-finished basket or inbound draft from one store appearing in
  the other after a switch.

## Approaches considered

| | |
|---|---|
| **A. One app, two databases** — *chosen by the owner* | The API holds a connection to each store's database; the session says which store; every business request goes to that store's database. Accounts and sign-in live in the main store's database. No existing table changes meaning; the stores are physically separate. Costs: two databases to migrate and back up, accounts mirrored into the second database, no cross-store features. |
| B. One database, a `store` column on everything | Natural for transfers and combined reports, but touches nearly every table, query and the sync engine of the live shop, and one missed filter leaks one store into the other. Weeks of work. |
| C. One address routing to the two existing installs | Two separate logins and passwords per person; the switch cannot be granted per account. Dropped. |

## The design

### Stores

A fixed registry in code (`packages/db`), not a table — there are two, and
adding one is a deploy anyway:

| key | name | database (prod) | chatbot |
|---|---|---|---|
| `main` | Gading Serpong | `nusantara_pos_prod` | yes |
| `store2` | Pagedangan | `nusantara_pos_store2` | no |

`nusantara_pos_dashboard` is **renamed** `nusantara_pos_store2`
(`ALTER DATABASE … RENAME`, data untouched). Configuration: `DATABASE_URL` is
the main store, as today; `STORE2_DATABASE_URL` is the second. Without
`STORE2_DATABASE_URL` the app is single-store and shows no dropdown — dev, CI
and tests keep working unchanged. `packages/db/src/environment.ts` learns that
`prod` owns both database names, and keeps refusing `nusantara_pos_app` and a
mismatched environment.

### Accounts and sessions — always the main database

- `Staff` gains `homeStore text NOT NULL DEFAULT 'main'` and
  `stores text[] NOT NULL DEFAULT '{main}'` (CHECK: `homeStore = ANY(stores)`).
  Additive migration; every existing account stays a main-store account.
  Ersen and Widatech get `{main,store2}` by a one-off script, not by the
  migration (the migration must not name people).
- **Who may grant store access** (owner, 2026-12-04): only Ersen and Widatech.
  A new `Staff.canManageStores boolean NOT NULL DEFAULT false`, switched on for
  those two by the same one-off script (the `canViewAudit` pattern). Changing
  any account's `homeStore`/`stores` requires it; other owners keep managing
  accounts otherwise, and cannot widen anybody's stores — their own included.
- **Permissions stay one set per account** (owner, 2026-12-04: Pagedangan has
  staff only for now). `role`, `canApprove`, `canViewFinance` apply in every
  store the account may open; approvals and finance in Pagedangan are the
  owners', who switch into it. Per-store permissions are a later change.
- `StaffSession` gains `store text NOT NULL DEFAULT 'main'`.
- **Sign-in** (`POST /api/auth/login`) checks the password in the main
  database as today and opens the session on the account's `homeStore`.
- **Switch**: `POST /api/auth/store {store}` — refused (403) unless the store is
  in the account's `stores` and configured on this server; sets the session's
  store; audited. The web app then reloads the page.
- `requireAuth` reads the session and staff from the main database (as today)
  and sets `req.store`. Every staff answer (`login`, `/me`, `password`) carries
  `store` (key and name), `stores` (the ones this account may open, with names)
  and `chatbot` (the current store's).
- **Settings → Staff accounts** (owner-only, unchanged) gains a home store and,
  per account, which stores it may open. Always the main database's accounts,
  whichever store the owner is in.
- **Mirroring:** the second database still needs every `Staff` row, because its
  ledger, sales and audit rows name staff by foreign key. Every write to an
  account (the staff screen, the `accounts`/`staff` CLIs, a password change)
  upserts the same row by id into every other store's database, in the same
  request. The second database's copy is never read for sign-in. The copy made
  today already has identical ids.

### Requests — the store's own database

`createApp` builds the business routers **once per store**, each around that
store's Prisma client, and mounts a dispatcher after `requireAuth` that sends
the request to the set for `req.store`. Which routers are per store:

| per store (store's database) | main database only |
|---|---|
| catalogue, inbound, reservations, `/store` (the sync engine and its change feed), change requests, kontrol, idempotency keys | `/auth`, `/staff`, `/audit`, `/agent/v1`, every chatbot route (`/chat`, inbox, WhatsApp, Instagram, reservation requests from chat) |

A chatbot route asked for while the session is on `store2` answers 404. The
worker, webhook, WhatsApp gateway and the chat health monitor use the main
database only, as today.

### The web app

- **Header** (owner, 2026-12-04, with a screenshot of today's truncated
  "Macbook N…"): the sider's brand shows **"Macbook Nusantara" in full** — the
  truncation is a bug to fix for everybody — and **the store's location under
  it** ("Gading Serpong" / "Pagedangan"). For an account with more than one
  store, clicking the brand opens a dropdown of the stores, a tick on the
  current one. One store: the location is shown, no dropdown. The phone's
  header shows the same two lines.
- **A tab left on the other store:** the store lives on the session, so a
  switch in one tab moves every tab of that browser. Every API request from
  the web app carries the store it was loaded for (`X-Store`); the API refuses
  a business request whose `X-Store` differs from the session's (409
  `TOKO_BERUBAH`), and the app answers that with a "this tab is on the other
  store — reload" screen. Nothing is written to the wrong database; the tab's
  unsaved basket stays in its own store's drafts (below) for when it returns.
- **Switch:** `POST /api/auth/store`, then a full page load — the same reason
  sign-out reloads: the store snapshot, open tabs and every cache in memory
  belong to the other store.
- **Drafts:** `usePersistentState` / `useFormDraft` keys are prefixed with the
  store when it is not `main` (`store2:…`), so the main store's existing drafts
  keep their keys and the second store's are separate.
- **Chatbot furniture:** `hasChatbot(staff)` already hides it; `chatbot` now
  follows the session's store.

### Pagedangan's copied data (owner, 2026-12-04)

Its database began as a copy of Gading Serpong's, emptied of transactions.
Before go-live a one-off, backed-up script also removes **Gading Serpong's
customers (and everything hanging off them — addresses, profiles) and
suppliers**, and the copied **chatbot conversations** (Pagedangan has no
chatbot). Products, settings, payment methods, warehouses, QC phrases and
grading stay. The opening-stock import then adds its own supplier.

### Kontrol

Per store, as the table above says, with one exception: sign-ins, password
changes, account edits and store switches are written to — and read from —
the main database, so Kontrol shows them whichever store the owner is in.

### Rollback

An installer rollback to a release from before this one would ignore
`homeStore` and sign a Pagedangan-only account into Gading Serpong. The
release that adds stores records it in the release file, and the installer
refuses to roll back past it once any account has a home other than `main`;
before that, rollback is unchanged.

### The Mac mini and the pipeline — clean-up included

- One install, `/opt/nusantara`, as before 2026-12-04. `api.env`/`common.env`
  gain `STORE2_DATABASE_URL` (the same `nusantara_app` login; roles belong to
  the cluster).
- **Removed:** `dashboard.macbooknusantara.com` (never published — no
  Cloudflare route was added), `/opt/nusantara-dashboard`, `local.nusantara-dashboard.*`, the
  dashboard deploy key and `DASHBOARD_DEPLOY_SSH_KEY`, the `deploy-dashboard`
  job, `--dashboard` in the installer, `setup-dashboard`, `docs/dashboard.md`,
  `APP_ENV=dashboard`, `CHATBOT=off`. A one-time `ops/cleanup-dashboard` does the
  Mac mini part (it needs `sudo`).
- **Kept:** staging stays retired; the reset-transactions fix; `ops/backup`
  reading its database from configuration.
- **Deploy:** the one `deploy` job backs up and migrates **both** databases
  (owner URL with the database renamed, as the dashboard job did), verifies
  both, then installs. A migration that fails on either stops the deploy before
  any code switches.
- **Backups:** nightly and pre-deploy dumps of both databases.

### Rollout order

1. Rename the database, add `STORE2_DATABASE_URL`, run `cleanup-dashboard`.
2. Tag the release: migrations add the columns on both databases; the app
   starts with two stores; every account is still `main`-only, so nothing
   changes for anybody yet.
3. Give Ersen and Widatech `{main,store2}` (staff screen or script).
4. Clear Pagedangan's copied customers, suppliers and chat conversations.
5. Load the opening stock (`mix-item-import.sql`, built from the owner's
   `mix item.xlsx`; it lives outside the repository) against
   `nusantara_pos_store2`, once the owner approves it.

## Left to the builder

Names of components, files and endpoints beyond those above; how the
dispatcher is wired; test layout. Each anti-goal gets a test: a store-2
session's sale lands in the second database only; a main-only account is
refused `POST /api/auth/store`; a chatbot route answers 404 on store 2; drafts
do not cross a switch.
