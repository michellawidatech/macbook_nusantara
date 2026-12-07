# Two stores, one database — Gading Serpong and Pagedangan

One POS, one address (`pos.macbooknusantara.com`), two stores, ONE database:
`nusantara_pos_prod` (owner, 2026-12-04: *"Make it just use 1 database but
different business unit"*). Design:
`docs/superpowers/specs/2026-12-04-one-database-stores-design.md`, which
supersedes the same day's two-database build (`v2026.12.04.2`, "History" below).

| | Gading Serpong | Pagedangan |
|---|---|---|
| Key (`storeId`) | `main` | `store2` |
| Short | GS | PGD |
| Document numbers | unchanged: `PI-2026/12-000006` | marked: `PI-PGD-2026/12-000001`, its own monthly sequence |
| Chatbot | yes | no |

## How it works

- **Every store-owned row says whose it is.** `storeId` (`main` by default,
  `CHECK` `main`/`store2`, never updated) is on every table whose rows belong
  to one store's stock or money — warehouses, the catalogue, units, invoices,
  sales, payments, customers, holds, stock takes, service, discounts, the
  books, the activity log and the change feed. `packages/db/src/storeOwnership.ts`
  is the list, one entry per Prisma model.
- **Master data is shared**: categories, grading, suppliers, payment methods
  (channels), reasons, referral and reservation sources, QC phrases, battery
  bands, marketplace and DP settings. Shop identity, the price-list story and
  the opening cash/bank are per store (`AppSetting` keys, `store2:<key>` for
  Pagedangan).
- **The session's store picks the rows.** The sync engine filters every
  collection by store and stamps every write; a row of the other store is
  "not found" (400 `VALIDASI` "… tidak ditemukan." from a commit, 404
  `TIDAK_DITEMUKAN` from a route). The web app sends `X-Store`; a tab still on
  the old store after a switch gets 409 `TOKO_BERUBAH` and reloads. Drafts are
  kept per store.
- **The same serial (or variant code, phone, discount code) can be a record in
  each store**, each with its own history: those keys are unique per store
  (migration `20261204180300_per_store_uniques`). Document numbers cannot
  collide — Pagedangan's carry the mark.
- **The chatbot sees Gading Serpong only** (`CHATBOT_STORE`): every read it
  makes of a store-owned table filters `storeId = 'main'`.

## Accounts — one login, a role per store

`Staff` is the person (login, name, password, on/off). `StaffStore` is their
role in a store, with Finance and Approve per store:

| Role | Can |
|---|---|
| `SUPERADMIN` | every store (the dropdown under the logo), Master settings, every account, chatbot / WhatsApp / Instagram settings, clearing Activity |
| `ADMIN` | their store: its Store settings, its Account tab read-only |

Sign-in lands in the account's store (an admin's store; Gading Serpong for a
superadmin). Today: Ersen and Widatech superadmin in both stores with Finance
and Approve; Dina Gading Serpong admin with Finance; Hardi and Ririn Gading
Serpong admins without either; Yopi and Alex Pagedangan admins with Finance
(Pagedangan's only) and without Approve (owner, 2026-12-05).
The legacy `Staff.role/canApprove/canViewFinance/homeStore/stores/canManageStores`
columns are still written in step (never read) until a later release drops
them.

People are managed in Settings → Account (superadmins only), or on the Mac mini:

```bash
sudo -u _nusantara /opt/nusantara/current/ops/run staff --list
sudo -u _nusantara /opt/nusantara/current/ops/run staff --username yopi --name 'Yopi' --role ADMIN --store store2 --finance on --initial
```

`--approve on` stays Widatech's alone.

## Operating it

- **Deploy** backs up, migrates and verifies `nusantara_pos_prod` — the one
  database — before any code switches (`docs/deploy-pipeline.md`). The nightly
  backup dumps that one database (`ops/backup`).
- **Rolling back** (installer 6): `install` and `rollback` refuse a release
  from before one database (its `RELEASE` has no `one-database=` line) once
  Pagedangan lives in the one database — a Pagedangan warehouse or unit, a
  Pagedangan admin, or anything Pagedangan holds under a key unique only per
  store (a variant, product or model code, a phone, a discount code, a
  reconciled day). That release reads no `storeId` and no role: it would show
  Pagedangan's stock in Gading Serpong, and its `findUnique` by serial or code
  would pick either store's row. The question is `ONE_DATABASE_IN_USE_SQL` in
  `deploy/macmini/ops/nusantara-deploy`, tested by
  `packages/db/test/rollbackGuard.test.ts`. The way back past it is a fixed
  tag forward, not a rollback. (The older guard stays too: no release from
  before stores while an active account's home is Pagedangan.)
- **The repair scripts take the store**: `purge-unit`, `release-unit`,
  `void-sale` and `fix-skus` look up Gading Serpong's serials and codes unless
  given `--store store2`:

  ```bash
  sudo -u _nusantara /opt/nusantara/current/ops/purge-unit --store store2 C02XXXXXXXXX
  sudo -u _nusantara /opt/nusantara/current/ops/void-sale --store store2 SI-PGD-2026/12-000001
  ```

- **`reset-transactions` refuses** while any row of the database is
  Pagedangan's (the change feed and the activity log aside): it empties whole
  tables, and both stores share them.

## The cutover — from two databases to one (Task 14, with the owner's go-ahead)

Until this runs, production is the two-database build: Pagedangan's stock is
in `nusantara_pos_store2`. Every step names what it should print; anything
else stops the cutover.

**Steps 3 to 7 are one command** (after step 2, at closing time):

```bash
scp deploy/macmini/ops/{cutover-one-database,retire-store2,nusantara-deploy} mac@nusantara-mini:/tmp/ && ssh -t mac@nusantara-mini "sudo zsh /tmp/cutover-one-database"
```

It refuses unless the live release is the one-database one (its RELEASE has
`one-database=`, `/api/health` answers with it; pass the tag, e.g.
`sudo zsh /tmp/cutover-one-database v2026.12.08`, to insist on that one),
prints `staff --list` and refuses unless Ersen and Widatech are SUPERADMIN in
both stores and Yopi and Alex Pagedangan ADMIN (step 3), shows the dry run
(step 4) and asks you to type `MOVE`, moves (step 5), runs `retire-store2`
(step 7), and prints the smoke test (step 8). It stops at the first problem
and says which step; before `MOVE` nothing has changed. The steps below are
what it does, for reading along or doing one by hand.

1. **Green branch.** `pnpm test && pnpm typecheck && pnpm lint` pass; CI is
   green on the pull request.
2. **Tag** — after closing time; ask Ersen and Widatech not to open
   Pagedangan, and Yopi and Alex not to sign in, until step 8. The deploy
   backs up (the live, two-database release's `ops/backup` dumps BOTH
   databases one last time: `…-predeploy-<version>.dump` and
   `…-predeploy-<version>-nusantara_pos_store2.dump`), then migrates and
   verifies `nusantara_pos_prod` only. Expected in the job log: four new
   migrations (`20261204180000_store_columns`, `…180100_staff_store`,
   `…180200_sales_accounts`, `…180300_per_store_uniques`), grants `t|f|t|f|t`,
   and the warning that the Mac mini runs installer 5 while the repo has 6
   (step 7 installs it). `nusantara_pos_store2` is NOT migrated: the move reads
   it as it stopped, at `20261204120000_stores`. Gading Serpong behaves as
   before; Pagedangan is empty in the app until step 5.
   **The way back after this step is restoring the `predeploy` dump, not
   `rollback`**: the old release cannot hold a new customer once
   `Customer_phone_key` is per store, and its salesperson picker is empty.
3. **Check the accounts** —
   `ssh mac@nusantara-mini 'sudo -u _nusantara /opt/nusantara/current/ops/run staff --list'`
   → ersen and widatech `main`/`store2` SUPERADMIN, finance and approve on;
   dina `main` ADMIN, finance on, approve as today; hardi and ririn `main`
   ADMIN, off/off; yopi and alex `store2` ADMIN, finance on, approve off (both
   were created on 2026-12-05 with their home in Pagedangan and Finance on, so
   the backfill made them its admins with Pagedangan's finance — owner,
   2026-12-05). Anything else is fixed with `ops/run staff` before going on.
4. **Rehearse** — the whole move, rolled back (it holds the store commit lock
   for its few seconds, so a Gading Serpong save waits rather than
   interleaves):
   `ssh mac@nusantara-mini 'sudo -u _nusantara /opt/nusantara/current/ops/run move-pagedangan'`
   → Unit 417 → 417, UnitEvent 417, PurchaseOrder 1 → 1
   (`PI-PGD-2026/12-000006`), Location 1 → 1, Sku about 264 (the 19 stocked
   variants plus Pagedangan's `apl_` iPad catalogue, about 245), CatalogModel
   the stocked products' models plus 37 `apl_`; added categories Desk Phone,
   Monitor, Other, PC; added supplier MIX ITEM LOT; left behind the battery
   settings, the rest of the copied catalogue, the change feed and the
   activity log; last line `dry run — rolled back`.
   Optionally on a copy: `ops/backup pre-move`, restore that dump into
   `nusantara_pos_rehearsal` (`createdb` + `pg_restore` as the PostgreSQL
   owner), `… ops/run move-pagedangan --to-database nusantara_pos_rehearsal --commit`,
   check, `dropdb nusantara_pos_rehearsal`.
5. **Move** —
   `ssh mac@nusantara-mini 'sudo -u _nusantara /opt/nusantara/current/ops/run move-pagedangan --by ersen --commit'`
   → the same counts and `committed`.
   ⚠️ From here until step 7 the Mac mini still runs installer 5, which would
   let a rollback to the two-database release through and show Pagedangan's
   stock in Gading Serpong. Do steps 5 to 7 back to back, and do not roll back
   in between.
6. **Pagedangan's admins** — only if step 3 did not already list them:
   `… ops/run staff --username yopi --name 'Yopi' --role ADMIN --store store2 --finance on --initial`
   and the same for `alex` / `Alex`; `staff --list` shows both `store2` ADMIN,
   finance on, approve off. If they are listed but nobody knows their password, the same
   command with `--initial` resets it.
7. **Switch the configuration** —
   `scp deploy/macmini/ops/{retire-store2,nusantara-deploy} mac@nusantara-mini:/tmp/ && ssh -t mac@nusantara-mini "sudo zsh /tmp/retire-store2"`
   → `✓ nusantara_pos_prod holds Pagedangan (1 warehouse(s))`,
   `✓ STORE2_DATABASE_URL out of common.env`, `✓ the pgpass line for
   nusantara_pos_store2 is gone` (when pgpass names databases),
   `✓ renamed nusantara_pos_store2 → nusantara_pos_store2_retired`,
   `✓ installer 6`, the loaded services restarted, `✓ the API answers`. It
   refuses, changing nothing, unless the live release knows one database and
   the move has put a Pagedangan warehouse into `nusantara_pos_prod`; it is
   safe to run twice. `common.env` and `pgpass` are kept as they were beside
   themselves (`.pre-retire-store2`).
8. **Smoke test** — everyone hard-reloads (or signs in again) first, so no tab keeps
   the old database's copy. Ersen: Gading Serpong's stock unchanged; switch to
   Pagedangan: 417 units across its 19 stocked variants, invoice
   `PI-PGD-2026/12-000006`, the Master group visible. Yopi: lands in
   Pagedangan, the Store group only, Financial & Report for Pagedangan only,
   no chatbot. Dina:
   Gading Serpong, finance visible, no Master group. The next nightly backup
   is one file, `nusantara-<stamp>.dump`. The moved warehouse keeps Gading
   Serpong's copied code and name — rename it in Pagedangan's Settings if the
   owner wants.

`nusantara_pos_store2_retired` is kept until the owner says delete; nothing
opens it (`DATABASE_URL` naming it is refused at startup,
`RETIRED_STORE_DATABASES` in `packages/db/src/environment.ts`). Deleting it,
when asked: a last dump, then `dropdb`, both as the PostgreSQL owner.

## History — two databases, 2026-12-04 to the cutover

`v2026.12.04.2` gave Pagedangan its own database, `nusantara_pos_store2`
(the same day's dashboard install, renamed), on `STORE2_DATABASE_URL`, with
accounts copied into it on every change. `ops/setup-stores` set that up
and `ops/store2-clear-copied.sql` emptied what Pagedangan had copied from
Gading Serpong; both are gone from the repository (git history: commits
`d92b345` and `42cf003`). The move (`ops/run move-pagedangan`) brought its opening stock
into the one database, and `ops/retire-store2` took the second database out
of the configuration.
