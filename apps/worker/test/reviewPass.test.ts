/**
 * The chatbot audit's nightly pass (2026-11-18), run AS nusantara_agent —
 * the role the worker logs in as — with a scripted reviewer.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient, truncateAll } from "@nusantara/db";
import { createLogger } from "@nusantara/logging";
import { ModelTimeoutError, type AgentClient } from "@nusantara/agent";
import {
  REPORT_CALL_TIMEOUT_MS,
  REVIEW_CALL_TIMEOUT_MS,
  REVIEW_LIVE_GRACE_MS,
  REVIEW_PER_TICK,
  namesUnitOrSpec,
  reviewClients,
  reviewPass,
  reviewTick,
} from "../src/reviewPass.js";

const URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";
const asRole = (role: string) => {
  const u = new globalThis.URL(URL);
  u.username = role;
  u.password = "";
  return u.toString();
};
const logger = createLogger({ app: "worker", env: "test", level: "fatal" });
/** Wednesday 18 November 2026, 02:00 Jakarta — inside the window. */
const NIGHT = new Date("2026-11-17T19:00:00.000Z");
/** The same day, 11:00 Jakarta. */
const DAY = new Date("2026-11-18T04:00:00.000Z");
const A = "628111000501";
const B = "628111000502";

let owner: PrismaClient;
let agent: PrismaClient;

beforeAll(async () => {
  owner = new PrismaClient({ datasources: { db: { url: URL } } });
  agent = new PrismaClient({
    datasources: { db: { url: asRole("nusantara_agent") } },
  });
});
afterAll(async () => {
  // Leave no flag pointing at a message another suite will delete. The
  // report's rows first: they hold RESTRICT keys on the run and the messages.
  await owner.chatReviewItemThread.deleteMany({});
  await owner.chatReviewItem.deleteMany({});
  await owner.chatReviewReport.deleteMany({});
  await owner.chatReviewFlag.deleteMany({});
  await owner.chatReviewThread.deleteMany({});
  await owner.chatReviewRun.deleteMany({});
  await owner.$disconnect();
  await agent.$disconnect();
});

let seq = 0;
async function line(
  from: string,
  text: string,
  reply: string | null,
  hoursAgo: number,
  by: "bot" | "staff" = "bot",
  status: "DIJAWAB_AGEN" | "BARU" = "DIJAWAB_AGEN",
  entities: Record<string, unknown> = {},
) {
  seq += 1;
  const at = new Date(NIGHT.getTime() - hoursAgo * 3_600_000);
  return owner.waMessage.create({
    data: {
      waMessageId: `rv-${seq}`,
      from,
      text,
      msgType: "text",
      ts: at,
      direction: "IN",
      status,
      entities: entities as object,
      replyText: reply,
      answeredByAgent: status === "BARU" ? false : by === "bot",
      answeredAt: status === "BARU" ? null : at,
    },
  });
}

/** A unit on the shelf with its own sell price, for the code check. */
async function seedUnit(serial: string, price: bigint) {
  await owner.location.create({
    data: {
      id: "loc_rv",
      code: "01",
      name: "Toko",
      kind: "TOKO",
      active: true,
      sortOrder: 1,
    },
  });
  await owner.category.create({
    data: {
      id: "cat_rv",
      name: "MacBook",
      sortOrder: 1,
      marginMode: "PCT",
      marginMin: 5n,
      marginMax: 30n,
      createdAt: NIGHT,
    },
  });
  await owner.catalogModel.create({
    data: {
      id: "mdl_rv",
      categoryId: "cat_rv",
      name: "MacBook Air M1",
      archived: false,
      createdAt: NIGHT,
    },
  });
  await owner.sku.create({
    data: {
      id: "sku_rv",
      modelId: "mdl_rv",
      code: "AIR M1 8/256",
      name: "MacBook Air M1",
      variantLabel: "8/256",
      grade: "A",
      price: 11_000_000n,
      landed: 9_000_000n,
      archived: false,
      createdAt: NIGHT,
    },
  });
  await owner.unit.create({
    data: {
      serial,
      skuId: "sku_rv",
      status: "TERJUAL",
      locationId: "loc_rv",
      buy: 9_000_000n,
      landed: 9_000_000n,
      grade: "A",
      price,
      intakeAt: NIGHT,
      version: 1,
    },
  });
}

type Script = (args: unknown) => unknown;
function scripted(...answers: Script[]) {
  const calls: Array<Record<string, unknown>> = [];
  const client = {
    messages: {
      async create(args: Record<string, unknown>) {
        calls.push(args);
        const next = answers[Math.min(calls.length - 1, answers.length - 1)]!;
        return next(args);
      },
    },
  } as unknown as AgentClient;
  return { client, calls };
}
const answer =
  (flags: unknown[]): Script =>
  (_args?: unknown) => ({
    content: [{ type: "text", text: JSON.stringify({ flags }) }],
    usage: { input_tokens: 1000, output_tokens: 100 },
    stop_reason: "end_turn",
  });
const refuse =
  (status: number): Script =>
  () => {
    throw Object.assign(new Error(`HTTP ${status}`), { status });
  };
