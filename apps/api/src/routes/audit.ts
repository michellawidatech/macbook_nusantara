/**
 * /api/audit — the chatbot audit's dashboard (2026-11-18,
 * docs/superpowers/specs/2026-11-18-chatbot-audit-design.md). Widatech only:
 * every route is behind `requireAuditor` (Staff.canViewAudit).
 *
 * A reader of what the worker's nightly review wrote, with four writes: a
 * proposal of the night's report can be applied, rejected or marked done
 * (2027-01-01 — the app role holds UPDATE on the decision columns of
 * "ChatReviewItem" alone; applying a knowledge answer writes
 * "AgentKnowledge"), a flag
 * can be dismissed (and un-dismissed) — the app role holds UPDATE on those
 * two columns of "ChatReviewFlag" and nothing else — and the reviewer's
 * model can be picked (2026-11-20, `AppSetting chatbot.reviewModel`, read by
 * the worker at the start of each run) — and the review can be asked to
 * run now (`chatbot.reviewRequest`, the button form of `ops/run
 * chat-review`; the worker picks it up on its next tick).
 *
 * A flag is a FAULT only when it is BAD or IMPROVE and the checker did not
 * reject it: a GOOD mark is praise, and an unchecked flag counts. Nothing
 * here counts a flag any other way.
 */

import { Router, type RequestHandler } from "express";
import { z } from "zod";
import {
  CHATBOT_STORE,
  recordStoreChanges,
  type Prisma,
  type PrismaClient,
} from "@nusantara/db";
import {
  REVIEW_MODEL,
  REVIEW_MODELS,
  REVIEW_MODEL_SETTING_KEY,
  REVIEW_REQUEST_MAX_DAYS,
  REVIEW_REQUEST_SETTING_KEY,
  formatReviewRequest,
  hasMaskedNumber,
  loadReviewModel,
  pendingReviewRequest,
  reviewScore,
  loadTesters,
  reviewModelOf,
} from "@nusantara/agent";
import { ApiError, notFound } from "../errors.js";
import { storeOfRequest } from "../auth/middleware.js";

const CATEGORIES = [
  "WRONG_FACT",
  "UNANSWERED",
  "HANDOVER",
  "RULE_BROKEN",
  "TONE",
  "MISSED_SALE",
  "OTHER",
] as const;
const SEVERITIES = ["BAD", "IMPROVE"] as const;

const csv = <T extends string>(values: readonly [T, ...T[]]) =>
  z
    .string()
    .optional()
    .transform((v) =>
      v
        ? v
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : [],
    )
    .pipe(z.array(z.enum(values)));

const flagQuery = z.object({
  category: csv(CATEGORIES),
  severity: csv(SEVERITIES),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  dismissed: z.enum(["all", "yes", "no"]).default("all"),
  thread: z.string().trim().max(64).optional(),
  cursor: z.string().trim().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
});

const idParam = z.object({ id: z.string().min(1).max(64) });

/** The checker did not reject it: unchecked counts as confirmed. */
const NOT_REJECTED = {
  OR: [{ checkVerdict: null }, { checkVerdict: "CONFIRMED" }],
} satisfies Prisma.ChatReviewFlagWhereInput;
const FAULT = {
  severity: { in: [...SEVERITIES] },
  ...NOT_REJECTED,
} satisfies Prisma.ChatReviewFlagWhereInput;

const reportQuery = z.object({ runId: z.string().min(1).max(64).optional() });

const ITEM_INCLUDE = {
  decidedBy: { select: { name: true } },
  threads: { select: { from: true, messageId: true }, orderBy: { id: "asc" } },
} satisfies Prisma.ChatReviewItemInclude;

const itemOut = (
  i: Prisma.ChatReviewItemGetPayload<{ include: typeof ITEM_INCLUDE }>,
) => ({
  id: i.id,
  kind: i.kind,
  proposalKind: i.proposalKind,
  text: i.text,
  question: i.question,
  answer: i.answer,
  knowledgeId: i.knowledgeId,
  status: i.status,
  decidedAt: i.decidedAt,
  decidedBy: i.decidedBy?.name ?? null,
  recurred: i.recurred,
  chats: i.threads.map((t) => ({ phone: t.from, messageId: t.messageId })),
});

