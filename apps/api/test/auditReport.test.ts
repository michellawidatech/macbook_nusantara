/**
 * /api/audit — the nightly report and the decisions on its proposals
 * (2027-01-01), plus what is and is not a fault: a GOOD mark and a flag the
 * checker REJECTED are neither. The requests are served by a client logged in
 * as `nusantara_app`, so the column grants on the report tables are under test.
 */

import { Writable } from "node:stream";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHATBOT_STORE, PrismaClient, seed } from "@nusantara/db";
import { createLogger } from "@nusantara/logging";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { hashPassword } from "../src/auth/credentials.js";
import { backfillAccess } from "./access.js";

const OWNER_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";
const APP_URL = (() => {
  const u = new URL(OWNER_URL);
  u.username = "nusantara_app";
  u.password = "";
  return u.toString();
})();
const PASSWORD = "rahasia-sekali";
const config = loadConfig({ NODE_ENV: "test", SESSION_COOKIE_INSECURE: "1" });
const sink = new Writable({ write: (_c, _e, cb) => cb() });
const PHONE = "628111000701";

let db: PrismaClient;
let appDb: PrismaClient;
let app: Express;
let cookie: string;
let ownerId: string;
let ownerName: string;
let oldRunId: string;
let runId: string;
let threadId: string;
let messageId: string;
let knowledgeId: string;
const item: Record<string, string> = {};

const as = (method: "get" | "post", path: string) =>
  request(app)[method](path).set("Cookie", cookie);
const decide = (id: string, what: "apply" | "reject" | "done") =>
  as("post", `/api/audit/items/${id}/${what}`);

beforeAll(async () => {
  db = new PrismaClient({ datasourceUrl: OWNER_URL });
  await db.$connect();
  await seed(db, { referenceOnly: true });
  const owner = await db.staff.update({
    where: { username: "pemilik" },
    data: {
      passwordHash: await hashPassword(PASSWORD),
      canViewAudit: false,
      canManageStores: true,
    },
  });
  ownerId = owner.id;
  ownerName = owner.name;
  await backfillAccess(db);
  appDb = new PrismaClient({ datasourceUrl: APP_URL });
  await appDb.$connect();
  app = createApp({
    db: appDb,
    config,
    logger: createLogger({ app: "api", env: "test", destination: sink }),
  });
  const res = await request(app)
    .post("/api/auth/login")
    .send({ username: "pemilik", password: PASSWORD });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  cookie = (res.headers["set-cookie"] as unknown as string[])[0]!;

  const at = new Date(Date.now() - 86_400_000);
  const m = await db.waMessage.create({
    data: {
      waMessageId: "audit-report-1",
      from: PHONE,
      text: "air m1 berapa?",
      msgType: "text",
      ts: at,
      direction: "IN",
      status: "DIJAWAB_AGEN",
      entities: {},
      replyText: "Air M1 8,3jt",
      answeredByAgent: true,
      answeredAt: at,
    },
  });
  messageId = m.id;
  knowledgeId = (
    await db.agentKnowledge.create({
      data: {
        question: "Ada garansi?",
        answer: "Garansi 1 minggu",
        active: true,
        createdById: ownerId,
        createdAt: at,
        updatedAt: at,
      },
    })
  ).id;

  const run = (startedAt: Date) =>
    db.chatReviewRun.create({
      data: {
        startedAt,
        finishedAt: startedAt,
        model: "claude-haiku-4-5",
        status: "DONE",
        chats: 1,
      },
    });
  oldRunId = (await run(new Date(at.getTime() - 86_400_000))).id;
  await db.chatReviewReport.create({
    data: {
      runId: oldRunId,
      insights: "lama",
      wentWell: "lama",
      wentWrong: "lama",
      createdAt: at,
    },
  });
  runId = (await run(at)).id;
  // A newer run that wrote no report is not the default.
  await run(new Date());

  const flag = (
    severity: "BAD" | "IMPROVE" | "GOOD",
    checkVerdict: "CONFIRMED" | "REJECTED" | null,
    quote: string,
    category: "WRONG_FACT" | "TONE" | "OTHER",
  ) => ({
    messageId,
    category,
    severity,
    quote,
    suggestion: "-",
    createdAt: new Date(),
    checkVerdict,
    checkReason: checkVerdict ? "dicek" : null,
    checkedAt: checkVerdict ? new Date() : null,
  });
  threadId = (
    await db.chatReviewThread.create({
      data: {
        runId,
        from: PHONE,
        reviewedFrom: at,
        reviewedTo: at,
        flagCount: 1,
        createdAt: new Date(),
        flags: {
          create: [
            flag("IMPROVE", null, "unchecked", "TONE"),
            flag("BAD", "REJECTED", "rejected", "WRONG_FACT"),
            flag("GOOD", null, "praise", "OTHER"),
          ],
        },
      },
    })
  ).id;

  const report = await db.chatReviewReport.create({
    data: {
      runId,
      insights: "2 chat tanya harga",
      wentWell: "cepat",
      wentWrong: "harga",
      createdAt: new Date(),
    },
  });
  const make = async (
    key: string,
    sortOrder: number,
    data: {
      kind: "GOOD" | "PROPOSAL";
      proposalKind?: "KB" | "RULE" | "POS";
      question?: string;
      answer?: string;
      knowledgeId?: string;
    },
  ) => {
    item[key] = (
      await db.chatReviewItem.create({
        data: {
          reportId: report.id,
          sortOrder,
          text: key,
          ...data,
          threads: { create: [{ from: PHONE, messageId }] },
        },
      })
    ).id;
  };
  await make("good", 0, { kind: "GOOD" });
  await make("kbChange", 1, {
    kind: "PROPOSAL",
    proposalKind: "KB",
    question: "Ada garansi?",
    answer: "Garansi 1 bulan",
    knowledgeId,
  });
  await make("kbNew", 2, {
    kind: "PROPOSAL",
    proposalKind: "KB",
    question: "Bisa COD?",
    answer: "Bisa kak",
  });
  await make("rule", 3, { kind: "PROPOSAL", proposalKind: "RULE" });
  await make("pos", 4, { kind: "PROPOSAL", proposalKind: "POS" });
  // The reporter saw the shop's account number as [number] and wrote it back.
  await make("kbMasked", 5, {
    kind: "PROPOSAL",
    proposalKind: "KB",
    question: "Rekening apa?",
    answer: "Transfer ke BCA [number] a.n. toko",
  });
});