const json =
  (body: unknown): Script =>
  () => ({
    content: [{ type: "text", text: JSON.stringify(body) }],
    usage: { input_tokens: 1000, output_tokens: 100 },
    stop_reason: "end_turn",
  });

/** The three readers, told apart by their standing instructions. */
type Role = "review" | "check" | "report";
const roleOf = (args: Record<string, unknown>): Role => {
  const system = JSON.stringify(args["system"]);
  if (system.includes("find where the reviewer is WRONG")) return "check";
  if (system.includes("nightly report")) return "report";
  return "review";
};
/** A fake client scripted per reader: each list is used in order, the last repeated. */
function byRole(script: Partial<Record<Role, Script[]>>) {
  const calls: Array<{ role: Role; args: Record<string, unknown> }> = [];
  const used: Record<Role, number> = { review: 0, check: 0, report: 0 };
  const client = {
    messages: {
      async create(args: Record<string, unknown>) {
        const role = roleOf(args);
        calls.push({ role, args });
        const list = script[role] ?? [];
        if (list.length === 0) throw new Error(`no ${role} answer scripted`);
        const next = list[Math.min(used[role], list.length - 1)]!;
        used[role] += 1;
        return next(args);
      },
    },
  } as unknown as AgentClient;
  const of = (role: Role) => calls.filter((c) => c.role === role);
  const userOf = (c: { args: Record<string, unknown> }) =>
    String((c.args["messages"] as Array<{ content: string }>)[0]!.content);
  return { client, calls, of, userOf };
}
const emptyReport = json({
  insights: "Nothing stood out.",
  wentWell: "",
  wentWrong: "",
  items: [],
  recurred: [],
});

const run = (client: AgentClient | null, over: object = {}) =>
  reviewPass({
    db: agent,
    logger,
    anthropic: {},
    client,
    now: () => NIGHT,
    maxChats: 10,
    ...over,
  });

beforeEach(async () => {
  await truncateAll(owner);
  seq = 0;
});

