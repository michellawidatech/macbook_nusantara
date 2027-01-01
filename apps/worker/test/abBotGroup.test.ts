/**
 * The A/B test's BOT group (2027-01-01) is answered in full. Production's
 * memory rows say `autoReply = false` with nobody named on them (a blanket
 * switch-off, and the column's default), which would silence the group after
 * one reply — so in a BOT chat only a PERSON's switch-off counts, and the
 * three-reply limit does not apply. Every pass run as the worker's own role,
 * with the rules bot (no model) doing the answering.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient, truncateAll } from "@nusantara/db";
import { createLogger } from "@nusantara/logging";
import { AB_KEYS, abBucket } from "@nusantara/domain";
import { draftPass } from "../src/draft.js";
import { escalatePass } from "../src/escalatePass.js";
import { followUpPass } from "../src/followUp.js";
import { stalePass } from "../src/stale.js";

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
/** Tuesday 29 December 2026, 10:00 Jakarta. */
const START = new Date("2026-12-29T03:00:00.000Z");
const AGENT_STAFF = "staff_agent";
const PERSON = "s1";
const MIN = 60_000;
/** The customers' first line. */
const T0 = new Date(START.getTime() + 60 * MIN);
const after = (min: number) => new Date(T0.getTime() + min * MIN);
let owner: PrismaClient;
let agent: PrismaClient;
let seq = 0;

/** A number whose bucket is below / at-or-above 25 for this test. */
function numberIn(below: boolean): string {
  for (let i = 0; ; i++) {
    const n = `62811${String(1_000_000 + i)}`;
    if (abBucket(n, START.toISOString()) < 25 === below) return n;
  }
}
const BOT = numberIn(true);
const STAFF = numberIn(false);

beforeAll(async () => {
  owner = new PrismaClient({ datasources: { db: { url: URL } } });
  agent = new PrismaClient({
    datasources: { db: { url: asRole("nusantara_agent") } },
  });
});
afterAll(async () => {
  await truncateAll(owner);
  await owner.$disconnect();
  await agent.$disconnect();
});
beforeEach(async () => {
  await truncateAll(owner);
  for (const [id, username, active] of [
    [AGENT_STAFF, "agent", false],
    [PERSON, "dina", true],
  ] as const)
    await owner.staff.create({
      data: {
        id,
        username,
        name: username,
        role: "STAFF",
        canApprove: false,
        active,
        passwordHash: "unusable",
        createdAt: START,
      },
    });
  for (const [key, value] of [
    [AB_KEYS.start, START.toISOString()],
    [AB_KEYS.pct, "25"],
    [AB_KEYS.cap, "10"],
  ] as const)
    await owner.appSetting.create({ data: { key, value, updatedAt: START } });
});

async function say(
  from: string,
  at: Date,
  opts: { text?: string; answeredAt?: Date; status?: "PERLU_STAF" } = {},
) {
  seq += 1;
  return owner.waMessage.create({
    data: {
      waMessageId: `wamid.BG${seq}`,
      from,
      name: "Budi",
      text: opts.text ?? "halo kak",
      msgType: "text",
      ts: at,
      direction: "IN",
      status: opts.status ?? (opts.answeredAt ? "DIJAWAB_AGEN" : "BARU"),
      entities: {},
      answeredByAgent: Boolean(opts.answeredAt),
      ...(opts.answeredAt
        ? { answeredAt: opts.answeredAt, replyText: "balasan bot" }
        : {}),
    },
  });
}

/** The chat's memory row as production has it: off, and by default. */
const switchedOff = (from: string, byId: string | null = null) =>
  owner.waThreadMemory.create({
    data: {
      from,
      summaryTurns: 0,
      clarifyCount: 0,
      autoReply: false,
      autoReplyById: byId,
      ...(byId ? { autoReplyAt: START } : {}),
      updatedAt: START,
    },
  });

const row = (id: string) =>
  owner.waMessage.findUniqueOrThrow({ where: { id } });

const sentTo = (to: string) =>
  owner.outbox.count({ where: { payload: { path: ["to"], equals: to } } });

const pass = (at: Date) =>
  draftPass({
    db: agent,
    logger,
    anthropic: {},
    debounceMs: 8_000,
    maxDraftsPerTick: 5,
    agentStaffId: AGENT_STAFF,
    now: () => at,
  });