const bad = (message: string) => new ApiError(400, "VALIDASI", message);
const decided = () =>
  new ApiError(409, "KONFLIK", "Usulan ini tidak bisa diubah dari statusnya.");
/**
 * The reporter saw phone-shaped numbers (a bank account among them) only as
 * `[number]`, so an answer it proposes may hold the placeholder — and the
 * template bot sends an approved answer word for word. Such a proposal is
 * rejected or rewritten in the Knowledge Base, never applied as it stands.
 */
const masked = () =>
  new ApiError(
    409,
    "KONFLIK",
    "Jawaban ini berisi [number] — tulis nomornya di Knowledge Base, jangan diterapkan apa adanya.",
  );

/** A run as the dashboard reads it — money as a string, never a number. */
const runOut = (r: {
  id: string;
  startedAt: Date;
  finishedAt: Date | null;
  model: string;
  status: string;
  reason: string | null;
  chats: number;
  flags: number;
  inputTokens: number;
  outputTokens: number;
  costMicros: bigint;
}) => ({ ...r, costMicros: r.costMicros.toString() });

export function auditRouter(deps: {
  readonly db: PrismaClient;
  readonly requireAuditor: RequestHandler;
}): Router {
  const { db } = deps;
  const router = Router();
  router.use(deps.requireAuditor);

  // The last 30 nights, newest first, with each night's flags by category and
  // severity for the trend.
  router.get("/runs", async (_req, res, next) => {
    try {
      const since = new Date(Date.now() - 31 * 86_400_000);
      const runs = await db.chatReviewRun.findMany({
        where: { startedAt: { gte: since } },
        orderBy: { startedAt: "desc" },
        take: 60,
      });
      const counts = runs.length
        ? await db.chatReviewFlag.groupBy({
            by: ["threadId", "category", "severity"],
            where: {
              thread: { runId: { in: runs.map((r) => r.id) } },
              ...FAULT,
            },
            _count: { _all: true },
          })
        : [];
      const threads = counts.length
        ? await db.chatReviewThread.findMany({
            where: { id: { in: [...new Set(counts.map((c) => c.threadId))] } },
            select: { id: true, runId: true },
          })
        : [];
      const runOf = new Map(threads.map((t) => [t.id, t.runId]));
      const byRun = new Map<string, Record<string, number>>();
      const badChats = new Map<string, Set<string>>();
      for (const c of counts) {
        const runId = runOf.get(c.threadId)!;
        const m = byRun.get(runId) ?? {};
        m[c.category] = (m[c.category] ?? 0) + c._count._all;
        m[c.severity] = (m[c.severity] ?? 0) + c._count._all;
        byRun.set(runId, m);
        if (c.severity === "BAD") {
          const s = badChats.get(runId) ?? new Set<string>();
          s.add(c.threadId);
          badChats.set(runId, s);
        }
      }
      res.json({
        runs: runs.map((r) => ({
          ...runOut(r),
          byCategory: byRun.get(r.id) ?? {},
          chatsWithBad: badChats.get(r.id)?.size ?? 0,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get("/flags", async (req, res, next) => {
    try {
      const q = flagQuery.safeParse(req.query);
      if (!q.success) return next(bad("Filter tidak valid."));
      const f = q.data;
      const where: Prisma.ChatReviewFlagWhereInput = {
        ...(f.category.length ? { category: { in: f.category } } : {}),
        // Praise is never listed; a rejected flag is, with why.
        severity: { in: f.severity.length ? f.severity : [...SEVERITIES] },
        ...(f.from || f.to
          ? {
              createdAt: {
                ...(f.from ? { gte: f.from } : {}),
                ...(f.to ? { lte: f.to } : {}),
              },
            }
          : {}),
        ...(f.dismissed === "yes"
          ? { dismissedAt: { not: null } }
          : f.dismissed === "no"
            ? { dismissedAt: null }
            : {}),
        ...(f.thread ? { threadId: f.thread } : {}),
      };
      const rows = await db.chatReviewFlag.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: f.limit + 1,
        ...(f.cursor ? { cursor: { id: f.cursor }, skip: 1 } : {}),
        include: {
          thread: {
            select: {
              id: true,
              from: true,
              reviewedFrom: true,
              reviewedTo: true,
            },
          },
          dismissedBy: { select: { name: true } },
        },
      });
      const testers = new Set(
        await loadTesters(db).catch(() => [] as string[]),
      );
      const more = rows.length > f.limit;
      const page = rows.slice(0, f.limit);
      res.json({
        flags: page.map((r) => ({
          id: r.id,
          threadId: r.threadId,
          from: r.thread.from,
          tester: testers.has(r.thread.from),
          messageId: r.messageId,
          category: r.category,
          severity: r.severity,
          quote: r.quote,
          suggestion: r.suggestion,
          checkVerdict: r.checkVerdict,
          checkReason: r.checkReason,
          createdAt: r.createdAt,
          dismissedAt: r.dismissedAt,
          dismissedBy: r.dismissedBy?.name ?? null,
        })),
        nextCursor: more ? page[page.length - 1]!.id : null,
      });
    } catch (err) {
      next(err);
    }
  });

  /*
   * Every reply the bot sent, with the customer's words it answered and the
   * reviewer's verdict (owner, 2026-12-02: *"I only need to see the table of
   * all the chat from users, responses from AI to the respective chat, the AI
   * verdict if it's good or can be improved or bad"*). Nothing new is stored:
   * a reply the reviewer flagged is BAD or IMPROVE, one inside a window it
   * read with no flag is GOOD, and one it has not read yet is PENDING.
   * Dismissed flags do not count — dismissing one says the reply was fine.
   */
  router.get("/replies", async (req, res, next) => {
    try {
      const q = z
        .object({ days: z.coerce.number().int().min(1).max(30).default(7) })
        .safeParse(req.query);
      if (!q.success) return next(bad("Filter tidak valid."));
      const since = new Date(Date.now() - q.data.days * 86_400_000);
      const lines = await db.waMessage.findMany({
        where: { direction: "IN", answeredAt: { gte: since } },
        orderBy: [{ answeredAt: "desc" }, { ts: "asc" }, { id: "asc" }],
        take: 6000,
        select: {
          id: true,
          from: true,
          ts: true,
          text: true,
          msgType: true,
          replyText: true,
          answeredAt: true,
          answeredByAgent: true,
        },
      });
      // One reply answers a whole burst: its lines share one answeredAt.
      interface Burst {
        key: string;
        from: string;
        at: Date;
        ids: string[];
        customer: string[];
        reply: string | null;
        bot: boolean;
      }
      const bursts = new Map<string, Burst>();
      for (const l of lines) {
        const at = l.answeredAt!;
        const key = `${l.from}|${at.toISOString()}`;
        let b = bursts.get(key);
        if (!b) {
          b = {
            key,
            from: l.from,
            at,
            ids: [],
            customer: [],
            reply: null,
            bot: false,
          };
          bursts.set(key, b);
        }
        b.ids.push(l.id);
        b.customer.push(l.text?.trim() || `[${l.msgType}]`);
        if (l.replyText?.trim()) {
          b.reply = l.replyText;
          b.bot = l.answeredByAgent;
        }
      }
      const botBursts = [...bursts.values()].filter(
        (b) => b.reply !== null && b.bot,
      );
      const froms = [...new Set(botBursts.map((b) => b.from))];
      const windows = froms.length
        ? await db.chatReviewThread.findMany({
            where: { from: { in: froms }, reviewedTo: { gte: since } },
            select: {
              id: true,
              from: true,
              reviewedFrom: true,
              reviewedTo: true,
              flags: {
                where: { dismissedAt: null, ...FAULT },
                select: {
                  id: true,
                  messageId: true,
                  category: true,
                  severity: true,
                  quote: true,
                  suggestion: true,
                },
              },
            },
            orderBy: { reviewedTo: "asc" },
          })
        : [];
      const byLine = new Map<string, Burst>();
      for (const b of botBursts) for (const id of b.ids) byLine.set(id, b);
      type Flag = (typeof windows)[number]["flags"][number];
      const flagsOf = new Map<string, Flag[]>();
      const threadOf = new Map<string, string>();
      for (const w of windows) {
        const inside = botBursts.filter(
          (b) =>
            b.from === w.from && b.at >= w.reviewedFrom && b.at <= w.reviewedTo,
        );
        for (const b of inside) threadOf.set(b.key, w.id);
        for (const f of w.flags) {
          // A flag naming no line is about the window: the last reply in it.
          const b =
            (f.messageId ? byLine.get(f.messageId) : undefined) ??
            inside.reduce<Burst | undefined>(
              (last, x) => (!last || x.at > last.at ? x : last),
              undefined,
            );
          if (!b) continue;
          flagsOf.set(b.key, [...(flagsOf.get(b.key) ?? []), f]);
          threadOf.set(b.key, w.id);
        }
      }
      const testers = new Set(
        await loadTesters(db).catch(() => [] as string[]),
      );
      res.json({
        replies: botBursts.map((b) => {
          const flags = flagsOf.get(b.key) ?? [];
          const verdict = flags.some((f) => f.severity === "BAD")
            ? "BAD"
            : flags.length > 0
              ? "IMPROVE"
              : threadOf.has(b.key)
                ? "GOOD"
                : "PENDING";
          return {
            key: b.key,
            from: b.from,
            tester: testers.has(b.from),
            at: b.at,
            customer: b.customer.join("\n"),
            reply: b.reply,
            verdict,
            threadId: threadOf.get(b.key) ?? null,
            messageId: b.ids[b.ids.length - 1]!,
            flags: flags.map((f) => ({
              id: f.id,
              category: f.category,
              severity: f.severity,
              quote: f.quote,
              suggestion: f.suggestion,
            })),
          };
        }),
      });
    } catch (err) {
      next(err);
    }
  });

  // The chat window a review read, line by line, with its flags.
  router.get("/threads/:id", async (req, res, next) => {
    try {
      const p = idParam.safeParse(req.params);
      if (!p.success) return next(bad("Id tidak valid."));
      const t = await db.chatReviewThread.findUnique({
        where: { id: p.data.id },
        include: {
          flags: {
            where: { severity: { in: [...SEVERITIES] } },
            orderBy: { createdAt: "asc" },
          },
        },
      });
      if (!t) return next(notFound("Percakapan"));
      const rows = await db.waMessage.findMany({
        where: {
          from: t.from,
          direction: "IN",
          answeredAt: { gte: t.reviewedFrom, lte: t.reviewedTo },
        },
        orderBy: [{ answeredAt: "asc" }, { ts: "asc" }, { id: "asc" }],
        take: 400,
        select: {
          id: true,
          ts: true,
          text: true,
          msgType: true,
          replyText: true,
          answeredAt: true,
          answeredByAgent: true,
        },
      });
      res.json({
        thread: {
          id: t.id,
          from: t.from,
          reviewedFrom: t.reviewedFrom,
          reviewedTo: t.reviewedTo,
        },
        lines: rows.flatMap((r) => [
          {
            messageId: r.id,
            at: r.ts,
            who: "customer" as const,
            text: r.text?.trim() || `[${r.msgType}]`,
          },
          ...(r.replyText?.trim()
            ? [
                {
                  messageId: r.id,
                  at: r.answeredAt ?? r.ts,
                  who: r.answeredByAgent
                    ? ("bot" as const)
                    : ("staff" as const),
                  text: r.replyText,
                },
              ]
            : []),
        ]),
        flags: t.flags.map((f) => ({
          id: f.id,
          messageId: f.messageId,
          category: f.category,
          severity: f.severity,
          quote: f.quote,
          suggestion: f.suggestion,
          checkVerdict: f.checkVerdict,
          checkReason: f.checkReason,
          dismissedAt: f.dismissedAt,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  const setDismissed =
    (dismiss: boolean): RequestHandler =>
    async (req, res, next) => {
      try {
        const p = idParam.safeParse(req.params);
        if (!p.success) return next(bad("Id tidak valid."));
        const found = await db.chatReviewFlag.findUnique({
          where: { id: p.data.id },
          select: { id: true },
        });
        if (!found) return next(notFound("Catatan"));
        const flag = await db.chatReviewFlag.update({
          where: { id: p.data.id },
          data: dismiss
            ? { dismissedAt: new Date(), dismissedById: req.staff!.id }
            : { dismissedAt: null, dismissedById: null },
          select: { id: true, dismissedAt: true },
        });
        res.json({ flag });
      } catch (err) {
        next(err);
      }
    };
  router.post("/flags/:id/dismiss", setDismissed(true));
  router.post("/flags/:id/undismiss", setDismissed(false));

  // GET /api/audit/report?runId= — one night's report, the latest by
  // default, and the nights there are to pick from.
  router.get("/report", async (req, res, next) => {
    try {
      const q = reportQuery.safeParse(req.query);
      if (!q.success) throw bad("Id tidak valid.");
      const reports = await db.chatReviewReport.findMany({
        orderBy: { run: { startedAt: "desc" } },
        take: 30,
        select: { runId: true, run: { select: { startedAt: true } } },
      });
      const runs = reports.map((r) => ({
        runId: r.runId,
        startedAt: r.run.startedAt,
      }));
      const runId = q.data.runId ?? runs[0]?.runId;
      const report = runId
        ? await db.chatReviewReport.findUnique({
            where: { runId },
            include: {
              run: { select: { startedAt: true, model: true } },
              items: {
                orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
                include: ITEM_INCLUDE,
              },
            },
          })
        : null;
      if (q.data.runId && !report) throw notFound("Laporan");
      res.json({
        runId: report?.runId ?? null,
        startedAt: report?.run.startedAt ?? null,
        model: report?.run.model ?? null,
        insights: report?.insights ?? "",
        wentWell: report?.wentWell ?? "",
        wentWrong: report?.wentWrong ?? "",
        items: report?.items.map(itemOut) ?? [],
        runs,
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/audit/items/:id/apply | reject | done. OPEN → APPLIED or
  // REJECTED; a rule note or POS item goes APPLIED → DONE once somebody has
  // shipped or fixed it (a knowledge answer is in place the moment it is
  // applied). The status is moved by a conditional UPDATE, so two presses
  // cannot both win.
  const decide =
    (what: "apply" | "reject" | "done"): RequestHandler =>
    async (req, res, next) => {
      try {
        const p = idParam.safeParse(req.params);
        if (!p.success) throw bad("Id tidak valid.");
        const item = await db.chatReviewItem.findUnique({
          where: { id: p.data.id },
        });
        if (!item) throw notFound("Usulan");
        const from = what === "done" ? "APPLIED" : "OPEN";
        const to = {
          apply: "APPLIED",
          reject: "REJECTED",
          done: "DONE",
        } as const;
        if (item.kind !== "PROPOSAL") throw decided();
        if (what === "done" && item.proposalKind === "KB") throw decided();
        const kb = what === "apply" && item.proposalKind === "KB";
        const { question, answer } = item;
        if (kb && (!question || !answer)) throw decided();
        if (kb && item.status === "OPEN") {
          if (hasMaskedNumber(question) || hasMaskedNumber(answer))
            throw masked();
        }

        const now = new Date();
        const staffId = req.staff!.id;
        const audit = {
          storeId: storeOfRequest(req),
          at: now,
          staffId,
          requestId: req.get("x-request-id") ?? null,
          ip: req.ip ?? null,
        };
        await db.$transaction(async (tx) => {
          const moved = await tx.chatReviewItem.updateMany({
            where: { id: item.id, status: from },
            data: { status: to[what], decidedAt: now, decidedById: staffId },
          });
          if (moved.count === 0) throw decided();
          if (!kb) {
            await tx.auditLog.create({
              data: {
                ...audit,
                entity: "ChatReviewItem",
                entityId: item.id,
                action: "UPDATE",
                field: "status",
                before: from,
                after: to[what],
              },
            });
            return;
          }
          const data = { question: question!, answer: answer!, updatedAt: now };
          const before = item.knowledgeId
            ? await tx.agentKnowledge.findUnique({
                where: { id: item.knowledgeId },
                select: { id: true, question: true, answer: true },
              })
            : null;
          let knowledgeId: string;
          if (before) {
            // Whether it is switched on stays as staff left it.
            await tx.agentKnowledge.update({ where: { id: before.id }, data });
            knowledgeId = before.id;
          } else {
            const row = await tx.agentKnowledge.create({
              data: {
                ...data,
                active: true,
                createdById: staffId,
                createdAt: now,
              },
              select: { id: true },
            });
            knowledgeId = row.id;
            await tx.chatReviewItem.update({
              where: { id: item.id },
              data: { knowledgeId },
              select: { id: true },
            });
          }
          // The knowledge base is the chatbot's store's, whoever presses —
          // its change and its audit line both.
          await recordStoreChanges(tx, CHATBOT_STORE, [
            ["knowledge", knowledgeId],
          ]);
          await tx.auditLog.create({
            data: {
              ...audit,
              storeId: CHATBOT_STORE,
              entity: "AgentKnowledge",
              entityId: knowledgeId,
              action: before ? "UPDATE" : "CREATE",
              before: before
                ? JSON.stringify({
                    question: before.question,
                    answer: before.answer,
                  })
                : null,
              after: JSON.stringify({ question, answer }),
            },
          });
        });
        const after = await db.chatReviewItem.findUniqueOrThrow({
          where: { id: item.id },
          include: ITEM_INCLUDE,
        });
        res.json({ item: itemOut(after) });
      } catch (err) {
        next(err);
      }
    };
  router.post("/items/:id/apply", decide("apply"));
  router.post("/items/:id/reject", decide("reject"));
  router.post("/items/:id/done", decide("done"));

  // GET / PUT /api/audit/model — which model reviews the chats. The shop's
  // setup token is refused Sonnet 5.5, so the review could never run on it;
  // the list holds only models that take the reviewer's JSON format.
  const modelOut = async () => ({
    model: await loadReviewModel(db),
    defaultModel: REVIEW_MODEL,
    models: REVIEW_MODELS,
  });
  router.get("/model", async (_req, res, next) => {
    try {
      res.json(await modelOut());
    } catch (err) {
      next(err);
    }
  });
  router.put("/model", async (req, res, next) => {
    try {
      const body = z
        .object({ model: z.string().trim().max(60) })
        .strict()
        .safeParse(req.body);
      const model = body.success ? reviewModelOf(body.data.model) : null;
      if (!model) throw bad("Model tidak dikenal.");
      const before = await loadReviewModel(db);
      const now = new Date();
      await db.$transaction([
        db.appSetting.upsert({
          where: { key: REVIEW_MODEL_SETTING_KEY },
          update: { value: model, updatedAt: now },
          create: {
            key: REVIEW_MODEL_SETTING_KEY,
            value: model,
            updatedAt: now,
          },
        }),
        db.auditLog.create({
          data: {
            storeId: storeOfRequest(req),
            at: now,
            staffId: req.staff?.id ?? null,
            entity: "AppSetting",
            entityId: REVIEW_MODEL_SETTING_KEY,
            action: "UPDATE",
            field: "value",
            before,
            after: model,
            requestId: req.get("x-request-id") ?? null,
            ip: req.ip ?? null,
          },
        }),
      ]);
      res.json(await modelOut());
    } catch (err) {
      next(err);
    }
  });

  // GET /api/audit/score?days=7|30 — how good the bot was (owner,
  // 2026-11-23: "how many percent we get good, break it down"). Every window
  // reviewed in the period, its OPEN faults (a dismissed one was a person
  // saying the reviewer was wrong) and how many bot replies it held — those
  // in one query, not one per window. `reviewScore` does the arithmetic.
  router.get("/score", async (req, res, next) => {
    try {
      const q = z
        .object({ days: z.coerce.number().int().min(1).max(90).default(30) })
        .safeParse(req.query);
      if (!q.success) throw bad("Jumlah hari tidak valid.");
      const since = new Date(Date.now() - q.data.days * 86_400_000);
      const threads = await db.chatReviewThread.findMany({
        where: { createdAt: { gte: since } },
        select: {
          id: true,
          flags: {
            where: { dismissedAt: null, ...FAULT },
            select: { category: true, severity: true, messageId: true },
          },
        },
      });
      const counts = await db.$queryRaw<{ id: string; n: bigint }[]>`
        SELECT t."id", count(m."id") AS n
          FROM "ChatReviewThread" t
          JOIN "WaMessage" m
            ON m."from" = t."from"
           AND m."answeredByAgent"
           AND m."replyText" IS NOT NULL
           AND m."answeredAt" BETWEEN t."reviewedFrom" AND t."reviewedTo"
         WHERE t."createdAt" >= (${since}::timestamptz AT TIME ZONE 'UTC')
         GROUP BY t."id"`;
      const replies = new Map(counts.map((c) => [c.id, Number(c.n)]));
      res.json({
        days: q.data.days,
        ...reviewScore(
          threads.map((t) => ({
            // FAULT already left GOOD out; this says so to the types.
            flags: t.flags.flatMap((f) =>
              f.severity === "GOOD" ? [] : [{ ...f, severity: f.severity }],
            ),
            botReplies: replies.get(t.id) ?? 0,
          })),
        ),
      });
    } catch (err) {
      next(err);
    }
  });

  // GET / POST /api/audit/run — "Run the review now". The API cannot run
  // the review itself: the review tables are the worker's (nusantara_agent),
  // so this files a request the worker answers on its next tick, outside
  // the night window. One at a time: a second press while one waits is 409.
  const requestOut = async () => {
    const req = await pendingReviewRequest(db);
    return {
      pending: req ? { days: req.days, at: req.at.toISOString() } : null,
    };
  };
  router.get("/run", async (_req, res, next) => {
    try {
      res.json(await requestOut());
    } catch (err) {
      next(err);
    }
  });
  router.post("/run", async (req, res, next) => {
    try {
      const body = z
        .object({
          days: z.number().int().min(1).max(REVIEW_REQUEST_MAX_DAYS),
        })
        .strict()
        .safeParse(req.body);
      if (!body.success) throw bad("Jumlah hari tidak valid.");
      if (await pendingReviewRequest(db))
        throw new ApiError(
          409,
          "KONFLIK",
          "Tinjauan sudah diminta dan sedang menunggu.",
        );
      const now = new Date();
      const value = formatReviewRequest({ days: body.data.days, at: now });
      await db.$transaction([
        db.appSetting.upsert({
          where: { key: REVIEW_REQUEST_SETTING_KEY },
          update: { value, updatedAt: now },
          create: { key: REVIEW_REQUEST_SETTING_KEY, value, updatedAt: now },
        }),
        db.auditLog.create({
          data: {
            storeId: storeOfRequest(req),
            at: now,
            staffId: req.staff?.id ?? null,
            entity: "AppSetting",
            entityId: REVIEW_REQUEST_SETTING_KEY,
            action: "UPDATE",
            field: "value",
            before: null,
            after: value,
            requestId: req.get("x-request-id") ?? null,
            ip: req.ip ?? null,
          },
        }),
      ]);
      res.json(await requestOut());
    } catch (err) {
      next(err);
    }
  });

  return router;
}
