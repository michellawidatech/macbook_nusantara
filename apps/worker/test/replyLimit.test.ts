/**
 * The bot answers three times per conversation, then a person takes over;
 * a chat left unanswered by staff for ten minutes goes to the owner (owner,
 * 2026-12-20). Run as the worker's own role.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient, truncateAll } from "@nusantara/db";
import { LIMIT_LINE, ESCALATION_NUMBER } from "@nusantara/agent";
import { handOverAtLimit } from "../src/draft.js";
import { escalatePass } from "../src/escalatePass.js";

const URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";
const asRole = (role: string) => {
  const u = new globalThis.URL(URL);
  u.username = role;
  u.password = "";
  return u.toString();
};

const CUSTOMER = "628111000777";
const MIN = 60_000;
let owner: PrismaClient;
let agent: PrismaClient;
let seq = 0;

const logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
} as never;

beforeAll(async () => {
  owner = new PrismaClient({ datasourceUrl: URL });
  agent = new PrismaClient({ datasourceUrl: asRole("nusantara_agent") });
});
afterAll(async () => {
  await truncateAll(owner);
  await owner.$disconnect();
  await agent.$disconnect();
});
beforeEach(async () => {
  await truncateAll(owner);
});

/** One customer line; answered by the bot at `answeredAt` when given. */
async function line(
  at: Date,
  opts: {
    answeredAt?: Date;
    status?: "BARU" | "DIJAWAB_AGEN" | "PERLU_STAF" | "DIJAWAB_STAF";
    byBot?: boolean;
    from?: string;
  } = {},
) {
  seq += 1;
  return owner.waMessage.create({
    data: {
      waMessageId: `wamid.RL${seq}`,
      from: opts.from ?? CUSTOMER,
      name: "Budi",
      text: `pesan ${seq}`,
      msgType: "text",
      ts: at,
      direction: "IN",
      status: opts.status ?? (opts.answeredAt ? "DIJAWAB_AGEN" : "BARU"),
      entities: {},
      answeredByAgent: opts.byBot ?? Boolean(opts.answeredAt),
      ...(opts.answeredAt
        ? { answeredAt: opts.answeredAt, replyText: "balasan bot" }
        : {}),
    },
  });
}

/** `n` bot-answered turns, the last one minutes before `now`. */
async function botTurns(n: number, now: Date, startMinAgo = 30) {
  for (let i = 0; i < n; i += 1) {
    const at = new Date(now.getTime() - (startMinAgo - i * 5) * MIN);
    await line(at, { answeredAt: new Date(at.getTime() + 10_000) });
  }
}

const toCustomer = () =>
  owner.outbox.findMany({
    where: { payload: { path: ["to"], equals: CUSTOMER } },
  });