describe("the draft pass", () => {
  it("answers a bot-group chat whose memory row says off by default", async () => {
    await switchedOff(BOT);
    const m = await say(BOT, T0);
    await pass(after(2));
    expect((await row(m.id)).status).toBe("DIJAWAB_AGEN");
  });

  it("leaves it alone once a person switched it off", async () => {
    await switchedOff(BOT, PERSON);
    const m = await say(BOT, T0);
    await pass(after(2));
    expect((await row(m.id)).status).toBe("BARU");
    expect(await sentTo(BOT)).toBe(0);
  });

  it("does not hand a bot-group chat over at the reply limit", async () => {
    await switchedOff(BOT);
    for (let i = 0; i < 3; i += 1)
      await say(BOT, after(i * 5), { answeredAt: after(i * 5 + 1) });
    const fourth = await say(BOT, after(20));
    await pass(after(22));
    expect((await row(fourth.id)).status).toBe("DIJAWAB_AGEN");
  });

  it("keeps a default switch-off for a chat from before the test", async () => {
    await switchedOff(BOT);
    await say(BOT, new Date(START.getTime() - 60 * MIN), {
      answeredAt: new Date(START.getTime() - 59 * MIN),
    });
    const m = await say(BOT, T0);
    await pass(after(2));
    expect((await row(m.id)).status).toBe("BARU");
    expect(await sentTo(BOT)).toBe(0);
  });

  it("still never answers the staff group", async () => {
    await switchedOff(STAFF);
    const m = await say(STAFF, T0);
    await pass(after(2));
    expect((await row(m.id)).status).toBe("BARU");
    expect(await sentTo(STAFF)).toBe(0);
  });
});

describe("the watchdog", () => {
  const stale = () =>
    stalePass({ db: agent, logger, now: () => after(4), startedAt: START });

  it("rescues a stuck bot-group chat", async () => {
    await switchedOff(BOT);
    const m = await say(BOT, T0);
    expect(await stale()).toEqual({ rescued: 1, withStaff: 0 });
    expect((await row(m.id)).status).toBe("PERLU_STAF");
    expect(await sentTo(BOT)).toBe(1);
  });

  it("leaves one a person switched off to that person", async () => {
    await switchedOff(BOT, PERSON);
    await say(BOT, T0);
    expect(await stale()).toEqual({ rescued: 0, withStaff: 1 });
    expect(await sentTo(BOT)).toBe(0);
  });
});

describe("escalating to the owner", () => {
  const escalated = async () =>
    (
      await escalatePass({
        db: agent,
        logger,
        now: () => after(12),
        to: "628123123123",
      })
    ).escalated;

  it("does not count a waiting line the bot is about to answer", async () => {
    await switchedOff(BOT);
    await say(BOT, T0);
    expect(await escalated()).toBe(0);
  });

  it("still counts a bot-group chat handed over to staff", async () => {
    await switchedOff(BOT);
    await say(BOT, T0, { status: "PERLU_STAF" });
    expect(await escalated()).toBe(1);
  });

  it("counts one a person switched off", async () => {
    await switchedOff(BOT, PERSON);
    await say(BOT, T0);
    expect(await escalated()).toBe(1);
  });
});

