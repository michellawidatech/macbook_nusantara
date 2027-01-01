# A/B readiness and the 7 PM nightly review — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the A/B test startable (bot group answered by the bot, two tabs, a phone on every sale, a per-purchase conversion list) and replace the 01:00 single reviewer with a 19:00 Reviewer → Checker → Reporter review whose insights and proposals appear on /audit.

**Architecture:** The bot group is DERIVED as today (`assignArms`); one domain rule (`botSwitchedOff`) decides "is the bot off for this chat" everywhere the code now reads `autoReply = false`. The review stays in the worker (`reviewPass`, role `nusantara_agent`); two new pure prompt modules sit beside `review.ts`; the report lands in three new tables the API reads and staff act on.

**Tech Stack:** TypeScript, pnpm/turbo, Prisma 6 + PostgreSQL 16, Express, React 19 + antd 6, vitest.

**Spec:** `docs/superpowers/specs/2027-01-01-ab-readiness-nightly-review-design.md`

## Global Constraints

- Worktree `.context/tmp/ab`, branch `michellawidatech/chatbot-ab-test`. Stage files by name, never `git add -A`.
- `packages/domain` stays pure (no Prisma/Express/React) and at **100%** coverage (`npx vitest run --coverage --coverage.reporter=text-summary`).
- Every user-facing string goes through `t("key", "English")` with Indonesian in `apps/web/src/i18n/locales/id.ts`; say "unit", never "machine"/"mesin"; no "—" for empty data (`fmtNone()`).
- No JSON columns. Every relation a declared FK with explicit `onDelete`. Money is BigInt.
- No network I/O inside a DB transaction.
- DB tests: `TEST_DATABASE_URL=postgresql://nusantara@localhost:5432/nus_ab_test npx vitest run --maxWorkers=1 --hookTimeout=60000 --testTimeout=60000` — one vitest at a time. Web: `npx vitest run --maxWorkers=2 --testTimeout=90000 <file>`.
- Test imports in node16 packages end in `.js` (`../src/policy.js`).
- Values pinned by the spec: bot share 25%, cap 10/day (unchanged); grace `BOT_GROUP_GRACE_DAYS = 14`; review window 19:00–05:00 WIB; 429 pause 10 min; marketplace channels exempt from the phone rule = `SHOPEE`, `TOKOPEDIA`, `TIKTOK`; phone ≥ 9 digits after normalising `0…`→`62…`.
- Do NOT start the A/B test, do not touch `chatbot.ab.*` on prod, do not change the prod `autoReply` default.

## Review Focus

1. **A staff member switches a bot-group chat OFF by hand** → the bot stays silent for it (explicit `autoReplyById` wins over the group). Test in Task 3.
2. **A bot-group customer writes again 3 weeks after the test stopped** → the bot does not answer (grace over); during a running test it always does. Test in Task 1.
3. **The review runs while a customer is mid-conversation at 19:05** → that chat is skipped this tick and reviewed later the same night; the run does not stop. Test in Task 10.
4. **The Reporter call fails (429) at the end of the night** → the run is not marked DONE without a report; the next tick retries. Test in Task 10.
5. **A walk-in sale typed with a name and no phone** → refused with `NO_PHONE`; the same sale on Shopee goes through. Test in Task 6.

---

### Task 1: Domain — the bot-group rules

**Files:**
- Modify: `packages/domain/src/chatExperiment.ts`, `packages/domain/src/chatHandler.ts`
- Test: `packages/domain/test/chatExperiment.test.ts`, `packages/domain/test/chatHandler.test.ts`

**Interfaces:**
- Produces:
  - `export const BOT_GROUP_GRACE_DAYS = 14;`
  - `export function botGroupActive(arm: ChatArm | undefined, firstAt: Date | undefined, running: boolean, now: Date): boolean` — `arm === "BOT"` and (`running` or `now − firstAt < 14 days`).
  - `export function botSwitchedOff(m: { autoReply: boolean; autoReplyById: string | null } | null, inBotGroup: boolean): boolean` — no row → false; in bot group → `autoReply === false && autoReplyById !== null`; else `autoReply === false`.
  - `ChatHandlerFacts` gains `readonly botGroup: boolean;`. When `botGroup` is true the `LIMIT` reason never applies (the caller already passes `autoReply` computed through `botSwitchedOff`).