describe("the bot's three replies", () => {
  it("hands the fourth message to staff with one line, then stays quiet", async () => {
    const now = new Date();
    await botTurns(3, now);
    const fourth = await line(new Date(now.getTime() - 30_000));

    expect(await handOverAtLimit(agent, CUSTOMER, { now })).toBe(true);
    const row = await owner.waMessage.findUniqueOrThrow({
      where: { id: fourth.id },
    });
    expect(row.status).toBe("PERLU_STAF");
    expect(row.replyText).toBeTruthy();
    expect(row.entities).toMatchObject({ handoff: { forcedBy: "limit" } });
    const sent = await toCustomer();
    expect(sent).toHaveLength(1);
    expect((sent[0]!.payload as { body: string }).body).toContain(
      "aku sambungin ke tim kami",
    );
    expect(LIMIT_LINE).toContain("aku sambungin ke tim kami");
    expect(
      await owner.chatAction.count({
        where: { from: CUSTOMER, status: "OPEN" },
      }),
    ).toBe(1);

    // The customer writes again: handed over, nothing more said to them.
    const fifth = await line(new Date(now.getTime() - 10_000));
    expect(await handOverAtLimit(agent, CUSTOMER, { now })).toBe(true);
    expect(
      (await owner.waMessage.findUniqueOrThrow({ where: { id: fifth.id } }))
        .status,
    ).toBe("PERLU_STAF");
    expect(await toCustomer()).toHaveLength(1);
  });

  it("lets the bot answer while it has replies left", async () => {
    const now = new Date();
    await botTurns(2, now);
    const third = await line(new Date(now.getTime() - 30_000));
    expect(await handOverAtLimit(agent, CUSTOMER, { now })).toBe(false);
    expect(
      (await owner.waMessage.findUniqueOrThrow({ where: { id: third.id } }))
        .status,
    ).toBe("BARU");
  });

  it("counts a turn of several lines once, and not a colleague's replies", async () => {
    const now = new Date();
    const at = new Date(now.getTime() - 20 * MIN);
    const answered = new Date(at.getTime() + 10_000);
    // One burst of three lines, one bot reply.
    await line(at, { answeredAt: answered });
    await line(new Date(at.getTime() + 1_000), { answeredAt: answered });
    await line(new Date(at.getTime() + 2_000), { answeredAt: answered });
    // A colleague's reply.
    await line(new Date(now.getTime() - 10 * MIN), {
      answeredAt: new Date(now.getTime() - 9 * MIN),
      status: "DIJAWAB_STAF",
      byBot: false,
    });
    await line(new Date(now.getTime() - 30_000));
    expect(await handOverAtLimit(agent, CUSTOMER, { now })).toBe(false);
  });

  it("starts over after a day, and after a tester's /new", async () => {
    const now = new Date();
    // Three turns yesterday.
    await botTurns(3, now, 26 * 60);
    await line(new Date(now.getTime() - 30_000));
    expect(await handOverAtLimit(agent, CUSTOMER, { now })).toBe(false);

    await truncateAll(owner);
    await botTurns(3, now);
    // `/new`, answered two minutes ago (reset.ts stamps it so).
    const reset = await line(new Date(now.getTime() - 3 * MIN), {
      answeredAt: new Date(now.getTime() - 2 * MIN),
    });
    await owner.waMessage.update({
      where: { id: reset.id },
      data: { intent: "sistem:reset" },
    });
    await line(new Date(now.getTime() - 30_000));
    expect(await handOverAtLimit(agent, CUSTOMER, { now })).toBe(false);
  });
});

describe("escalating to the owner", () => {
  it("alerts the owner once for a hand-over unanswered for ten minutes", async () => {
    const now = new Date();
    await line(new Date(now.getTime() - 11 * MIN), { status: "PERLU_STAF" });
    expect(
      (await escalatePass({ db: agent, logger, now: () => now })).escalated,
    ).toBe(1);
    const rows = await owner.outbox.findMany();
    expect(rows).toHaveLength(1);
    const p = rows[0]!.payload as {
      to: string;
      body: string;
      escalateFor: string;
    };
    expect(p.to).toBe(ESCALATION_NUMBER);
    expect(p.escalateFor).toBe(CUSTOMER);
    expect(p.body).toContain(
      "Belum dibalas staf 11 menit — Budi (628111000777)",
    );
    expect(p.body).toContain(`/chat?phone=${CUSTOMER}`);

    // The next tick: still once.
    const later = new Date(now.getTime() + 2 * MIN);
    expect(
      (await escalatePass({ db: agent, logger, now: () => later })).escalated,
    ).toBe(0);
  });

  it("waits the full ten minutes, and leaves answered chats and old ones alone", async () => {
    const now = new Date();
    await line(new Date(now.getTime() - 5 * MIN), { status: "PERLU_STAF" });
    await line(new Date(now.getTime() - 30 * MIN), {
      from: "628111000888",
      status: "DIJAWAB_STAF",
      answeredAt: new Date(now.getTime() - 25 * MIN),
      byBot: false,
    });
    await line(new Date(now.getTime() - 5 * 60 * MIN), {
      from: "628111000999",
      status: "PERLU_STAF",
    });
    expect(
      (await escalatePass({ db: agent, logger, now: () => now })).escalated,
    ).toBe(0);
  });

  it("counts a chat whose bot is off as waiting on staff", async () => {
    const now = new Date();
    await owner.waThreadMemory.create({
      data: {
        from: CUSTOMER,
        summaryTurns: 0,
        clarifyCount: 0,
        updatedAt: new Date(),
        autoReply: false,
      },
    });
    await line(new Date(now.getTime() - 12 * MIN));
    const result = await escalatePass({
      db: agent,
      logger,
      now: () => now,
      to: "628123123123",
    });
    expect(result.escalated).toBe(1);
    expect(await owner.outbox.findFirstOrThrow()).toMatchObject({
      payload: { to: "628123123123" },
    });
  });
});