describe("the follow-ups", () => {
  /** A visit tomorrow at this time: the day-before reminder is due. */
  const visit = (phone = BOT) =>
    owner.reservation.create({
      data: {
        phone: `+${phone}`,
        status: "TERJADWAL",
        source: "AGEN",
        scheduledFor: new Date(after(30).getTime() + 23 * 60 * MIN),
        createdAt: new Date(START.getTime() - 48 * 60 * MIN),
      },
    });

  const reminded = async () =>
    (
      await followUpPass({
        db: agent,
        logger,
        transport: "cloud",
        now: () => after(30),
      })
    ).reminded;

  it("reminds a bot-group visit despite the default switch-off", async () => {
    await switchedOff(BOT);
    await say(BOT, T0, { answeredAt: after(1) });
    await visit();
    expect(await reminded()).toBe(1);
  });

  it("does not once a person switched the chat off", async () => {
    await switchedOff(BOT, PERSON);
    await say(BOT, T0, { answeredAt: after(1) });
    await visit();
    expect(await reminded()).toBe(0);
  });

  it("writes nothing to a staff-group visit with no memory row", async () => {
    await say(STAFF, T0, { answeredAt: after(1) });
    await visit(STAFF);
    expect(await reminded()).toBe(0);
    expect(await sentTo(STAFF)).toBe(0);
  });

  /** One unit on the shelf, or held. */
  async function shelf(status: "TERSEDIA" | "DIRESERVASI") {
    await owner.location.create({
      data: {
        id: "loc_g",
        code: "01",
        name: "Toko",
        kind: "TOKO",
        active: true,
        sortOrder: 1,
      },
    });
    await owner.category.create({
      data: {
        id: "cat_g",
        name: "MacBook",
        sortOrder: 1,
        marginMode: "PCT",
        marginMin: 5n,
        marginMax: 30n,
        createdAt: START,
      },
    });
    await owner.catalogModel.create({
      data: {
        id: "mdl_g",
        categoryId: "cat_g",
        name: "MacBook Air M2",
        archived: false,
        createdAt: START,
      },
    });
    await owner.sku.create({
      data: {
        id: "sku_g",
        modelId: "mdl_g",
        code: "G1",
        name: "MacBook Air M2",
        variantLabel: "8/256",
        price: 11_000_000n,
        landed: 1n,
        archived: false,
        createdAt: START,
      },
    });
    await owner.unit.create({
      data: {
        id: "u_g",
        serial: "SERG",
        skuId: "sku_g",
        status,
        locationId: "loc_g",
        buy: 1n,
        landed: 1n,
        grade: "A",
        intakeAt: START,
        version: 1,
      },
    });
  }

  /** A quiet hot lead who asked about a unit 21 hours ago. */
  async function lead(
    from: string,
    memory: () => Promise<unknown>,
  ): Promise<number> {
    await shelf("TERSEDIA");
    await memory();
    const asked = await say(from, T0, { answeredAt: after(1) });
    await owner.waMessage.update({
      where: { id: asked.id },
      data: { entities: { units: ["SERG"] } },
    });
    await owner.waThreadMemory.update({
      where: { from },
      data: { leadScore: 80, leadAt: T0 },
    });
    return (
      await followUpPass({
        db: agent,
        logger,
        transport: "cloud",
        now: () => after(21 * 60),
      })
    ).nudged;
  }

  it("nudges a quiet bot-group lead", async () => {
    expect(await lead(BOT, () => switchedOff(BOT))).toBe(1);
  });

  it("does not nudge one a person switched off", async () => {
    expect(await lead(BOT, () => switchedOff(BOT, PERSON))).toBe(0);
  });

  it("does not nudge a staff-group lead whose switch says on", async () => {
    const on = () =>
      owner.waThreadMemory.create({
        data: {
          from: STAFF,
          summaryTurns: 0,
          clarifyCount: 0,
          autoReply: true,
          updatedAt: START,
        },
      });
    expect(await lead(STAFF, on)).toBe(0);
  });

  /** A DP hold that runs out in 20 hours, paid two days before the test. */
  async function dpReminded(phone: string): Promise<number> {
    await shelf("DIRESERVASI");
    await owner.paymentMethod.create({
      data: {
        id: "pm_g",
        code: "TRANSFER",
        label: "Transfer",
        builtIn: true,
        forPo: true,
        forSale: true,
        active: true,
        sortOrder: 1,
        createdAt: START,
      },
    });
    await owner.reservation.create({
      data: {
        id: "rv_g",
        phone: `+${phone}`,
        status: "TERJADWAL",
        source: "STAF",
        createdAt: START,
        heldUntil: new Date(after(30).getTime() + 20 * 60 * MIN),
        items: { create: { unitId: "u_g", skuId: "sku_g", qty: 1 } },
      },
    });
    const paid = new Date(START.getTime() - 48 * 60 * MIN);
    await owner.payment.create({
      data: {
        reservationId: "rv_g",
        direction: "MASUK",
        methodId: "pm_g",
        amount: 500_000n,
        status: "LUNAS",
        paidAt: paid,
        recordedAt: paid,
        staffId: PERSON,
      },
    });
    await say(phone, T0, { answeredAt: after(1) });
    const result = await followUpPass({
      db: agent,
      logger,
      transport: "cloud",
      now: () => after(30),
    });
    return result.dpReminded ?? 0;
  }

  it("reminds a bot-group DP hold despite the default switch-off", async () => {
    await switchedOff(BOT);
    expect(await dpReminded(BOT)).toBe(1);
  });

  it("sends no DP reminder once a person switched the chat off", async () => {
    await switchedOff(BOT, PERSON);
    expect(await dpReminded(BOT)).toBe(0);
  });

  it("sends a staff-group DP hold no reminder", async () => {
    expect(await dpReminded(STAFF)).toBe(0);
    expect(await sentTo(STAFF)).toBe(0);
  });
});
