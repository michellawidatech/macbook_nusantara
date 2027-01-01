# A/B test readiness and the 7 PM nightly review — design

Date: 2027-01-01. Branch: `michellawidatech/chatbot-ab-test` (PR #35, live as
`v2026.12.30`). Owner decisions taken in chat the same day are quoted.

## Why

The owner wants to know whether the chatbot sells. The A/B split (25% of new
WhatsApp chats, at most 10 a day) has been live and unstarted since
2026-12-28. Before starting it the owner asked for four things: a baseline
snapshot (done, see "Baseline"), a clean split with two tabs, a phone number on
every purchase so a sale can be traced to its chat, and a nightly review at
7 PM by several agents that lists insights with the phone numbers to check.

Success: after ~2–4 weeks the Evaluation card can say, with the purchases
behind it, whether bot-group chats buy more or less than staff-group chats —
and each morning /audit shows what the bot did well, did wrong, and what is
proposed to change, each item traceable to a real chat.

## Goals

1. **Bot group is the bot's.** A chat the test puts in the BOT group is
   answered by the bot for the whole conversation and escalates to a person
   only when it must. STAFF and OVERFLOW chats are never answered by the bot
   (already true).
2. **Two tabs in /chat: Staff and Bot.**
3. **Every non-marketplace sale carries a phone number**, and each purchase is
   listed with whether a bot-group chat preceded it.
4. **A 7 PM nightly review** with independent agents, producing insights,
   good, wrong and proposed changes, shown on /audit with phone numbers.

## Non-goals

- Customer media (reply context, images, voice notes, calls) — a separate
  project, designed next.
- Instagram in the test (it stays excluded; Instagram gives no phone number to
  match a sale against).
- Changing anything for chats outside the test: the 16 Dec switch-off stays.

## Anti-goals

- A bot-group chat that silently stops being answered (what would happen
  today — see "The switch-off").
- A correction reaching customers overnight without a person approving it.
- Sales with a made-up phone number to get past the till.

## Constraints found

- **The switch-off (found 2027-01-01).** On prod every `WaThreadMemory` row
  has `autoReply = false` (1,060 set on 16 Dec with no staff name, 160 by
  staff), and the column's DEFAULT was changed to `false` by hand — the schema
  still says `dbgenerated("true")`. A new chat gets one automatic reply before
  its memory row exists, then the draft pass's `autoReply = false` filter
  drops it. A bot-group chat would therefore get one reply and stop.
- **Only Claude Haiku 4.5 answers on the shop's Anthropic login** (checked
  2027-01-01: Haiku 5.5, Sonnet 5.5, Opus 4.5 and 5.6 are 429; Sonnet 4.5 is
  404). "Different agents" must work on one model; a Console API key would let
  the checker run on a stronger model.
- The worker role `nusantara_agent` writes the review tables; the API role
  `nusantara_app` may only dismiss flags. Applying a proposal is a staff
  action, so it goes through the API.
- The shop is open until 20:00. A 7 PM run shares the token's rate limit with
  the live bot for an hour.

## Approaches considered

**Bot-group answering**
- A. *Restore the default to `true` in the database.* Reverses the owner's 16
  Dec switch-off for every new chat, not just the test's. Rejected.
- B. *(chosen)* **The BOT group overrides the default, not a person.** In the
  draft pass a bot-group chat is a candidate unless staff switched it off
  themselves (`autoReply = false` AND `autoReplyById` set). Everything else
  keeps today's behaviour. No migration.

**Nightly review**
- A. *Keep one reviewer, move it to 19:00.* Simple, but the owner asked for
  self-checking to reduce bias.
- B. *(chosen)* **Three roles in sequence, each with a fresh context:**
  Reviewer → Checker → Reporter, plus code checks. Works on one model; the
  checker's model is a setting so a stronger one can be used when available.
- C. *Several reviewers voting.* Triples the calls on a rate-limited token for
  little gain over a checker. Rejected.

**Proposed changes** (owner: *"Proposed, you approve"*) — stored as rows
staff approve on /audit; approval applies what can be applied by data (a
knowledge-base answer) and records the rest as a note for the developer.

## The design