describe("the chatbot audit's nightly pass", () => {
  it("does nothing outside 19:00–05:00 WIB", async () => {
    await line(A, "ada air m2?", "Ada kak, 12,9jt", 3);
    const { client, calls } = scripted(answer([]));
    expect((await run(client, { now: () => DAY })).status).toBe("outside");
    expect(calls).toHaveLength(0);
    expect(await owner.chatReviewRun.count()).toBe(0);
  });

  it("reads each chat with bot replies once, writes its flags, and finishes", async () => {
    const m1 = await line(A, "mau cari macbook", "Air 2014, 2,3jt", 5);
    await line(A, "buat kuliah", "Siap kak", 4);
    await line(B, "garansi?", "Garansi 1 bulan kak", 3);
    const fake = byRole({
      review: [
        answer([
          {
            category: "MISSED_SALE",
            severity: "BAD",
            message: "m1",
            quote: "Air 2014, 2,3jt",
            suggestion: "Ask what it is for before recommending.",
          },
          // A handle outside the window is dropped.
          {
            category: "TONE",
            severity: "IMPROVE",
            message: "m99",
            quote: "x",
            suggestion: "y",
          },
        ]),
      ],
      check: [
        json({
          verdicts: [{ flag: "f1", verdict: "CONFIRMED", reason: "It holds." }],
        }),
      ],
      report: [emptyReport],
    });
    const first = await run(fake.client);
    expect(first).toMatchObject({ status: "working", reviewed: 2, flags: 2 });
    expect(fake.of("review")).toHaveLength(2);
    expect(fake.of("check")).toHaveLength(2);
    const prompt = fake.userOf(fake.of("review")[0]!);
    expect(prompt).toMatch(/\[m1 customer .*\] mau cari macbook/);
    expect(prompt).toMatch(/\[m1 bot .*\] Air 2014, 2,3jt/);
    const system = JSON.stringify(fake.calls[0]!.args["system"]);
    expect(system).toContain("MISSED_SALE");
    expect(fake.calls[0]!.args["model"]).toBe("claude-sonnet-5-5");

    const flags = await owner.chatReviewFlag.findMany({
      orderBy: { createdAt: "asc" },
    });
    expect(flags).toHaveLength(2);
    expect(flags.map((f) => f.messageId)).toContain(m1.id);

    // Read again: nothing new, so the night's report is written and it is done.
    const second = await run(fake.client);
    expect(second.status).toBe("done");
    expect(fake.of("review")).toHaveLength(2);
    expect(fake.of("report")).toHaveLength(1);
    const r = await owner.chatReviewRun.findFirstOrThrow();
    expect(r).toMatchObject({
      status: "DONE",
      chats: 2,
      flags: 2,
      inputTokens: 5000,
    });
    expect(r.costMicros).toBeGreaterThan(0n);
    expect(await owner.chatReviewReport.count()).toBe(1);

    // A finished night stays finished.
    await line(A, "ok kak", "Siap kak", 0.5);
    expect((await run(fake.client)).status).toBe("ended");
  });

  it("reads only what came after the cursor the next night", async () => {
    await line(A, "halo", "Halo kak", 30);
    const fake = byRole({ review: [answer([])], report: [emptyReport] });
    await run(fake.client, {
      now: () => new Date(NIGHT.getTime() - 24 * 3_600_000),
    });
    await run(fake.client, {
      now: () => new Date(NIGHT.getTime() - 24 * 3_600_000 + 60_000),
    });
    await line(A, "ada air m1?", "Ada kak, 9,8jt", 2);
    await run(fake.client);
    expect(fake.of("review")).toHaveLength(2);
    const last = fake.userOf(fake.of("review")[1]!);
    expect(last).toContain("ada air m1?");
    expect(last).not.toContain("halo");
  });

  it("never reads a chat staff alone answered", async () => {
    await line(A, "halo", "Halo kak (staff)", 3, "staff");
    const { client, calls } = scripted(answer([]));
    expect((await run(client)).status).toBe("done");
    expect(calls).toHaveLength(0);
    // A night that read nothing writes no report.
    expect(await owner.chatReviewReport.count()).toBe(0);
  });

  it("starts at 19:00 WIB and not at 18:59", async () => {
    await line(A, "halo", "Halo kak", 9);
    const { client, calls } = scripted(answer([]));
    // 18:59 and 19:00 WIB on 17 November are 11:59 and 12:00 UTC.
    expect(
      (await run(client, { now: () => new Date("2026-11-17T11:59:00.000Z") }))
        .status,
    ).toBe("outside");
    expect(calls).toHaveLength(0);
    expect(
      (await run(client, { now: () => new Date("2026-11-17T12:00:00.000Z") }))
        .status,
    ).toBe("working");
    expect(calls).toHaveLength(1);
  });

  it("skips a chat with a waiting line, reports without it after the grace, and reviews it the next night", async () => {
    await line(A, "halo", "Halo kak", 3);
    const waiting = await line(A, "kak?", null, 0.01, "bot", "BARU");
    await line(B, "garansi?", "Garansi 1 bulan kak", 2);
    const fake = byRole({ review: [answer([])], report: [emptyReport] });

    const first = await run(fake.client);
    expect(first).toMatchObject({ status: "working", reviewed: 1 });
    expect(fake.userOf(fake.of("review")[0]!)).toContain("garansi?");
    expect(fake.userOf(fake.of("review")[0]!)).not.toContain("halo");

    // Only the live chat is left: within the grace the run waits for it.
    const second = await run(fake.client, {
      now: () => new Date(NIGHT.getTime() + 29 * 60_000),
    });
    expect(second.status).toBe("busy");
    expect(fake.calls).toHaveLength(1);

    // Past it, the report is written without that chat and the night ends.
    const third = await run(fake.client, {
      now: () => new Date(NIGHT.getTime() + REVIEW_LIVE_GRACE_MS),
    });
    expect(third.status).toBe("done");
    expect(fake.of("report")).toHaveLength(1);
    expect(await owner.chatReviewReport.count()).toBe(1);
    const night = await owner.chatReviewRun.findFirstOrThrow();
    expect(night.status).toBe("DONE");
    expect(night.reason).toMatch(/1 chat\(s\) a customer was still in/);
    expect(await owner.chatReviewThread.count({ where: { from: A } })).toBe(0);

    // The next night reads it — its cursor never moved past it.
    await owner.waMessage.update({
      where: { id: waiting.id },
      data: {
        status: "DIJAWAB_AGEN",
        replyText: "Iya kak?",
        answeredByAgent: true,
        answeredAt: waiting.ts,
      },
    });
    const nextNight = await run(fake.client, {
      now: () => new Date(NIGHT.getTime() + 24 * 3_600_000),
    });
    expect(nextNight).toMatchObject({ status: "working", reviewed: 1 });
    const read = fake.userOf(fake.of("review")[1]!);
    expect(read).toContain("halo");
    expect(read).toContain("kak?");
    expect(await owner.chatReviewThread.count({ where: { from: A } })).toBe(1);
  });

  it("writes the report at once with a live chat left when the review was asked for by hand", async () => {
    await line(A, "halo", "Halo kak", 3);
    await line(A, "kak?", null, 0.01, "bot", "BARU");
    await line(B, "garansi?", "Garansi 1 bulan kak", 2);
    const fake = byRole({ review: [answer([])], report: [emptyReport] });
    const byHand = { ignoreWindow: true, now: () => NIGHT };
    expect((await run(fake.client, byHand)).status).toBe("working");
    expect((await run(fake.client, byHand)).status).toBe("done");
    expect(await owner.chatReviewThread.count({ where: { from: A } })).toBe(0);
    expect(await owner.chatReviewReport.count()).toBe(1);
  });

  it("reports and finishes last night's run the window closed on, at the next tick", async () => {
    await line(A, "halo", "Halo kak", 3);
    const fake = byRole({ review: [answer([])], report: [emptyReport] });
    expect((await run(fake.client)).status).toBe("working");
    expect((await owner.chatReviewRun.findFirstOrThrow()).status).toBe(
      "RUNNING",
    );
    // 09:00 WIB the same morning: outside the window, and the run is past
    // its 05:00.
    const morning = new Date("2026-11-18T02:00:00.000Z");
    const r = await run(fake.client, { now: () => morning });
    expect(r.status).toBe("done");
    expect(fake.of("report")).toHaveLength(1);
    expect(await owner.chatReviewReport.count()).toBe(1);
    const closed = await owner.chatReviewRun.findFirstOrThrow();
    expect(closed).toMatchObject({ status: "DONE" });
    expect(closed.finishedAt).toEqual(morning);
    // Nothing more to do that day.
    expect((await run(fake.client, { now: () => morning })).status).toBe(
      "outside",
    );
  });

  it("gives up a stale run whose reporter keeps timing out, without holding up tonight's review", async () => {
    await line(A, "halo", "Halo kak", 3);
    // 18:00 WIB the next day, for tonight's run to read.
    await line(B, "garansi?", "Garansi 1 bulan kak", -16);
    const timeout: Script = () => {
      throw new ModelTimeoutError(120_000);
    };
    const fake = byRole({
      review: [answer([])],
      report: [timeout, timeout, timeout, emptyReport],
    });
    // A "Run now" at 11:00 WIB that is still RUNNING when 19:00 comes.
    expect(
      (await run(fake.client, { ignoreWindow: true, now: () => DAY })).status,
    ).toBe("working");
    const last = await owner.chatReviewRun.findFirstOrThrow();

    // 19:00 WIB: that run is past its deadline; its report times out.
    const tonight = new Date("2026-11-18T12:00:00.000Z");
    const at = (min: number) => () =>
      new Date(tonight.getTime() + min * 60_000);
    expect((await run(fake.client, { now: at(0) })).status).toBe("paused");

    // While it is paused, tonight's run starts and reads B.
    const during = await run(fake.client, { now: at(5) });
    expect(during).toMatchObject({ status: "working", reviewed: 1 });
    expect(await owner.chatReviewRun.count()).toBe(2);
    expect(
      (await owner.chatReviewRun.findUniqueOrThrow({ where: { id: last.id } }))
        .status,
    ).toBe("RUNNING");

    expect((await run(fake.client, { now: at(10) })).status).toBe("paused");
    // The third timeout gives it up, and the same tick carries on to
    // tonight's run, which has nothing left and writes its own report.
    const third = await run(fake.client, { now: at(20) });
    expect(third.status).toBe("done");
    expect(third.runId).not.toBe(last.id);
    expect(fake.of("report")).toHaveLength(4);

    const given = await owner.chatReviewRun.findUniqueOrThrow({
      where: { id: last.id },
    });
    expect(given.status).toBe("DONE");
    expect(given.reason).toMatch(
      /No report was written after 3 attempts \(timeout\)/,
    );
    expect(
      await owner.chatReviewReport.count({ where: { runId: last.id } }),
    ).toBe(0);
    expect(
      await owner.chatReviewReport.count({ where: { runId: third.runId! } }),
    ).toBe(1);
  });

  it("counts a report write that throws against the same attempts", async () => {
    await line(A, "halo", "Halo kak", 3);
    const fake = byRole({ review: [answer([])], report: [emptyReport] });
    expect((await run(fake.client)).status).toBe("working");
    const last = await owner.chatReviewRun.findFirstOrThrow();

    // The report's transaction is refused every time.
    const refusing = new Proxy(agent, {
      get(target, key) {
        if (key === "$transaction")
          return () => Promise.reject(new Error("write refused"));
        const v = Reflect.get(target, key) as unknown;
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    const morning = new Date("2026-11-18T02:00:00.000Z");
    const tick = (min: number) =>
      run(fake.client, {
        db: refusing,
        now: () => new Date(morning.getTime() + min * 60_000),
      });
    expect((await tick(0)).status).toBe("working");
    expect((await tick(1)).status).toBe("working");
    // Given up on the third; the tick carries on, and 09:00 is outside.
    expect((await tick(2)).status).toBe("outside");
    expect(fake.of("report")).toHaveLength(3);
    const given = await owner.chatReviewRun.findUniqueOrThrow({
      where: { id: last.id },
    });
    expect(given.status).toBe("DONE");
    expect(given.reason).toMatch(/after 3 attempts \(the write failed\)/);
    expect(await owner.chatReviewReport.count()).toBe(0);

    // Tonight opens its own run.
    await line(B, "garansi?", "Garansi 1 bulan kak", -16);
    const tonight = await run(fake.client, {
      now: () => new Date("2026-11-18T12:00:00.000Z"),
    });
    expect(tonight).toMatchObject({ status: "working", reviewed: 1 });
    expect(await owner.chatReviewRun.count()).toBe(2);
  });

  it("gives up a stale run twelve hours past its deadline without another call", async () => {
    await line(A, "halo", "Halo kak", 3);
    const fake = byRole({ review: [answer([])], report: [emptyReport] });
    expect((await run(fake.client)).status).toBe("working");
    // Its deadline was 05:00 WIB (22:00 UTC); twelve hours on is 17:00 WIB.
    const r = await run(fake.client, {
      now: () => new Date("2026-11-18T10:00:00.000Z"),
    });
    expect(r.status).toBe("outside");
    expect(fake.of("report")).toHaveLength(0);
    const given = await owner.chatReviewRun.findFirstOrThrow();
    expect(given.status).toBe("DONE");
    expect(given.reason).toMatch(/12 hours after the window closed/);
  });

  it("asks for an unreadable report on the next two ticks, then finishes without one", async () => {
    await line(A, "halo", "Halo kak", 3);
    const fake = byRole({ review: [answer([])], report: [json({ nope: 1 })] });
    expect((await run(fake.client)).status).toBe("working");
    expect((await run(fake.client)).status).toBe("working");
    expect((await run(fake.client)).status).toBe("working");
    expect((await owner.chatReviewRun.findFirstOrThrow()).status).toBe(
      "RUNNING",
    );
    expect((await run(fake.client)).status).toBe("done");
    expect(fake.of("report")).toHaveLength(3);
    expect(await owner.chatReviewReport.count()).toBe(0);
    const r = await owner.chatReviewRun.findFirstOrThrow();
    expect(r.status).toBe("DONE");
    expect(r.reason).toMatch(/reporter's answer could not be read/);
  });

  it("writes the report on a later try when the first answer could not be read", async () => {
    await line(A, "halo", "Halo kak", 3);
    const fake = byRole({
      review: [answer([])],
      report: [json({ nope: 1 }), emptyReport],
    });
    await run(fake.client);
    expect((await run(fake.client)).status).toBe("working");
    expect((await run(fake.client)).status).toBe("done");
    expect(await owner.chatReviewReport.count()).toBe(1);
  });

  it("fails the night, with no other model, when the token is refused on the first call", async () => {
    await line(A, "halo", "Halo kak", 3);
    const { client, calls } = scripted(refuse(429));
    expect((await run(client)).status).toBe("failed");
    expect(calls).toHaveLength(1);
    const r = await owner.chatReviewRun.findFirstOrThrow();
    expect(r.status).toBe("FAILED");
    expect(r.reason).toMatch(/claude-sonnet-5-5/);
  });

  it("reviews with the model picked on /audit, sending effort only where it is taken", async () => {
    await line(A, "halo", "Halo kak", 3);
    await owner.appSetting.create({
      data: {
        key: "chatbot.reviewModel",
        value: "claude-haiku-4-5",
        updatedAt: NIGHT,
      },
    });
    const { client, calls } = scripted(answer([]));
    expect((await run(client)).status).toBe("working");
    expect(calls[0]!["model"]).toBe("claude-haiku-4-5");
    const config = calls[0]!["output_config"] as Record<string, unknown>;
    expect(config["effort"]).toBeUndefined();
    expect(config["format"]).toBeDefined();
    expect((await owner.chatReviewRun.findFirstOrThrow()).model).toBe(
      "claude-haiku-4-5",
    );
  });

  it("names the picked model when the token refuses it, and ignores a value off the list", async () => {
    await line(A, "halo", "Halo kak", 3);
    await owner.appSetting.create({
      data: { key: "chatbot.reviewModel", value: "gpt-4", updatedAt: NIGHT },
    });
    const { client, calls } = scripted(refuse(403));
    expect((await run(client)).status).toBe("failed");
    expect(calls[0]!["model"]).toBe("claude-sonnet-5-5");
    expect(
      (calls[0]!["output_config"] as Record<string, unknown>)["effort"],
    ).toBe("medium");
    expect((await owner.chatReviewRun.findFirstOrThrow()).reason).toMatch(
      /claude-sonnet-5-5 \(403\)\. Pick another reviewer model/,
    );
  });

  it("runs outside the window when 'Run the review now' was pressed, until a run started after it has ended", async () => {
    await line(A, "halo", "Halo kak", 3);
    const tick = (client: AgentClient) =>
      reviewTick({
        db: agent,
        logger,
        anthropic: {},
        client,
        now: () => DAY,
        maxChats: 10,
      });
    const { client, calls } = byRole({
      review: [answer([])],
      report: [emptyReport],
    });
    // Nothing asked: the day is outside the window.
    expect((await tick(client)).status).toBe("outside");
    await owner.appSetting.create({
      data: {
        key: "chatbot.reviewRequest",
        value: `7|${new Date(DAY.getTime() - 60_000).toISOString()}`,
        updatedAt: DAY,
      },
    });
    expect((await tick(client)).status).toBe("working");
    expect(calls).toHaveLength(1);
    expect((await tick(client)).status).toBe("done");
    // Answered: the next tick is back to the night window.
    expect((await tick(client)).status).toBe("outside");
    expect(await owner.chatReviewRun.count()).toBe(1);
  });

  it("pauses on a 429 and carries on after ten minutes", async () => {
    await line(A, "halo", "Halo kak", 3);
    await line(B, "halo", "Halo kak", 2);
    const fake = byRole({
      review: [answer([]), refuse(429), answer([])],
      report: [emptyReport],
    });
    const first = await run(fake.client);
    expect(first).toMatchObject({ status: "paused", reviewed: 1 });
    expect(await owner.chatReviewThread.count()).toBe(1);
    expect((await owner.chatReviewRun.findFirstOrThrow()).status).toBe(
      "RUNNING",
    );

    // Still within the ten minutes: no call at all.
    const during = await run(fake.client, {
      now: () => new Date(NIGHT.getTime() + 9 * 60_000),
    });
    expect(during.status).toBe("paused");
    expect(fake.calls).toHaveLength(2);

    const after = await run(fake.client, {
      now: () => new Date(NIGHT.getTime() + 10 * 60_000),
    });
    expect(after).toMatchObject({ status: "working", reviewed: 1 });
    expect(await owner.chatReviewThread.count()).toBe(2);
  });

  it("marks a flagged price shown by the POS lookup as rejected without asking the checker", async () => {
    await seedUnit("C02XYZ12345", 12_900_000n);
    await line(A, "air m1 ada?", "Ada kak, 12,9jt", 3, "bot", "DIJAWAB_AGEN", {
      units: ["C02XYZ12345"],
    });
    const fake = byRole({
      review: [
        answer([
          {
            category: "WRONG_FACT",
            severity: "BAD",
            message: "m1",
            quote: "12,9jt kak",
            suggestion: "The unit is sold; do not offer it.",
          },
        ]),
      ],
    });
    const r = await run(fake.client);
    expect(r).toMatchObject({ status: "working", reviewed: 1, flags: 0 });
    expect(fake.calls).toHaveLength(1);
    const flag = await owner.chatReviewFlag.findFirstOrThrow();
    expect(flag.checkVerdict).toBe("REJECTED");
    expect(flag.checkReason).toBe(
      "The figure was the POS price shown at the time.",
    );
    expect(flag.checkedAt).not.toBeNull();
    expect((await owner.chatReviewThread.findFirstOrThrow()).flagCount).toBe(0);
  });

  it("sends a flagged quote naming a unit to the checker even when its price was the lookup's", async () => {
    await seedUnit("C02XYZ12345", 12_900_000n);
    await line(
      A,
      "air m2 ada?",
      "Ada kak Air M1 12,9jt",
      3,
      "bot",
      "DIJAWAB_AGEN",
      {
        units: ["C02XYZ12345"],
      },
    );
    const fake = byRole({
      review: [
        answer([
          {
            category: "WRONG_FACT",
            severity: "BAD",
            message: "m1",
            quote: "Ada kak Air M1 12,9jt",
            suggestion: "The customer asked for an M2.",
          },
        ]),
      ],
      check: [
        json({
          verdicts: [
            { flag: "f1", verdict: "CONFIRMED", reason: "Asked for M2." },
          ],
        }),
      ],
    });
    const r = await run(fake.client);
    expect(r).toMatchObject({ status: "working", flags: 1 });
    expect(fake.of("check")).toHaveLength(1);
    // The lookup's unit and its own price are the checker's evidence.
    const evidence = fake.userOf(fake.of("check")[0]!);
    expect(evidence).toContain("C02XYZ12345");
    expect(evidence).toMatch(/12\.900\.000/);
    expect(await owner.chatReviewFlag.findFirstOrThrow()).toMatchObject({
      checkVerdict: "CONFIRMED",
      checkReason: "Asked for M2.",
    });
  });

  it("stops asking a checker model the token refuses, and leaves those flags unchecked", async () => {
    await line(A, "mau cari macbook", "Air 2014, 2,3jt", 5);
    await line(B, "mau cari macbook", "Air 2015, 2,9jt", 4);
    const fake = byRole({
      review: [
        answer([
          {
            category: "MISSED_SALE",
            severity: "BAD",
            message: "m1",
            quote: "Air",
            suggestion: "Ask first.",
          },
        ]),
      ],
      check: [refuse(403)],
    });
    const r = await run(fake.client);
    expect(r).toMatchObject({ status: "working", reviewed: 2, flags: 2 });
    expect(fake.of("check")).toHaveLength(1);
    const flags = await owner.chatReviewFlag.findMany();
    expect(flags).toHaveLength(2);
    for (const f of flags) expect(f.checkVerdict).toBeNull();
  });

  it("stores the checker's verdicts", async () => {
    await line(A, "mau cari macbook", "Air 2014, 2,3jt", 5);
    await line(A, "buat kuliah", "Siap kak 😊 buat kuliah jurusan apa?", 4);
    const fake = byRole({
      review: [
        answer([
          {
            category: "MISSED_SALE",
            severity: "BAD",
            message: "m1",
            quote: "Air 2014, 2,3jt",
            suggestion: "Ask what it is for before recommending.",
          },
          {
            category: "TONE",
            severity: "IMPROVE",
            message: "m2",
            quote: "Siap kak",
            suggestion: "Shorter.",
          },
          {
            category: "OTHER",
            severity: "GOOD",
            message: "m2",
            quote: "buat kuliah jurusan apa?",
            suggestion: "Asked about the need.",
          },
        ]),
      ],
      check: [
        json({
          verdicts: [
            {
              flag: "f1",
              verdict: "CONFIRMED",
              reason: "It recommended first.",
            },
            { flag: "f2", verdict: "REJECTED", reason: "Only taste." },
          ],
        }),
      ],
    });
    const r = await run(fake.client);
    // The GOOD mark is stored but is no fault; the rejected one does not count.
    expect(r).toMatchObject({ status: "working", reviewed: 1, flags: 1 });
    expect(fake.of("check")).toHaveLength(1);
    const checkPrompt = fake.userOf(fake.of("check")[0]!);
    expect(checkPrompt).toContain("Ask what it is for");
    expect(checkPrompt).not.toContain("Asked about the need");
    expect(checkPrompt).not.toContain(A);

    const flags = await owner.chatReviewFlag.findMany();
    const by = (s: string) => flags.find((f) => f.severity === s)!;
    expect(by("BAD")).toMatchObject({
      checkVerdict: "CONFIRMED",
      checkReason: "It recommended first.",
    });
    expect(by("IMPROVE")).toMatchObject({
      checkVerdict: "REJECTED",
      checkReason: "Only taste.",
    });
    expect(by("BAD").checkedAt).not.toBeNull();
    expect(by("GOOD")).toMatchObject({ checkVerdict: null, checkedAt: null });
    expect((await owner.chatReviewThread.findFirstOrThrow()).flagCount).toBe(1);
    expect((await owner.chatReviewRun.findFirstOrThrow()).flags).toBe(1);
  });

  it("leaves flags unchecked when the checker's answer cannot be read", async () => {
    await line(A, "mau cari macbook", "Air 2014, 2,3jt", 5);
    const fake = byRole({
      review: [
        answer([
          {
            category: "MISSED_SALE",
            severity: "BAD",
            message: "m1",
            quote: "Air 2014, 2,3jt",
            suggestion: "Ask first.",
          },
        ]),
      ],
      check: [
        () => ({
          content: [{ type: "text", text: "not json" }],
          usage: { input_tokens: 10, output_tokens: 1 },
          stop_reason: "end_turn",
        }),
      ],
    });
    const r = await run(fake.client);
    expect(r).toMatchObject({ status: "working", flags: 1 });
    const flag = await owner.chatReviewFlag.findFirstOrThrow();
    expect(flag).toMatchObject({ checkVerdict: null, checkedAt: null });
  });

  it("writes the report before finishing, with items linked to their chats", async () => {
    const staff = await owner.staff.create({
      data: {
        username: "ersen",
        name: "Ersen",
        role: "OWNER",
        canApprove: true,
        active: true,
        passwordHash: "unusable",
        createdAt: NIGHT,
      },
    });
    const kb = await owner.agentKnowledge.create({
      data: {
        question: "Garansi berapa lama?",
        answer: "Garansi 1 bulan kak",
        createdById: staff.id,
        createdAt: NIGHT,
        updatedAt: NIGHT,
      },
    });
    // Last night's report, with a knowledge answer applied since.
    const lastRun = await owner.chatReviewRun.create({
      data: {
        startedAt: new Date(NIGHT.getTime() - 24 * 3_600_000),
        finishedAt: new Date(NIGHT.getTime() - 23 * 3_600_000),
        model: "claude-sonnet-5-5",
        status: "DONE",
      },
    });
    const lastReport = await owner.chatReviewReport.create({
      data: {
        runId: lastRun.id,
        insights: "",
        wentWell: "",
        wentWrong: "",
        createdAt: lastRun.finishedAt!,
        items: {
          create: [
            {
              sortOrder: 0,
              kind: "PROPOSAL",
              proposalKind: "KB",
              text: "Answer the warranty question.",
              status: "APPLIED",
            },
            {
              sortOrder: 1,
              kind: "PROPOSAL",
              proposalKind: "RULE",
              text: "Still waiting for a decision.",
            },
          ],
        },
      },
      include: { items: { orderBy: { sortOrder: "asc" } } },
    });
    const applied = lastReport.items[0]!;
    const open = lastReport.items[1]!;

    const m1 = await line(A, "garansi?", "Garansi 3 bulan kak", 3);
    const fake = byRole({
      review: [
        answer([
          {
            category: "WRONG_FACT",
            severity: "BAD",
            message: "m1",
            quote: "Garansi 3 bulan kak",
            suggestion: "The warranty is one month.",
          },
          {
            category: "OTHER",
            severity: "GOOD",
            message: "m1",
            quote: "Garansi 3 bulan kak",
            suggestion: "Answered at once.",
          },
        ]),
      ],
      check: [
        json({
          verdicts: [{ flag: "f1", verdict: "CONFIRMED", reason: "K1." }],
        }),
      ],
      report: [
        json({
          insights: "1 chat got the warranty wrong.",
          wentWell: "Quick answers.",
          wentWrong: "A wrong warranty term.",
          items: [
            { kind: "WRONG", text: "Said three months.", chats: ["c1"] },
            {
              kind: "PROPOSAL",
              proposalKind: "KB",
              text: "Make the warranty answer clearer.",
              question: "Garansinya berapa lama kak?",
              answer: "Garansi 1 bulan ya kak 😊",
              knowledge: "K1",
              chats: ["c1"],
            },
          ],
          recurred: [
            { item: applied.id, recurred: true },
            { item: open.id, recurred: true },
          ],
        }),
      ],
    });
    expect((await run(fake.client)).status).toBe("working");
    expect(await owner.chatReviewReport.count()).toBe(1);
    expect((await run(fake.client)).status).toBe("done");

    const reportPrompt = fake.userOf(fake.of("report")[0]!);
    expect(reportPrompt).toContain("The warranty is one month.");
    expect(reportPrompt).toContain("Answered at once.");
    expect(reportPrompt).toContain("K1: Q: Garansi berapa lama?");
    expect(reportPrompt).toContain(applied.id);
    expect(reportPrompt).not.toContain(open.id);
    expect(reportPrompt).not.toContain(A);

    const runRow = await owner.chatReviewRun.findFirstOrThrow({
      where: { id: { not: lastRun.id } },
    });
    expect(runRow.status).toBe("DONE");
    const report = await owner.chatReviewReport.findUniqueOrThrow({
      where: { runId: runRow.id },
      include: {
        items: { orderBy: { sortOrder: "asc" }, include: { threads: true } },
      },
    });
    expect(report.insights).toBe("1 chat got the warranty wrong.");
    expect(report.items.map((i) => i.kind)).toEqual(["WRONG", "PROPOSAL"]);
    expect(report.items[1]).toMatchObject({
      proposalKind: "KB",
      question: "Garansinya berapa lama kak?",
      knowledgeId: kb.id,
      status: "OPEN",
    });
    for (const item of report.items)
      expect(item.threads).toEqual([
        expect.objectContaining({ from: A, messageId: m1.id }),
      ]);
    expect(
      (
        await owner.chatReviewItem.findUniqueOrThrow({
          where: { id: applied.id },
        })
      ).recurred,
    ).toBe(true);
    // Not sent, so not updated, whatever the model wrote back.
    expect(
      (await owner.chatReviewItem.findUniqueOrThrow({ where: { id: open.id } }))
        .recurred,
    ).toBeNull();
  });

  it("retries the report after a 429 instead of finishing without one", async () => {
    await line(A, "halo", "Halo kak", 3);
    const fake = byRole({
      review: [answer([])],
      report: [refuse(429), emptyReport],
    });
    expect((await run(fake.client)).status).toBe("working");
    expect((await run(fake.client)).status).toBe("paused");
    expect(await owner.chatReviewReport.count()).toBe(0);
    expect((await owner.chatReviewRun.findFirstOrThrow()).status).toBe(
      "RUNNING",
    );
    expect(
      (
        await run(fake.client, {
          now: () => new Date(NIGHT.getTime() + 5 * 60_000),
        })
      ).status,
    ).toBe("paused");
    expect(fake.of("report")).toHaveLength(1);
    expect(
      (
        await run(fake.client, {
          now: () => new Date(NIGHT.getTime() + 11 * 60_000),
        })
      ).status,
    ).toBe("done");
    expect(await owner.chatReviewReport.count()).toBe(1);
    expect((await owner.chatReviewRun.findFirstOrThrow()).status).toBe("DONE");
  });

  it("tells a quote that names a unit or a spec from a bare price", () => {
    for (const q of [
      "Ada kak Air M1 12,9jt",
      "yang 13 inch 9jt",
      "8/256 cuma 7,5jt",
      "16GB 14jt",
      "baterai 91%",
      "batere masih bagus, 8jt",
      "BH 91 kak, 8jt",
      "SSD 256 kak 7jt",
      "RAM 8 aja 6,5jt",
      "i5 4,2jt",
    ])
      expect(namesUnitOrSpec(q), q).toBe(true);
    for (const q of ["12,9jt kak", "Ada kak, 11,5jt", "Siap kak 😊"])
      expect(namesUnitOrSpec(q), q).toBe(false);
  });

  it("reads one chat a tick by default", () => {
    expect(REVIEW_PER_TICK).toBe(1);
  });

  it("gives the reporter its own, longer limit than a chat's review", () => {
    const seen: number[] = [];
    const base = {
      messages: { create: async () => ({}) },
    } as unknown as AgentClient;
    const made = reviewClients(base, (client, guard) => {
      seen.push(guard?.timeoutMs ?? 0);
      return client;
    });
    expect(made.call).toBe(base);
    expect(seen).toEqual([REVIEW_CALL_TIMEOUT_MS, REPORT_CALL_TIMEOUT_MS]);
    expect(REPORT_CALL_TIMEOUT_MS).toBeGreaterThan(REVIEW_CALL_TIMEOUT_MS);
  });

  it("asks the reporter's client for the report, the chat client for the rest", async () => {
    await line(A, "halo", "Halo kak", 3);
    const chats = byRole({ review: [answer([])] });
    const reporter = byRole({ report: [emptyReport] });
    expect(
      (await run(chats.client, { reportClient: reporter.client })).status,
    ).toBe("working");
    expect(
      (await run(chats.client, { reportClient: reporter.client })).status,
    ).toBe("done");
    expect(chats.of("report")).toHaveLength(0);
    expect(reporter.of("report")).toHaveLength(1);
    expect(reporter.of("review")).toHaveLength(0);
    expect(await owner.chatReviewReport.count()).toBe(1);
  });

  it("records a failed night when there is no credential", async () => {
    await line(A, "halo", "Halo kak", 3);
    expect((await run(null)).status).toBe("failed");
    expect((await owner.chatReviewRun.findFirstOrThrow()).reason).toMatch(
      /no Anthropic credential/,
    );
  });

  it("is allowed nothing it does not need: no DELETE for the agent", async () => {
    const rows = await agent.$queryRaw<Array<{ can: boolean }>>`
      SELECT has_table_privilege('"ChatReviewFlag"', 'DELETE') AS can`;
    expect(rows[0]?.can).toBe(false);
  });
});
