# Two stores in one POS — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One POS at `pos.macbooknusantara.com` serving Gading Serpong and Pagedangan from two databases, each account landing in its home store, with a store dropdown under the logo for accounts allowed into both.

**Architecture:** The API opens one Prisma client per configured store. Sign-in, accounts and sessions always use the main store's client; the session carries the store; business routers are built once per store and a dispatcher after `requireAuth` picks the set. The web app reads `store`/`stores` from the staff answer, sends `X-Store` on every request, prefixes drafts by store, and reloads on a switch.

**Tech Stack:** TypeScript, Express, Prisma/PostgreSQL 16, React + antd 6, vitest, zsh ops scripts, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-04-store-switcher-design.md`

## Global Constraints

- Store keys and names: `main` = "Gading Serpong" (chatbot yes, `DATABASE_URL`, prod database `nusantara_pos_prod`); `store2` = "Pagedangan" (chatbot no, `STORE2_DATABASE_URL`, prod database `nusantara_pos_store2`).
- Without `STORE2_DATABASE_URL` the app is single-store: no dropdown, `stores = [main]`.
- Migrations are additive only; they must not name people.
- Every user-facing string goes through `t("key", "English")` with Indonesian in `apps/web/src/i18n/locales/id.ts` (`test/i18n.test.ts` enforces it).
- `nusantara_pos_app` is never opened (environment guard stays).

## Review Focus

- A stale tab (loaded on `main`) posting after the session switched to `store2` → 409 `TOKO_BERUBAH`, nothing written. Test in Task 3.
- A `main`-only account calling `POST /api/auth/store {store:"store2"}` → 403. Test in Task 2.
- An owner without `canManageStores` (Dina) widening anybody's `stores`, own included → 403. Test in Task 4.
- A chatbot route (`/api/chat`, `/api/inbox`, `/api/whatsapp`, `/api/instagram`, `/api/reservations/requests`, `/api/audit`) on a `store2` session → 404. Test in Task 3.
- A Pagedangan-home account signing in on a server with no `STORE2_DATABASE_URL` → 403 `TOKO_TIDAK_ADA`, no session opened. Test in Task 2.

---

### Task 1: Store registry, schema columns, environment

**Files:**
- Create: `packages/db/src/stores.ts`; test `packages/db/test/stores.test.ts`
- Create: migration `packages/db/prisma/migrations/20261204120000_stores/migration.sql`
- Modify: `packages/db/prisma/schema.prisma` (Staff, StaffSession), `packages/db/src/environment.ts` + test, `packages/db/src/index.ts` (exports)

**Interfaces — Produces:**
- `type StoreKey = "main" | "store2"`; `STORES: readonly { key: StoreKey; name: string; chatbot: boolean; urlEnv: "DATABASE_URL" | "STORE2_DATABASE_URL" }[]`
- `storeOf(key: string): StoreDef | undefined`
- `configuredStores(env): StoreKey[]` — `main` always, `store2` iff `STORE2_DATABASE_URL` set.
- `resolveStoreDatabaseUrl(env, key): ResolvedDatabase` — for `store2` reads `STORE2_DATABASE_URL`; prod's databases are `{main: nusantara_pos_prod, store2: nusantara_pos_store2}`, dev's `{main: nusantara_pos_rebuild, store2: nusantara_pos_rebuild_store2}`; `APP_ENVIRONMENTS = ["dev","prod"]` (`dashboard` gone).
- Prisma: `Staff.homeStore String @default("main")`, `Staff.stores String[] @default(["main"])`, `Staff.canManageStores Boolean @default(false)`, `StaffSession.store String @default("main")`; SQL CHECK `"homeStore" = ANY("stores")`.

- [ ] Tests: `configuredStores({})` → `["main"]`; with `STORE2_DATABASE_URL` → `["main","store2"]`; `resolveStoreDatabaseUrl({APP_ENV:"prod", STORE2_DATABASE_URL: dsn("nusantara_pos_prod")}, "store2")` throws; `APP_ENV=dashboard` refused.
- [ ] Implement, write migration (columns + CHECK), `prisma generate`, run db tests on a fresh test database; commit.

### Task 2: Sessions carry the store — login, `/me`, switch

**Files:** Modify `apps/api/src/config.ts` (drop `chatbot`; add `stores: StoreKey[]`), `apps/api/src/auth/middleware.ts`, `apps/api/src/routes/auth.ts`; test `apps/api/test/stores.test.ts` (replaces `chatbotSwitch.test.ts`).

**Interfaces — Produces:**
- `req.store: StoreKey`; `AuthenticatedStaff` gains `homeStore`, `stores`, `canManageStores`.
- Staff answer (login, `/me`, password) = staff + `store: {key,name}`, `stores: {key,name}[]` (account's ∩ configured), `chatbot: boolean`.
- `POST /api/auth/store {store}` → 200 `{staff…}`; 403 `TOKO_DITOLAK` when not allowed or not configured; audited (`AuditLog` action `UPDATE`, entity `StaffSession`, field `store`).
- Login opens the session on `homeStore`; if `homeStore` is not configured → 403 `TOKO_TIDAK_ADA`.

- [ ] Tests (fresh DB): login answers `store.key=main`, `chatbot=true`; with `stores` config `[main,store2]` and an account `{main,store2}`, switch → `/me` says `store2`, `chatbot=false`; `main`-only account switch → 403; `homeStore=store2` without store2 configured → 403 `TOKO_TIDAK_ADA`.
- [ ] Implement; commit.

### Task 3: Per-store routers and the dispatcher

**Files:** Modify `apps/api/src/app.ts`, `apps/api/src/index.ts`; test in `apps/api/test/stores.test.ts`.

**Interfaces:** `CreateAppDeps.stores?: Partial<Record<StoreKey, PrismaClient>>` (defaults to `{main: db}`). Per store: katalog, inbound, reservations, store, change-requests, kontrol, idempotency. Main only: auth, staff, agent, chat, inbox, reservations/requests, audit, whatsapp, instagram (404 elsewhere). `X-Store` present and ≠ `req.store` → 409 `TOKO_BERUBAH`. `index.ts` opens a second client when `STORE2_DATABASE_URL` is set.

- [ ] Tests (two fresh DBs): a store2 session's `GET /api/katalog/...` / store snapshot reads store2's rows; `/api/chat/...` on store2 → 404; `X-Store: main` on a store2 session → 409.
- [ ] Implement; commit.

### Task 4: Account management and mirroring

**Files:** Modify `apps/api/src/routes/staff.ts`, `apps/api/src/cli/upsert-staff.ts`, `apps/api/src/cli/seed-accounts.ts`; create `apps/api/src/auth/mirror.ts`; tests in `apps/api/test/accounts.test.ts`.

**Interfaces:** `mirrorStaff(main: PrismaClient, others: PrismaClient[], ids: string[]): Promise<void>` — upserts `id, username, name, role, canApprove, active, passwordHash, mustChangePassword, canViewFinance, canViewAudit, createdAt, homeStore, stores, canManageStores` (never `defaultLocationId`). `/api/staff` list includes `homeStore`, `stores`; PATCH accepts them only from a `canManageStores` account (403 `TOKO_DITOLAK` otherwise). CLI `staff --stores main,store2 --home main` and `--manage-stores on|off`.

- [ ] Tests: Dina-like owner PATCH `stores` → 403; `canManageStores` owner → 200 and the row exists in the second DB; creating an account mirrors it.
- [ ] Implement; commit.

### Task 5: Web — header, dropdown, X-Store, drafts

**Files:** Modify `apps/web/src/lib/session.ts`, `apps/web/src/lib/api.ts`, `apps/web/src/layouts/AppLayout.tsx`, `apps/web/src/hooks/usePersistentState.ts`, `apps/web/src/hooks/useFormDraft.ts`, Settings staff screen, `i18n/locales/id.ts`; tests in `apps/web/test/storeSwitcher.test.tsx`.

**Interfaces:** `Staff.store?: {key,name}`, `Staff.stores?: {key,name}[]`; `setActiveStore(key)` in `lib/api.ts` sets the `X-Store` header for every call; `storeKeyPrefix()` → `""` for main, `"store2:"` otherwise; `useSwitchStore()` posts and `window.location.reload()`s; 409 `TOKO_BERUBAH` → full-screen "This tab is on the other store — reload".

- [ ] Tests: brand shows "Macbook Nusantara" untruncated and "Gading Serpong" under it; with two stores a click opens both names; one store → no dropdown; persistent key prefixed `store2:` when on store2.
- [ ] Implement; commit.

### Task 6: Ops, pipeline, clean-up

**Files:** Modify `.github/workflows/ci.yml` (drop `deploy-dashboard`; `deploy` backs up, migrates and verifies `nusantara_pos_store2` too), `deploy/macmini/ops/nusantara-deploy` (drop `--dashboard`; INSTALLER_VERSION 5; refuse rollback past a release lacking `stores` once any `homeStore <> 'main'`), `deploy/macmini/ops/backup` (dump every configured store database), `deploy/macmini/ops/setup-deploy-access` (drop dashboard key line); delete `setup-dashboard`, `local.nusantara-dashboard.*`, `env/dashboard`, `docs/dashboard.md`; create `deploy/macmini/ops/cleanup-dashboard` and `deploy/macmini/ops/store2-cleanup.sql` (customers, suppliers, chat tables in store2); docs + CLAUDE.md.

- [ ] `actionlint`, `zsh -n`, rehearse installer status/rollback guard in a scratch dir; commit.

### Task 7: Verify, release, roll out

- [ ] Full format/lint/typecheck/tests; merge; on the Mac mini: rename DB, add `STORE2_DATABASE_URL`, cleanup; tag; then grant Ersen/Widatech, run store2 cleanup, load opening stock (after owner OK).