- [ ] **Step 1: Write the failing tests**

```ts
it("a BOT-group chat is active while the test runs, and 14 days after its first message once stopped", () => {
  const first = new Date("2027-01-02T03:00:00Z");
  expect(botGroupActive("BOT", first, true, new Date("2027-02-20T00:00:00Z"))).toBe(true);
  expect(botGroupActive("BOT", first, false, new Date("2027-01-15T00:00:00Z"))).toBe(true);
  expect(botGroupActive("BOT", first, false, new Date("2027-01-16T03:00:01Z"))).toBe(false);
  expect(botGroupActive("STAFF", first, true, first)).toBe(false);
  expect(botGroupActive(undefined, undefined, true, first)).toBe(false);
});
it("only a person's switch-off silences a bot-group chat", () => {
  expect(botSwitchedOff({ autoReply: false, autoReplyById: null }, true)).toBe(false);
  expect(botSwitchedOff({ autoReply: false, autoReplyById: "s1" }, true)).toBe(true);
  expect(botSwitchedOff({ autoReply: false, autoReplyById: null }, false)).toBe(true);
  expect(botSwitchedOff(null, false)).toBe(false);
});
it("a bot-group chat is never handed over for its reply count", () => {
  const f = { ...baseFacts, botGroup: true, botTurns: 9, replyLimit: 3 };
  expect(chatHandler(f)).toEqual({ handler: "BOT", reason: null });
  expect(chatHandler({ ...f, handedOver: true }).reason).toBe("HANDED_OVER");
});
```
(`baseFacts` = the existing test file's all-false facts with `autoReply: true`; add `botGroup: false` to it so the existing tests still pass.)

- [ ] **Step 2: Run** `cd packages/domain && npx vitest run test/chatExperiment.test.ts test/chatHandler.test.ts` — Expected: FAIL (not exported / no `botGroup`).
- [ ] **Step 3: Implement** the three exports and the `botGroup` fact (`!f.botGroup && f.botTurns >= f.replyLimit`). Export from `packages/domain/src/index.ts` if the file re-exports explicitly.
- [ ] **Step 4: Run** the two files, then the domain coverage command — Expected: PASS, 100%.
- [ ] **Step 5: Commit** `feat(domain): bot-group rules — active for the test and 14 days after, only a person's switch silences it, no reply limit`.

### Task 2: Agent — bot-group threads from the A/B state

**Files:**
- Modify: `packages/agent/src/abTest.ts`, `packages/agent/src/index.ts` (export)
- Test: `packages/agent/test/abTest.test.ts` (DB test, extend the existing file's fixtures)

**Interfaces:**
- Consumes: Task 1 `botGroupActive`.
- Produces:
  - `AbState` gains `readonly firstAt: ReadonlyMap<string, Date>;` (from `abNewThreads`; empty when no config).
  - `export async function botGroupThreads(db: Db, now?: Date): Promise<string[]>` — every number with `botGroupActive(arm, firstAt, running, now)`.

- [ ] **Step 1: Failing test** — with a config started 2 days ago and a thread that hashes into BOT (reuse the existing file's helper that finds such a number): `expect(await botGroupThreads(db, now)).toContain(botNumber)`; with `chatbot.ab.end` set 20 days before `now` and the first message 21 days before: `expect(await botGroupThreads(db, now)).not.toContain(botNumber)`; a STAFF-arm number is never listed.
- [ ] **Step 2: Run** with the DB test command from `packages/agent` — Expected: FAIL.
- [ ] **Step 3: Implement** — keep `assignArms` input; store `firstAt` per thread.
- [ ] **Step 4: Run** — PASS. Rebuild: `cd packages/agent && pnpm build` (the worker and API import the built package).
- [ ] **Step 5: Commit** `feat(agent): botGroupThreads — the A/B bot group, with the 14-day grace after the test`.

### Task 3: Worker — answer the bot group in full

**Files:**
- Modify: `apps/worker/src/draft.ts` (candidates ~545–580; the `handOverAtLimit` call ~955), `apps/worker/src/stale.ts` (~123–151)
- Test: `apps/worker/test/abBotGroup.test.ts` (new, DB test; copy the fake-client setup from `apps/worker/test/rulesWorker.test.ts`)

**Interfaces:**
- Consumes: `botGroupThreads` (Task 2), `botSwitchedOff` (Task 1).

- [ ] **Step 1: Failing tests** (A/B config running; `botNumber` in BOT, `staffNumber` in STAFF; both have a `WaThreadMemory` row with `autoReply: false, autoReplyById: null`, as prod's default makes):
  - `it("answers a bot-group chat whose memory row says off by default")` — after one `draftPass`, the BOT-number's BARU row is `DIJAWAB_AGEN`.
  - `it("leaves it alone once a person switched it off")` — set `autoReplyById` to a staff id → row stays BARU.
  - `it("does not hand a bot-group chat over at the reply limit")` — seed 3 earlier bot replies (`answeredByAgent`, `answeredAt` within 24 h) → the 4th message is answered, not PERLU_STAF.
  - `it("still never answers the staff group")` — STAFF-number row stays BARU.
  - `it("the watchdog rescues a stuck bot-group chat")` — `stalePass` with a BOT-number line 4 min old → rescued (holding line sent), not left to staff.
- [ ] **Step 2: Run** `cd apps/worker && <DB test command> test/abBotGroup.test.ts` — FAIL.
- [ ] **Step 3: Implement** — in `draftCandidates` load `const botGroup = await botGroupThreads(db, now)` and change the `NOT EXISTS` to also require `NOT (t."from" = ANY(${botGroup}) AND t."autoReplyById" IS NULL)`; skip `handOverAtLimit` when `botGroup.includes(from)` (pass the set down through the deps the pass already threads); in `stale.ts` replace `memory?.autoReply === false` with `botSwitchedOff(memory, botGroup.has(from))` (select `autoReplyById`).
- [ ] **Step 4: Run** the new file, then the whole worker suite — PASS.
- [ ] **Step 5: Commit** `feat(worker): the A/B bot group is answered in full — the default switch-off and the reply limit do not apply, a person's switch-off does`.

### Task 4: API — arm and "needs staff" per thread

**Files:**
- Modify: `apps/api/src/routes/inbox.ts` (`handlersFor` ~455, `/waiting` ~559, `GET /` ~674), `apps/api/src/chatHealth.ts` (~73)
- Test: `apps/api/test/inboxAb.test.ts` (new, DB test, model on the existing inbox tests)

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces: each thread in `GET /api/inbox` gains `arm: "BOT" | "STAFF" | "OVERFLOW" | null` and `needsStaff: boolean` (a PERLU_STAF row after the clear, an OPEN `ChatAction`, or `handedOver`). `handlersFor` passes `botGroup` and `autoReply: !botSwitchedOff(memory, inBotGroup)`.

- [ ] **Step 1: Failing tests:** a BOT-group thread lists `arm: "BOT"`, `handler: "BOT"`, `needsStaff: false`; after a PERLU_STAF row, `needsStaff: true` and it is still `arm: "BOT"`; `GET /api/inbox/waiting` does NOT count a BOT-group BARU line with `autoReplyById` null, and DOES count a STAFF-group one.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.** In `/waiting` add `AND NOT (m."from" = ANY(${botGroup}) AND t."autoReplyById" IS NULL)` to the BARU branch. In `chatHealth.ts`, a bot-group chat counts toward BOT_STALE like a bot-on chat.
- [ ] **Step 4: Run** the new file and `apps/api` suite — PASS.
- [ ] **Step 5: Commit** `feat(api): inbox threads carry their A/B group and whether they need staff`.

### Task 5: Web — two tabs, Staff and Bot

**Files:**
- Modify: `apps/web/src/routes/chatbot/ThreadList.tsx` (view state ~161, the tab control, the row), `apps/web/src/routes/chatbot/HandlerTag.tsx` (a `needsStaff` variant), the inbox thread type in `apps/web/src/lib/` where `handler` is declared, `apps/web/src/i18n/locales/id.ts`
- Test: `apps/web/test/threadListTabs.test.tsx` (new)

**Interfaces:**
- Consumes: Task 4 fields.
- Produces: `export function threadTab(t: { arm: ChatArm | null; handler: "BOT" | "STAFF" }, testOn: boolean): "STAFF" | "BOT"` in `ThreadList.tsx` — `testOn ? (t.arm === "BOT" ? "BOT" : "STAFF") : t.handler`. `testOn` = any thread has a non-null `arm`.

- [ ] **Step 1: Failing tests:** rendering three threads (arm BOT, arm BOT + needsStaff, arm STAFF) — the Staff tab shows one; the Bot tab's label reads `Bot (2 · 1 need staff)`; the needs-staff row carries a tag with text `Needs staff`; with no arms, tabs follow `handler`; the stored view `"ALL"` from an older build falls back to `"STAFF"`.
- [ ] **Step 2: Run** `cd apps/web && npx vitest run --maxWorkers=2 --testTimeout=90000 test/threadListTabs.test.tsx` — FAIL.
- [ ] **Step 3: Implement** — remove the All tab (`parseView` accepts only `STAFF|BOT`); labels `t("chat.tab.staff","Staff ({{n}})")`, `t("chat.tab.bot","Bot ({{n}})")`, `t("chat.tab.botNeeds","Bot ({{n}} · {{k}} need staff)")`, tag `t("chat.needsStaff","Needs staff")` in `colorError`. Indonesian: "Staf ({{n}})", "Bot ({{n}})", "Bot ({{n}} · {{k}} perlu staf)", "Perlu staf".
- [ ] **Step 4: Run** the new test and `test/i18n.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(chat): two tabs, Staff and Bot, by A/B group; a bot chat needing a person is marked and counted`.

### Task 6: Web — a phone on every non-marketplace sale

**Files:**
- Modify: `apps/web/src/lib/tillPayments.ts` (`TillProblem`, `tillProblems`), `apps/web/src/routes/stock/StockOutPage.tsx` (~1238, where `tillProblems` is called and `NO_DEBTOR` is shown), `apps/web/src/routes/finance/EditTransactionModal.tsx` (save guard), `apps/web/src/i18n/locales/id.ts`
- Test: `apps/web/test/tillPayments.test.ts` (extend), `apps/web/test/editTransaction*.test.tsx` (extend the existing one)

**Interfaces:**
- Produces: `TillProblem` gains `"NO_PHONE"`; `tillProblems` input gains `readonly channel: string; readonly phone?: string | null;`. `export const PHONE_EXEMPT_CHANNELS = ["SHOPEE", "TOKOPEDIA", "TIKTOK"] as const;` `export function phoneOk(raw: string | null | undefined): boolean` — digits only, leading `0`→`62`, length ≥ 9.

- [ ] **Step 1: Failing tests:**
```ts
expect(tillProblems({ ...paidCash, channel: "OFFLINE", phone: null })).toContain("NO_PHONE");
expect(tillProblems({ ...paidCash, channel: "SHOPEE", phone: null })).not.toContain("NO_PHONE");
expect(tillProblems({ ...paidCash, channel: "WA", phone: "0812-3456" })).toContain("NO_PHONE"); // 8 digits
expect(tillProblems({ ...paidCash, channel: "WA", phone: "0812 3456 789" })).not.toContain("NO_PHONE");
```
plus: Edit transaction on an OFFLINE sale with the customer cleared shows the phone sentence and does not save.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.** `NO_PHONE` is pushed just before `NO_DEBTOR`; the till shows it on the customer card exactly as `NO_DEBTOR` is shown (same red state, same scroll). Copy: `t("till.noPhone","Add the customer's phone number — every sale outside Shopee, Tokopedia and TikTok needs one.")` / "Tambahkan nomor HP customer — setiap penjualan selain Shopee, Tokopedia dan TikTok wajib ada nomornya."
- [ ] **Step 4: Run** both test files, the till test file (`test/tillPage.test.tsx`, fix fixtures that finish a walk-in sale without a phone by giving them one), and `test/i18n.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(till): every sale outside the marketplaces carries a phone number`.

### Task 7: Which purchases the bot converted

**Files:**
- Modify: `apps/api/src/abReport.ts`, `apps/web/src/routes/chatbot/AbTestCard.tsx`, `id.ts`
- Test: `apps/api/test/abReport.test.ts` (extend), `apps/web/test/abTestCard.test.tsx` (extend or new)

**Interfaces:**
- Produces: `AbReport` gains `purchases: AbPurchase[]`:
```ts
export interface AbPurchase {
  code: string; at: string; total: string; platform: string;
  group: "BOT" | "STAFF" | "OVERFLOW" | "NOT_IN_TEST" | "NO_PHONE";
  daysFromFirstMessage: number | null; botReplied: boolean; handedOver: boolean;
  convertedByBot: boolean; // group BOT and within SALE_WINDOW_DAYS
}
```
Every non-BATAL order since `cfg.start`, newest first; matched with the existing `normalisePhone`.

- [ ] **Step 1: Failing tests:** a sale 3 days after a BOT-group chat's first message → `group: "BOT", convertedByBot: true, daysFromFirstMessage: 3`; a sale 20 days after → `convertedByBot: false`; a sale with no phone → `group: "NO_PHONE"`; the card renders a table with an *Export .xlsx* button (uses `lib/xlsxWrite.ts`).
- [ ] **Step 2–4:** run (FAIL) → implement → run api + web tests (PASS).
- [ ] **Step 5: Commit** `feat(ab): the purchase list — every sale since the test began, its chat's group and whether the bot converted it`.

### Task 8: Migration — the nightly report tables

**Files:**
- Create: `packages/db/prisma/migrations/20270101120000_nightly_review_report/migration.sql`
- Modify: `packages/db/prisma/schema.prisma`
- Test: `packages/db/test/invariants.test.ts` (extend with the grants)

**Interfaces (exact schema):**
```prisma
enum ReviewSeverity { BAD IMPROVE GOOD }
enum CheckVerdict { CONFIRMED REJECTED }
enum ReviewItemKind { INSIGHT GOOD WRONG PROPOSAL }
enum ProposalKind { KB RULE POS }
enum ReviewItemStatus { OPEN APPLIED REJECTED DONE }

model ChatReviewFlag { /* + */ checkedAt DateTime? checkVerdict CheckVerdict? checkReason String? }

model ChatReviewReport {
  id String @id @default(cuid())
  runId String @unique
  insights String
  wentWell String
  wentWrong String
  createdAt DateTime
  run ChatReviewRun @relation(fields: [runId], references: [id], onDelete: Restrict)
  items ChatReviewItem[]
}
model ChatReviewItem {
  id String @id @default(cuid())
  reportId String
  sortOrder Int
  kind ReviewItemKind
  proposalKind ProposalKind?
  text String
  question String?
  answer String?
  knowledgeId String?
  status ReviewItemStatus @default(OPEN)
  decidedAt DateTime?
  decidedById String?
  recurred Boolean?
  report ChatReviewReport @relation(fields: [reportId], references: [id], onDelete: Restrict)
  knowledge AgentKnowledge? @relation(fields: [knowledgeId], references: [id], onDelete: SetNull)
  decidedBy Staff? @relation("ChatReviewItemDecidedBy", fields: [decidedById], references: [id], onDelete: Restrict)
  threads ChatReviewItemThread[]
  @@index([reportId])
}
model ChatReviewItemThread {
  id String @id @default(cuid())
  itemId String
  from String
  messageId String?
  item ChatReviewItem @relation(fields: [itemId], references: [id], onDelete: Cascade)
  message WaMessage? @relation(fields: [messageId], references: [id], onDelete: Restrict)
  @@index([itemId]) @@index([from]) @@index([messageId])
}
```
Back-relations on `ChatReviewRun`, `AgentKnowledge`, `Staff`, `WaMessage`.

- [ ] **Step 1: Failing test** in `invariants.test.ts`: as `nusantara_agent`, INSERT into all three tables and UPDATE `ChatReviewFlag.checkVerdict` succeed; as `nusantara_app`, `UPDATE "ChatReviewItem" SET status='APPLIED'` succeeds and `UPDATE "ChatReviewItem" SET text='x'` is refused; neither role can DELETE.
- [ ] **Step 2: Run** `cd packages/db && <DB test command> test/invariants.test.ts` — FAIL.
- [ ] **Step 3: Write the migration** — `ALTER TYPE "ReviewSeverity" ADD VALUE 'GOOD'`, the new enums/tables/columns/FKs/indexes as above, grants: `nusantara_agent` SELECT, INSERT, UPDATE on the three tables; `nusantara_app` SELECT on them and `UPDATE ("status","decidedAt","decidedById","knowledgeId")` on `ChatReviewItem`; and `CREATE OR REPLACE FUNCTION wa_thread_delete` re-declared from its latest version (`20261118120000_chatbot_audit` or later — take the newest definition verbatim) with `DELETE FROM "ChatReviewItemThread" WHERE "from" = p_from;` added before the `WaMessage` delete. Run `npx prisma generate`. Strip any `Expense_orderId_idx` / `ManualIncome_orderId_idx` drops and the `autoReply` default line if `prisma migrate diff` emits them.
- [ ] **Step 4: Apply** to the test DB (`pnpm --filter @nusantara/db migrate` against `TEST_DATABASE_URL`) and run `invariants.test.ts` and `store.test.ts` — PASS; verify with a real query that the three tables exist (`prisma migrate status` lies here).
- [ ] **Step 5: Commit** `feat(db): nightly review report tables — report, items with proposals, the chats behind each; checker verdict on a flag; GOOD marks`.

### Task 9: Agent — Reviewer good marks, Checker, Reporter, code check (pure)

**Files:**
- Modify: `packages/agent/src/review.ts` (severity list, schema, scoring ignores GOOD)
- Create: `packages/agent/src/reviewCheck.ts`, `packages/agent/src/reviewReport.ts`
- Test: `packages/agent/test/reviewCheck.test.ts`, `packages/agent/test/reviewReport.test.ts`, extend `packages/agent/test/review.test.ts`

**Interfaces:**
- `REVIEW_SEVERITIES = ["BAD", "IMPROVE", "GOOD"] as const`; the system prompt adds: mark at most 3 replies GOOD per chat, quote them, reason in `suggestion`. Every score/count helper in `review.ts` skips GOOD.
- `reviewCheck.ts`:
  - `export interface CheckInput { lines: readonly ReviewLine[]; units: readonly ReviewUnit[]; flags: readonly { id: string; category: ReviewCategoryCode; severity: "BAD" | "IMPROVE"; quote: string; suggestion: string }[] }`
  - `export function buildCheckPrompt(input: CheckInput): { system: string; user: string }` — system tells the model its job is to find where the reviewer is WRONG; flags are referenced as `f1…fn`.
  - `export const CHECK_SCHEMA` — `{ verdicts: [{ flag: string, verdict: "CONFIRMED"|"REJECTED", reason: string }] }`.
  - `export function readCheck(text: string, ids: readonly string[]): Map<string, { verdict: "CONFIRMED" | "REJECTED"; reason: string }>` — lenient like `readReview`; a flag with no verdict is absent from the map.
  - `export function figureBackedByLookup(reply: string, shown: readonly { price?: string | null }[]): boolean` — true when the reply names at least one money figure and every one equals a `price` in `shown` (compare as whole rupiah; reuse the money reader `checkReply` uses in `policy.ts`).
- `reviewReport.ts`:
  - `export interface ReportInput { flags: readonly { from: string; messageId: string | null; category: string; severity: string; quote: string; suggestion: string }[]; knowledge: readonly { handle: string; question: string; answer: string }[]; earlierItems: readonly { id: string; kind: "KB" | "RULE" | "POS"; text: string }[] }`
  - `export function buildReportPrompt(input: ReportInput): { system: string; user: string }` — chats referenced as `c1…cn` (never the phone in the prompt), knowledge as `K1…`.
  - `export const REPORT_SCHEMA` — `{ insights, wentWell, wentWrong: string, items: [{ kind, proposalKind?, text, question?, answer?, knowledge?: "K7", chats: ["c3"] }], recurred: [{ item: string, recurred: boolean }] }`.
  - `export function readReport(text: string, chats: ReadonlyMap<string, { from: string; messageId: string | null }>, knowledge: ReadonlyMap<string, string>): ParsedReport | null` where `ParsedReport = { insights: string; wentWell: string; wentWrong: string; items: { kind: ReviewItemKind; proposalKind: ProposalKind | null; text: string; question: string | null; answer: string | null; knowledgeId: string | null; threads: { from: string; messageId: string | null }[] }[]; recurred: { itemId: string; recurred: boolean }[] }`. A KB item without both `question` and `answer` is dropped; a chat handle not in the map is dropped.

- [ ] **Step 1: Failing tests:** `readCheck` reads a fenced answer; `figureBackedByLookup("Air M1 8/128 8,3jt kak", [{price:"Rp 8.300.000"}])` is true and with `7,8jt` false, and false for a reply with no figure; `readReport` maps `c2`→ its phone and `K7` → its knowledge id, drops a KB item with no answer; review scoring with a GOOD flag counts the window as clean; `buildReportPrompt` output contains no phone number from the input.
- [ ] **Step 2–4:** run (FAIL) → implement → run `packages/agent` tests (PASS), `pnpm build`.
- [ ] **Step 5: Commit** `feat(agent): the checker and reporter prompts, good marks, and the code check on a flagged price`.

### Task 10: Worker — the 19:00 review with checker and reporter

**Files:**
- Modify: `apps/worker/src/reviewPass.ts`
- Test: `apps/worker/test/reviewPass.test.ts` (extend; it already fakes the client)

**Interfaces:**
- Consumes: Tasks 8–9.
- Produces: `REVIEW_WINDOW = { startHour: 19, endHour: 5 }`; `inReviewWindow(d)` = `h >= 19 || h < 5`; `nightStart(d)` = the latest 19:00 WIB at or before `d`; `export const REVIEW_PAUSE_MS = 10 * 60_000`.

Behaviour:
- Remove the global busy give-up: `candidates` skips a `from` that has a BARU line or an unexpired lease (the chat comes back on a later tick).
- A 429/overload after the first call sets a per-run `pausedUntil = now + REVIEW_PAUSE_MS` (process map, like `busySince`) and returns `"paused"`; a refused token on the first call still FAILS the run.
- After the Reviewer's answer for a chat, if it has BAD/IMPROVE flags: code check first (`figureBackedByLookup` on the flagged bot reply vs that row's `entities.units`; backed → REJECTED, reason "The figure was the POS price shown at the time."), then one Checker call for the rest; write `checkVerdict`/`checkReason`/`checkedAt` in the same transaction as the flags. A Checker answer that cannot be read leaves flags unchecked (counted as confirmed in the report, logged).
- When no candidates remain (or the cap is hit): if the run has no `ChatReviewReport`, make the Reporter call over this run's confirmed flags + GOOD marks (+ the knowledge base with handles, + items APPLIED with `proposalKind` KB or DONE from earlier reports that have `recurred` null) and write report + items + item threads + `recurred` updates in one transaction; only then `finish(… "DONE")`. A 429 on the Reporter → paused, retried next tick. A night with zero chats reviewed writes no report.

- [ ] **Step 1: Failing tests** (fake client scripted per call):
  - `it("starts at 19:00 WIB and not at 18:59")`.
  - `it("skips a chat with a waiting line and reviews it on a later tick, without stopping the run")`.
  - `it("pauses on a 429 and carries on after ten minutes")`.
  - `it("marks a flagged price shown by the POS lookup as rejected without asking the checker")` — the fake client is called once (reviewer only).
  - `it("stores the checker's verdicts")`.
  - `it("writes the report before finishing, with items linked to their chats")`.
  - `it("retries the report after a 429 instead of finishing without one")`.
- [ ] **Step 2–4:** run (FAIL) → implement → run the worker suite (PASS).
- [ ] **Step 5: Commit** `feat(review): the 19:00 review — live chats first, a checker on every flag, and a nightly report with proposals`.

### Task 11: API — the report and decisions on proposals

**Files:**
- Modify: `apps/api/src/routes/audit.ts`
- Test: `apps/api/test/auditReport.test.ts` (new, DB test; use `requireAuditor` as the other audit tests do)

**Interfaces:**
- `GET /api/audit/report?runId=` (default: the latest run with a report) → `{ runId, startedAt, model, insights, wentWell, wentWrong, items: [{ id, kind, proposalKind, text, question, answer, knowledgeId, status, decidedAt, decidedBy, recurred, chats: [{ phone, messageId }] }], runs: [{ runId, startedAt }] }` (last 30 reports for a picker).
- `POST /api/audit/items/:id/apply` — PROPOSAL only, status OPEN only. KB: in one transaction update `AgentKnowledge` (`knowledgeId` set) or create it (`question`/`answer`, `active: true`, `createdById` = staff), call `recordStoreChanges(tx, store, [["knowledge", id]])`, set item `APPLIED` + `knowledgeId`, write an `AuditLog` row (entity `AgentKnowledge`, CREATE/UPDATE, before/after). RULE/POS: status `APPLIED`, AuditLog entity `ChatReviewItem`.
- `POST /api/audit/items/:id/reject` (OPEN → REJECTED) and `POST /api/audit/items/:id/done` (RULE/POS APPLIED → DONE). 409 on a wrong state.

- [ ] **Step 1: Failing tests:** applying a KB item with `knowledgeId` updates that row's answer and leaves the knowledge count unchanged; one without creates a row; applying twice → 409; reject; done only from APPLIED; a non-auditor gets 403.
- [ ] **Step 2–4:** run (FAIL) → implement → run api suite (PASS).
- [ ] **Step 5: Commit** `feat(audit): the nightly report API — read it, apply or reject a proposal, mark a fix done`.

### Task 12: Web — the report on /audit

**Files:**
- Modify: `apps/web/src/routes/audit/AuditPage.tsx`, its API client in `apps/web/src/lib/` (where `/api/audit/replies` is fetched), `id.ts`
- Test: `apps/web/test/auditReport.test.tsx` (new)

**Interfaces:**
- Consumes: Task 11.

Layout: above the existing table, a *Night of {date}* heading with a run picker, then four sections — **Insights**, **Went well**, **Went wrong**, **Proposed for tomorrow**. Every line lists its chats as phone links to `/chat?phone=<phone>` (open in the same tab). A proposal row shows its kind tag (Knowledge base / Rule / POS data), for KB the question and answer, and *Apply* / *Reject*; an applied RULE/POS shows *Mark done*; `recurred` shows "Came back" (red) or "Did not come back" (green).

- [ ] **Step 1: Failing tests:** renders the four sections from a mocked response; a phone link has `href="/chat?phone=6281…"`; *Apply* posts to `/api/audit/items/:id/apply` and the row then reads Applied; *Mark done* only on an applied RULE.
- [ ] **Step 2–4:** run (FAIL) → implement (copy with Indonesian: "Wawasan", "Yang sudah bagus", "Yang salah", "Usulan untuk besok", "Terapkan", "Tolak", "Tandai selesai", "Muncul lagi", "Tidak muncul lagi") → run the test and `test/i18n.test.ts` (PASS).
- [ ] **Step 5: Commit** `feat(audit): the nightly report on /audit — insights, good, wrong and proposals with the chats behind each`.

### Task 13: Docs, full checks, release prep

**Files:**
- Modify: `CLAUDE.md` (one entry, "A/B ready and the 7 PM review — 2027-01-01", before "⚠️ **The web suite needs room.**": the bot-group override and grace, two tabs, `NO_PHONE`, the purchase list, the three review roles, the window and pause, the tables and grants, that only Haiku 4.5 runs on the shop's token)

- [ ] **Step 1:** `pnpm -r typecheck`, `npx prettier --check` on touched packages, lint.
- [ ] **Step 2:** domain coverage 100%; agent, worker, api, db suites with the DB command; web suite with `--maxWorkers=2`.
- [ ] **Step 3: Commit** the CLAUDE.md entry; push the branch; confirm CI green (`gh run list --branch michellawidatech/chatbot-ab-test`).
- [ ] **Step 4:** report to the user; tagging and starting the test are the user's call.