### 1. Bot group answered in full (owner: *"No limit in bot group"*)

- `draftCandidates` (apps/worker draft.ts): the `autoReply = false` exclusion
  does not apply to a BOT-group number unless `autoReplyById IS NOT NULL`.
  The BOT-group numbers come from `loadAbState` (packages/agent abTest.ts),
  the same derivation that already yields `abStaffThreads`.
- `handOverAtLimit` is skipped for BOT-group numbers. Every other hand-over
  rule (`routeMessage`, refused drafts, a colleague typing in the last 15
  minutes, tasks) is unchanged — the bot still escalates.
- `chatHandler` (packages/domain) gains the arm as a fact: a BOT-arm chat is
  never `LIMIT`, and `BOT_OFF` reads only an explicit staff switch-off.
- The escalation to Ko Ersen (10 minutes) already ignores STAFF-group chats;
  it keeps applying to bot-group chats that were handed over.
- *(builder's call, confirmed in the doc)* **After the test is stopped** the
  override keeps applying to a bot-group number until 14 days after its first
  message — its conversion window — then ends. A chat halfway through must
  not go silent; the 16 Dec switch-off must not stay overridden for ever.

### 2. Two tabs (owner: *"Stay in Bot tab, marked"*)

- /chat's list becomes **Staff** and **Bot** (the *All* tab goes). While a
  test runs, a thread is in Bot if its number is in the BOT group, else
  Staff. With no test running, the tabs fall back to today's `chatHandler`
  reading, so the screen still works after the test ends.
- A bot-group chat that needs a person (a PERLU_STAF row, an open task, or a
  hand-over) stays in Bot with a red **Needs staff** tag; the Bot tab's label
  carries that count: "Bot (12 · 2 need staff)". The nav badge and the
  WhatsApp staff alerts already count it.
- `GET /api/inbox` carries `arm` per thread (BOT | STAFF | OVERFLOW | null).

### 3. A phone on every purchase (owner: *"All except marketplaces"*)

- `tillProblems` (apps/web lib) gains `NO_PHONE`: channel OFFLINE, WA, IG or
  LAINNYA and no customer phone → the customer card goes red with the
  sentence, *Pay & finish* scrolls to it. Shopee, Tokopedia and TikTok are
  exempt. A customer with a name but no phone must get a phone added.
- Edit transaction refuses saving a non-marketplace sale without a phone (the
  same rule, second door).
- The phone must be at least 9 digits after normalising (`0…` → `62…`); no
  further validation — staff know their customer.

### 4. Which purchases the bot converted

- `apps/api/src/abReport.ts` already matches purchases to chats by phone
  within 14 days. It gains a **purchase list**: every sale since the test
  started, with order code, date, total, channel, the matched chat's group
  (Bot / Staff / Overflow / not in test / no phone), days from first message
  to purchase, whether the bot replied, whether it was handed over.
- **Converted by the bot** = a BOT-group chat whose number bought within 14
  days of its first message. Shown on the Evaluation A/B card as a table under
  the group figures, exportable to .xlsx.

### 5. The 7 PM nightly review

**When.** `REVIEW_WINDOW` moves to start 19:00 WIB and runs until done or
05:00. It reads the bot replies it has not reviewed yet (the existing
`reviewedTo` cursor), so a *Run now* earlier in the day is not read twice.
*Run now* still works any hour and writes its own report (one report per run).

**Live customers come first** *(builder's call — the shop is open until
20:00)*: the review skips a chat while one of its lines is waiting or leased
and comes back to it later in the night, instead of giving up after ten busy
minutes as it does today. A 429 pauses the review for 10 minutes and retries
rather than ending the night; the review makes at most one call at a time.

**Roles** (packages/agent review.ts gains two prompts; each call sees only
what it is given):
1. **Reviewer** — as today: flags bot replies (`ReviewCategory`, BAD/IMPROVE,
   quote, what it should have said). Also marks replies that were **good**,
   with a one-line reason, stored as a flag of severity `GOOD` that no count,
   no checker and no *Needs attention* list reads.
2. **Checker** — a second call per flagged chat, given the chat, the shelf
   facts and the Reviewer's flags but told to find where the Reviewer is
   wrong. Each flag comes back CONFIRMED or REJECTED with a reason. Only
   confirmed flags count. Code checks run alongside: a flag claiming a wrong
   price or stock is checked by code against **what the bot's own lookup
   returned in that turn** — the units saved on the answered row
   (`WaMessage.entities.units`, with the price shown), not the shelf at 19:00
   — a unit correctly called available at 10:00 may be sold by the evening.
   Where the turn has no recorded lookup, the Checker's verdict stands.
3. **Reporter** — one call at the end of the night over the confirmed flags
   and the good marks: writes the **daily insights** (themes with counts),
   **what went well**, **what went wrong**, and **proposed changes for
   tomorrow**. Every item names the chats it rests on.

**Proposed changes.** Each is one of:
- *Knowledge-base answer* — a new or changed Q&A (question + answer text).
- *Rule note* — a behaviour change the code must make (e.g. "answer the price
  before asking the need").
- *POS data* — a record looks wrong (e.g. Air M1 8/128 priced 8,3jt while
  staff quote 7,8jt).
On /audit each has **Apply** / **Reject**. Applying a KB answer writes it to
`AgentKnowledge` (the same write as the Knowledge import, audited). The
Reporter is given the knowledge base with its K handles, so a change to an
existing answer names it and is stored with `knowledgeId`; applying updates
that row rather than adding a near-duplicate. Applying
a rule note or POS item marks it accepted and lists it under *To do* for the
developer or staff — nothing in code changes by itself. The next night's
Reporter is given the items applied or done so far and says, for each,
whether the same problem recurred (`recurred`). A KB item counts from when it
was applied; a rule note or POS item only from when it is marked **Done**
(the developer shipped it, or staff fixed the record) — counting from
approval would report nearly every rule note as recurring.

**/audit.** A new top section per night: *Insights*, *Went well*, *Went
wrong*, *Proposed for tomorrow*, each line with its chats as phone numbers
that open `/chat?phone=…`. The existing per-reply table stays below.

### 6. Schema (needs owner approval — nothing is added without it)

Migration `20270101120000_nightly_review_report`, additive:
- `ChatReviewReport` — one per run (a night's run, or a *Run now*): `runId` FK (unique), `insights`,
  `wentWell`, `wentWrong` (text), `createdAt`.
- `ChatReviewItem` — a line of a report: `reportId` FK, `kind`
  (INSIGHT | GOOD | WRONG | PROPOSAL), `proposalKind` (KB | RULE | POS, null
  unless PROPOSAL), `text`, `question`/`answer` (KB only), `status`
  (OPEN | APPLIED | REJECTED | DONE), `decidedAt`, `decidedById` FK Staff,
  `knowledgeId` FK AgentKnowledge (nullable, SET NULL), `recurred` boolean
  (filled next night).
- `ChatReviewItemThread` — join: `itemId` FK, `from` (the chat's number),
  `messageId` FK WaMessage RESTRICT.
- `ChatReviewFlag` gains `checkedAt`, `checkVerdict` (CONFIRMED | REJECTED),
  `checkReason`; `ReviewSeverity` gains `GOOD`.
- Grants: `nusantara_agent` INSERT/SELECT/UPDATE on all of it;
  `nusantara_app` SELECT, and UPDATE of `status`, `decidedAt`, `decidedById`
  only. `wa_thread_delete` removes a deleted conversation's join rows.
No JSON columns.

### Baseline (done 2027-01-01)

Full copy `~/snapshots/baseline-before-ab-2027-01-01.dump` on the Mac mini;
summary `.context/Chatbot baseline before AB test 2027-01-01.xlsx` (per chat,
daily messages/chats/orders, hand-overs, flags, cost, tasks, settings).

### Release order

1. Sections 1–4 and the migration's review tables, one release; start the
   test only after it is live and a test chat in the BOT group has been
   answered end to end.
2. Section 5 can ship in the same release or the next; the first 7 PM run
   is checked by hand before it is trusted.

## Left to the builder

Prompt wording for Checker and Reporter; the exact /audit layout within the
sections above; how the Reporter batches a night with many chats; test
fixtures.