afterAll(async () => {
  // A report line's chat RESTRICTs its message: leave none behind for the next
  // file's cleanup. (Items take their chats with them.)
  await db.chatReviewItem.deleteMany({});
  await db.chatReviewReport.deleteMany({});
  await appDb.$disconnect();
  await db.$disconnect();
});

describe("/api/audit report", () => {
  it("refuses an account without the switch", async () => {
    expect((await as("get", "/api/audit/report")).status).toBe(403);
    for (const what of ["apply", "reject", "done"] as const)
      expect((await decide(item["rule"]!, what)).status).toBe(403);
    expect(
      (
        await db.chatReviewItem.findUniqueOrThrow({
          where: { id: item["rule"]! },
        })
      ).status,
    ).toBe("OPEN");
  });

  describe("with the switch on", () => {
    beforeAll(async () => {
      await db.staff.update({
        where: { id: ownerId },
        data: { canViewAudit: true },
      });
    });

    it("reads the latest run that has a report, its items in order with their chats", async () => {
      const res = await as("get", "/api/audit/report");
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({
        runId,
        model: "claude-haiku-4-5",
        insights: "2 chat tanya harga",
        wentWell: "cepat",
        wentWrong: "harga",
      });
      expect(res.body.runs.map((r: { runId: string }) => r.runId)).toEqual([
        runId,
        oldRunId,
      ]);
      expect(res.body.items.map((i: { text: string }) => i.text)).toEqual([
        "good",
        "kbChange",
        "kbNew",
        "rule",
        "pos",
        "kbMasked",
      ]);
      expect(res.body.items[1]).toEqual({
        id: item["kbChange"],
        kind: "PROPOSAL",
        proposalKind: "KB",
        text: "kbChange",
        question: "Ada garansi?",
        answer: "Garansi 1 bulan",
        knowledgeId,
        status: "OPEN",
        decidedAt: null,
        decidedBy: null,
        recurred: null,
        chats: [{ phone: PHONE, messageId }],
      });
    });

    it("reads an earlier night by runId, and 404s a run with no report", async () => {
      const res = await as("get", `/api/audit/report?runId=${oldRunId}`);
      expect(res.body).toMatchObject({ runId: oldRunId, insights: "lama" });
      expect(res.body.items).toEqual([]);
      expect((await as("get", "/api/audit/report?runId=nope")).status).toBe(
        404,
      );
    });

    it("applies a change to an existing answer on that row, adding none", async () => {
      const before = await db.agentKnowledge.count();
      const res = await decide(item["kbChange"]!, "apply");
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.item).toMatchObject({
        status: "APPLIED",
        knowledgeId,
        decidedBy: ownerName,
      });
      expect(await db.agentKnowledge.count()).toBe(before);
      expect(
        await db.agentKnowledge.findUniqueOrThrow({
          where: { id: knowledgeId },
        }),
      ).toMatchObject({ answer: "Garansi 1 bulan", active: true });
      const log = await db.auditLog.findFirstOrThrow({
        where: { entity: "AgentKnowledge", entityId: knowledgeId },
      });
      expect(log).toMatchObject({
        action: "UPDATE",
        staffId: ownerId,
        storeId: CHATBOT_STORE,
      });
      expect(log.before).toContain("Garansi 1 minggu");
      expect(log.after).toContain("Garansi 1 bulan");
      expect(
        await db.storeChange.count({
          where: {
            collection: "knowledge",
            rowKey: knowledgeId,
            storeId: CHATBOT_STORE,
          },
        }),
      ).toBeGreaterThan(0);
    });

    it("creates an answer when the proposal names none, once", async () => {
      const before = await db.agentKnowledge.count();
      const res = await decide(item["kbNew"]!, "apply");
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const id = res.body.item.knowledgeId as string;
      expect(
        await db.agentKnowledge.findUniqueOrThrow({ where: { id } }),
      ).toMatchObject({
        question: "Bisa COD?",
        answer: "Bisa kak",
        active: true,
        createdById: ownerId,
      });
      expect((await decide(item["kbNew"]!, "apply")).status).toBe(409);
      expect((await decide(item["kbNew"]!, "reject")).status).toBe(409);
      expect((await decide(item["kbNew"]!, "done")).status).toBe(409);
      expect(await db.agentKnowledge.count()).toBe(before + 1);
      expect(
        await db.auditLog.findFirstOrThrow({
          where: { entity: "AgentKnowledge", entityId: id },
        }),
      ).toMatchObject({
        action: "CREATE",
        before: null,
        storeId: CHATBOT_STORE,
      });
      expect(
        await db.storeChange.count({
          where: { collection: "knowledge", rowKey: id },
        }),
      ).toBeGreaterThan(0);
    });

    it("refuses to apply an answer holding [number], leaving it open and the base untouched", async () => {
      const before = await db.agentKnowledge.count();
      const res = await decide(item["kbMasked"]!, "apply");
      expect(res.status).toBe(409);
      expect(res.body.error.message).toContain("[number]");
      expect(res.body.error.message).not.toBe(
        "Usulan ini tidak bisa diubah dari statusnya.",
      );
      expect(
        await db.chatReviewItem.findUniqueOrThrow({
          where: { id: item["kbMasked"]! },
        }),
      ).toMatchObject({ status: "OPEN", knowledgeId: null });
      expect(await db.agentKnowledge.count()).toBe(before);
      // Rejecting it is still possible.
      const rejected = await decide(item["kbMasked"]!, "reject");
      expect(rejected.body.item.status).toBe("REJECTED");
    });

    it("marks a rule note applied, then done — done only from applied", async () => {
      expect((await decide(item["rule"]!, "done")).status).toBe(409);
      const applied = await decide(item["rule"]!, "apply");
      expect(applied.body.item.status).toBe("APPLIED");
      expect(
        await db.auditLog.findFirstOrThrow({
          where: { entity: "ChatReviewItem", entityId: item["rule"]! },
        }),
      ).toMatchObject({ before: "OPEN", after: "APPLIED", staffId: ownerId });
      const done = await decide(item["rule"]!, "done");
      expect(done.body.item.status).toBe("DONE");
      expect((await decide(item["rule"]!, "done")).status).toBe(409);
    });

    it("rejects an open proposal; refuses a line that is not a proposal or not there", async () => {
      const res = await decide(item["pos"]!, "reject");
      expect(res.body.item.status).toBe("REJECTED");
      expect((await decide(item["pos"]!, "apply")).status).toBe(409);
      expect((await decide(item["good"]!, "apply")).status).toBe(409);
      expect((await decide(item["good"]!, "reject")).status).toBe(409);
      expect((await decide("nope", "apply")).status).toBe(404);
    });
  });

  describe("a GOOD mark and a rejected flag are not faults", () => {
    it("the trend counts the unchecked flag only", async () => {
      const res = await as("get", "/api/audit/runs");
      const run = res.body.runs.find((r: { id: string }) => r.id === runId);
      expect(run.byCategory).toEqual({ TONE: 1, IMPROVE: 1 });
      expect(run.chatsWithBad).toBe(0);
    });

    it("the score counts the unchecked flag only", async () => {
      const res = await as("get", "/api/audit/score?days=7");
      expect(res.body).toMatchObject({
        chats: 1,
        bad: 0,
        couldBeBetter: 1,
        flaggedReplies: 1,
      });
    });

    it("the flag list leaves praise out and says why one was rejected", async () => {
      const res = await as("get", "/api/audit/flags");
      expect(
        res.body.flags
          .map((f: { quote: string; checkVerdict: string | null }) => [
            f.quote,
            f.checkVerdict,
          ])
          .sort(),
      ).toEqual([
        ["rejected", "REJECTED"],
        ["unchecked", null],
      ]);
      const window = await as("get", `/api/audit/threads/${threadId}`);
      expect(
        window.body.flags.map((f: { quote: string }) => f.quote).sort(),
      ).toEqual(["rejected", "unchecked"]);
      expect(
        window.body.flags.find(
          (f: { quote: string }) => f.quote === "rejected",
        ),
      ).toMatchObject({ checkVerdict: "REJECTED", checkReason: "dicek" });
    });

    it("a reply's verdict and notes are its faults alone", async () => {
      const verdict = async () => {
        const res = await as("get", "/api/audit/replies?days=7");
        return res.body.replies[0] as {
          verdict: string;
          flags: { quote: string }[];
        };
      };
      const row = await verdict();
      expect(row.verdict).toBe("IMPROVE");
      expect(row.flags.map((f) => f.quote)).toEqual(["unchecked"]);
      await db.chatReviewFlag.updateMany({
        where: { quote: "unchecked" },
        data: { checkVerdict: "REJECTED" },
      });
      expect(await verdict()).toMatchObject({ verdict: "GOOD", flags: [] });
    });
  });
});
