/**
 * The rules-first bot end to end, with the POS answered by a fake dispatcher
 * and NO model: the owner's ask (2026-10-15) is that everything a rule can do
 * is done without AI, so most of these tests have no client at all.
 */

import { describe, expect, it } from "vitest";
import type { PrismaClient } from "@nusantara/db";
import {
  routeMessage,
  runRules,
  visitReplyTurn,
  type AgentCapabilities,
  type ConverseResult,
  type RulesInput,
  type ToolContext,
} from "../src/index.js";
import { knowledgeBase } from "../src/knowledge.js";

/** Thursday 15 October 2026, 10:00 Jakarta — the shop is open. */
const NOW = new Date("2026-10-15T03:00:00.000Z");
const LIVE = {
  stock: true,
  price: true,
  reserve: true,
  photos: true,
} as AgentCapabilities;

const MBP = {
  serial: "C02MBP16M3",
  model: "MacBook Pro 16 M3",
  variant: "18/512",
  grade: "A",
  price: "Rp 32.500.000",
  // QC photographed it: the reply may offer to show them (2026-10-27).
  photos: 3,
};
const AIR = {
  serial: "C02AIRM2XX",
  model: "MacBook Air M2",
  variant: "8/256",
  grade: "B",
  price: "Rp 11.900.000",
  photos: 2,
};

const KB = knowledgeBase([
  {
    id: "k1",
    question: "Garansi berapa lama?",
    answer: "Garansi toko 1 bulan ya kak 😊",
  },
]);

function pos(answers: Record<string, unknown>) {
  const asked: Array<{ name: string; args: Record<string, unknown> }> = [];
  return {
    asked,
    dispatch: async (name: string, args: unknown) => {
      asked.push({ name, args: args as Record<string, unknown> });
      return answers[name] ?? { error: "not scripted" };
    },
  };
}

function input(
  text: string,
  p: ReturnType<typeof pos>,
  over: Partial<RulesInput> = {},
): RulesInput {
  const ctx: ToolContext = {
    from: "628111000911",
    now: NOW,
    capabilities: LIVE,
    reserve: { write: {} as PrismaClient, staffId: "staff_agent" },
    profile: { write: {} as PrismaClient },
    writesUsed: new Set(),
  };
  return {
    db: {} as PrismaClient,
    ctx,
    text,
    knowledge: KB,
    capabilities: LIVE,
    dispatch: p.dispatch,
    route: routeMessage(text, { capabilities: LIVE }),
    known: {
      name: null,
      usage: false,
      preferences: false,
      budget: false,
      apps: false,
    },
    proposalOpen: false,
    lastShown: [],
    leadThreshold: 60,
    ...over,
  };
}

const run = (text: string, p = pos({}), over: Partial<RulesInput> = {}) =>
  runRules(input(text, p, over));

describe("answered by rules, with no AI at all", () => {
  it("greets", async () => {
    const out = await run("halo kak");
    expect(out.reply).toMatch(/^Halo kak/);
    expect(out.usedAi).toBe(false);
    expect(out.costMicros).toBe(0);
  });

  it("recommends what is on the shelf, with prices, and remembers what was shown", async () => {
    const p = pos({
      search_stock: { matched: 1, units: [MBP] },
      unit_photos: { found: true, ...MBP, photoIds: ["p1", "p2"] },
    });
    const out = await run("kak ada macbook pro 16 m3?", p);
    expect(p.asked.find((a) => a.name === "search_stock")?.args).toMatchObject({
      query: "macbook pro m3 16",
    });
    // Nothing known about them: the cheapest, said as such (2026-11-06), in
    // the owner's shape (2026-11-18).
    expect(out.reply).toContain(
      "Ada kak, Pro 16 M3 mulus, 32,5jt, soalnya harganya paling terjangkau",
    );
    expect(out.shown).toEqual([MBP.serial]);
    expect(out.handoff).toBeUndefined();
    // No photos with a recommendation (owner, 2026-11-16 — this REVERSES
    // 2026-10-28's "send them"); it leaves room rather than asking.
    expect(out.photos).toBeUndefined();
    expect(p.asked.map((a) => a.name)).not.toContain("unit_photos");
    expect(out.reply).not.toContain("Mau lihat fotonya");
    expect(
      out.reply.endsWith(
        "Gimana kakk? Kakak juga bisa lihat unitnya langsung di toko kita 😊",
      ),
    ).toBe(true);
    expect(out.reply).not.toContain("buat apa kak");
  });

  it("searches a budget as a ceiling and saves it as a range", async () => {
    const p = pos({
      search_stock: { matched: 2, units: [AIR] },
      remember_customer: { saved: true },
    });
    await run("budget 12-15jt buat kuliah, ada?", p);
    expect(
      p.asked.find((a) => a.name === "remember_customer")?.args,
    ).toMatchObject({
      budget_min: 12_000_000,
      budget_max: 15_000_000,
      usage: "school",
    });
    expect(p.asked.find((a) => a.name === "search_stock")?.args).toMatchObject({
      minPrice: 12_000_000,
      maxPrice: 15_000_000,
      sort: "priciest",
    });
  });

  it("prices the second unit it just showed", async () => {
    const p = pos({
      check_serial: { found: true, available: true, ...AIR },
    });
    const out = await run("yang kedua berapa kak?", p, {
      lastShown: [MBP.serial, AIR.serial],
    });
    expect(p.asked[0]).toMatchObject({
      name: "check_serial",
      args: { serial: AIR.serial },
    });
    expect(out.reply).toBe(
      "Yang ini Air M2 8/256 ada lecet tipis, 11,9jt kak 😊\n\nGimana kakk? Kakak juga bisa lihat unitnya langsung di toko kita 😊",
    );
  });

  it("sends the photos of the unit just shown", async () => {
    const p = pos({
      unit_photos: {
        found: true,
        ...MBP,
        photoIds: ["p1", "p2"],
      },
    });
    const out = await run("minta fotonya kak", p, { lastShown: [MBP.serial] });
    expect(out.photos).toEqual(["p1", "p2"]);
  });

  it("asks for what a booking still needs", async () => {
    const out = await run("mau booking dong kak", pos({}), {
      lastShown: [MBP.serial],
    });
    expect(out.reply).toContain("atas nama siapa");
    expect(out.reply).toContain("hari apa jam berapa");
    expect(out.reply).not.toContain("unit yang mau dilihat");
  });

  it("files a visit REQUEST and says the team will confirm (2026-10-27)", async () => {
    const p = pos({
      propose_reservation: {
        ok: true,
        requested: true,
        requestId: "req_1",
        when: "2026-10-16 14:00",
        custName: "Budi",
        units: [MBP],
      },
      remember_customer: { saved: true },
    });
    const out = await run("besok jam 2 saya ke toko, atas nama Budi", p, {
      lastShown: [MBP.serial],
    });
    expect(p.asked.find((a) => a.name === "propose_reservation")?.args).toEqual(
      {
        serials: MBP.serial,
        when: "2026-10-16T14:00",
        custName: "Budi",
        keep: false,
      },
    );
    expect(out.reply).toContain("Siap kak, aku catat ya");
    expect(out.reply).toContain("Nanti tim kami konfirmasi");
    expect(out.reply).not.toMatch(/kode booking|tahan|Sudah betul/i);
    expect(out.bookings?.[0]).toMatchObject({
      tool: "propose_reservation",
      code: "req_1",
    });
  });

  it("confirms nothing on the customer's yes — a person does (2026-10-27)", async () => {
    const p = pos({});
    const out = await run("iya betul kak", p, { proposalOpen: true });
    expect(p.asked.map((a) => a.name)).not.toContain("confirm_reservation");
    expect(out.reply).toContain("Tinggal tunggu konfirmasi dari tim kami");
    expect(out.bookings ?? []).toHaveLength(0);
  });

  it("answers from the owner's sheet, word for word", async () => {
    // Not warranty — a person's since 2026-11-16 — so the sheet's own COD line.
    const out = await run("kak cod bisa ga ya?", pos({}), {
      knowledge: knowledgeBase([
        {
          id: "k1",
          question: "COD bisa ga?",
          answer: "Bisa kak, COD area Jabodetabek ya kak 😊",
        },
      ]),
    });
    // Word for word — then the bot's question about what they need.
    expect(
      out.reply.startsWith("Bisa kak, COD area Jabodetabek ya kak 😊"),
    ).toBe(true);
    expect(out.sources).toEqual(["K1"]);
  });

  it("answers in English when the customer writes English", async () => {
    const out = await run("hello");
    expect(out.reply).toMatch(/^Hi 😊/);
  });
});

describe("what goes to a person", () => {
  it("haggling, as in v1, by code", async () => {
    const out = await run("kalau macbook air m2 11jt boleh?");
    expect(out.handoff?.topic).toBe("negotiation");
  });

  it("anything no rule covers, when there is no AI", async () => {
    const out = await run("kak bisa kirim ke luar kota pakai kurir apa aja?");
    expect(out.handoff?.topic).toBe("other");
    expect(out.usedAi).toBe(false);
  });
});

describe("the AI fallback", () => {
  it("is asked only what no rule could answer, and its cost is counted", async () => {
    let called = 0;
    const ai = async () => {
      called += 1;
      const result: ConverseResult = {
        reply: "Bisa kak, kami kirim pakai JNE atau SiCepat 😊",
        rawReply: "",
        toolsUsed: ["reply"],
        steps: 1,
        sources: ["K9"],
      };
      return {
        result,
        calls: [
          {
            model: "claude-haiku-5-5",
            ms: 900,
            inputTokens: 1000,
            cachedTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 80,
          },
        ],
      };
    };
    const shelf = await run(
      "kak ada macbook air m2?",
      pos({ search_stock: { units: [AIR] } }),
      {
        ai,
      },
    );
    expect(shelf.usedAi).toBe(false);
    expect(called).toBe(0);

    const free = await run(
      "kak bisa kirim ke luar kota pakai kurir apa aja?",
      pos({}),
      {
        ai,
      },
    );
    expect(called).toBe(1);
    expect(free.usedAi).toBe(true);
    expect(free.reply).toContain("JNE");
    expect(free.costMicros).toBeGreaterThan(0);
  });
});

describe("always asking what the customer needs (owner, 2026-10-15)", () => {
  const nothingKnown = {
    name: null,
    usage: false,
    preferences: false,
    budget: false,
    apps: false,
  };

  it("offers a hello help, and asks what it is for only once they want a laptop (2026-10-28)", async () => {
    for (const text of ["halo kak", "makasih kak", "ok kak"]) {
      const out = await run(text);
      expect(out.reply).not.toContain("buat apa kak");
    }
    expect((await run("halo kak")).reply).toBe(
      "Halo kak 😊 Selamat datang di Macbook Nusantara\nAda yang bisa aku bantu kak?",
    );
    const buying = await run("halo kak, aku mau beli");
    expect(buying.reply).toContain("rencananya buat apa?");
  });

  it("asks briefly — the use, then the budget, and nothing else (2026-10-27)", async () => {
    const out1 = await run("halo kak, aku mau beli", pos({}), {
      known: { ...nothingKnown, usage: true },
    });
    expect(out1.reply).toContain("kisaran budgetnya");
    const out2 = await run("halo kak, aku mau beli", pos({}), {
      known: { ...nothingKnown, usage: true, budget: true },
    });
    expect(out2.reply).not.toContain("aplikasi khusus");
    expect(out2.reply).not.toContain("mau yang baru atau second");
  });

  it("stops asking once it can recommend: a use or a budget, and a unit in mind", async () => {
    const out = await run("ok kak", pos({}), {
      known: { ...nothingKnown, usage: true },
      lastShown: [AIR.serial],
    });
    expect(out.reply).not.toContain("Budgetnya");
  });

  it("stops asking once it knows", async () => {
    const out = await run("halo kak", pos({}), {
      known: {
        name: "Budi",
        usage: true,
        preferences: true,
        budget: true,
        apps: true,
      },
    });
    expect(out.reply).not.toContain("?\n");
    expect(out.reply).toBe(
      "Halo kak 😊 Selamat datang di Macbook Nusantara\nAda yang bisa aku bantu kak?",
    );
  });

  it("counts what the customer says in the same message", async () => {
    const out = await run("halo kak, buat kuliah desain");
    expect(out.reply).not.toContain("buat apa kak");
    expect(out.reply).toContain("kisaran budgetnya");
  });

  it("moves on rather than asking a skipped question again (2026-11-16)", async () => {
    // This REVERSES 2026-10-15's "ask it a second way": a need asked in
    // the last few replies is not chased (owner: "too demanding").
    const first = await run("halo kak, aku mau beli");
    expect(first.reply).toContain("rencananya buat apa?");
    const again = await run("ok kak", pos({}), { lastReply: first.reply });
    expect(again.reply).not.toMatch(/buat apa|dipakai/);
    expect(again.reply).toContain("kisaran budgetnya di berapa kak?");
    const third = await run("ok kak", pos({}), {
      recentReplies: [again.reply, first.reply],
    });
    expect(third.reply).not.toContain("?");
    // Asked long enough ago, it comes back the second way.
    const later = await run("ok kak", pos({}), {
      recentReplies: ["Siap kak", "Oke kak", "Sip kak", first.reply],
      known: { ...nothingKnown, budget: true },
    });
    expect(later.reply).toContain("lebih sering dipakai buat apa kak?");
  });

  it("asks nothing extra on a hand-over or a booking read-back", async () => {
    const handed = await run("kalau macbook air m2 11jt boleh?");
    expect(handed.reply).not.toContain("buat apa kak");
    const proposal = await run(
      "besok jam 2 saya ke toko, atas nama Budi",
      pos({
        propose_reservation: {
          ok: true,
          requested: true,
          requestId: "req_5",
          when: "2026-10-16 14:00",
          custName: "Budi",
          units: [MBP],
        },
        remember_customer: { saved: true },
      }),
      { lastShown: [MBP.serial] },
    );
    expect(proposal.reply).not.toContain("buat apa kak");
  });
});

describe("a hello is welcomed once, and offered help (owner, 2026-10-28)", () => {
  it("answers the owner's screenshot: hi, hi again, hmmm", async () => {
    const first = await run("Hii");
    expect(first.reply).toBe(
      "Halo kak 😊 Selamat datang di Macbook Nusantara\nAda yang bisa aku bantu kak?",
    );
    const again = await run("hi", pos({}), { lastReply: first.reply });
    expect(again.reply).toBe("Iya kak 😊 Ada yang bisa aku bantu?");
    const third = await run("hi", pos({}), { lastReply: again.reply });
    expect(third.reply).toBe("Iya kak, ada yang mau ditanyain? 😊");
    for (const out of [first, again, third]) {
      expect(out.reply).not.toMatch(/buat apa|dipakai/);
      expect(out.handoff).toBeUndefined();
    }
  });
});

describe("a price question is answered, never taken for an answer (owner's chat, 2026-10-28)", () => {
  const CHEAP = {
    serial: "C02AIR2017",
    model: 'MacBook Air 13" 2017',
    variant: "8/128",
    grade: "C",
    price: "Rp 3.500.000",
  };
  const DEAR = {
    serial: "C02PRO16M4",
    model: 'MacBook Pro 16" M4 Pro',
    variant: "24/512",
    grade: "A",
    price: "Rp 38.000.000",
  };

  it("'rata rata harga brpan si kak' gets the shelf's range, not 'noted'", async () => {
    const p = pos({
      search_stock: { matched: 2, units: [CHEAP, DEAR] },
    });
    const out = await run("rata rata harga brpan si kak", p, {
      lastReply: "Okee kak, noted 😊\n\nBudgetnya kira-kira berapa kak?",
      known: {
        name: null,
        usage: true,
        preferences: false,
        budget: false,
        apps: false,
      },
    });
    expect(out.handoff).toBeUndefined();
    expect(out.reply).not.toContain("noted");
    expect(out.reply).toContain(
      'Harganya mulai dari 3,5jt (Air 13" 2017) sampai 38jt (Pro 16" M4 Pro) kak, tergantung tipe dan kondisinya 😊',
    );
  });

  it.each([
    "harga macbook berapaan kak",
    "kisaran harganya brp kak",
    "rata-rata harganya brapaan?",
  ])("reads %j as a question", async (text) => {
    const out = await run(
      text,
      pos({ search_stock: { matched: 2, units: [CHEAP, DEAR] } }),
      {
        lastReply: "Budgetnya kira-kira berapa kak?",
      },
    );
    expect(out.reply).not.toContain("noted");
    expect(out.handoff).toBeUndefined();
  });
});

describe("the battery of a unit, and asking for a person (owner's chats, 2026-10-28)", () => {
  const M1 = {
    serial: "C02AIRM1BB",
    model: 'MacBook Air 13" M1',
    variant: "8/256",
    grade: "A",
    price: "Rp 8.500.000",
    batteryHealth: 91,
  };
  const PRO = { ...MBP, batteryHealth: 99 };

  it("answers 'cc battery health untuk unit air m1 yg diatas' from that unit's own reading", async () => {
    const p = pos({
      check_serial: async () => ({}),
    });
    p.dispatch = async (name: string, args: unknown) => {
      p.asked.push({ name, args: args as Record<string, unknown> });
      const serial = (args as { serial?: string }).serial;
      if (name === "check_serial")
        return serial === M1.serial
          ? { found: true, available: true, ...M1 }
          : { found: true, available: true, ...PRO };
      return { error: "not scripted" };
    };
    const out = await run(
      "Boleh minta cc battery health untuk unit air m1 yg diatas?",
      p,
      { lastShown: [PRO.serial, M1.serial] },
    );
    expect(out.handoff).toBeUndefined();
    expect(out.reply).toBe('Air 13" M1 baterainya masih 91% kak 😊');
    expect(out.reply).not.toContain("sparepart");
  });

  it("hands a unit with no reading to a person instead of guessing", async () => {
    const { batteryHealth: _none, ...bare } = M1;
    const out = await run(
      "battery healthnya berapa kak?",
      pos({ check_serial: { found: true, available: true, ...bare } }),
      { lastShown: [M1.serial] },
    );
    expect(out.handoff?.topic).toBe("unit_details");
    expect(out.reply).toMatch(
      /^Untuk battery health-nya nanti tim kami konfirmasi ya kak/,
    );
  });

  it.each([
    "mau chat sama admin dong",
    "bisa ngobrol sama cs?",
    "sama orang aja kak",
    "ini bot ya?",
    "can I talk to a human",
  ])("hands %j to a person", async (text) => {
    const out = await run(text);
    expect(out.handoff?.topic).toBe("human");
    // The owner's words (2026-11-16).
    expect(out.reply).toBe("Oke kak, aku sambungkan ke admin ya 🙏");
  });
});

describe("out of stock, and one step up (owner, 2026-10-27)", () => {
  const M1 = {
    serial: "C02AIRM1XX",
    model: "MacBook Air M1",
    variant: "8/256",
    grade: "A",
    price: "Rp 8.000.000",
  };
  const AIR16 = {
    serial: "C02AIRM216",
    model: "MacBook Air M2",
    variant: "16/512",
    grade: "A",
    price: "Rp 14.000.000",
  };

  it("offers the closest units in stock instead of stopping at 'kosong'", async () => {
    const p = pos({
      search_stock: {
        matched: 0,
        units: [],
        alternatives: [AIR, M1],
        accessory: { model: "Charger MacBook Air 30W", price: "Rp 450.000" },
      },
    });
    const out = await run("air m3 16/512 ready kak?", p);
    expect(out.reply).toContain(
      "Yang itu lagi kosong kak 🙏 Yang paling mirip ada Air M2 ada lecet tipis, 11,9jt\nAtau Air M1 mulus, 8jt",
    );
    expect(out.reply).toContain(
      "Kalau perlu, ada Charger MacBook Air 30W 450rb juga kak",
    );
    expect(out.reply).not.toMatch(/grade|Rp /);
    expect(out.sources).toEqual(["stock"]);
    expect(out.shown).toEqual([AIR.serial, M1.serial]);
    expect(out.handoff).toBeUndefined();
  });

  it("says so plainly when nothing close is in stock, and offers to tell them", async () => {
    const p = pos({ search_stock: { matched: 0, units: [] } });
    const out = await run("air m3 16/512 ready kak?", p);
    expect(out.reply).toContain("lagi kosong");
    expect(out.reply).toContain("Mau aku kabarin kalau sudah ready kak?");
    // A bare "air" is searched as a MacBook (2026-11-06).
    expect(out.watch).toEqual({ query: "macbook air m3 16/512" });
  });

  it("offers one step up after the main pick, as an option", async () => {
    const p = pos({
      search_stock: { matched: 1, units: [AIR], stepUp: AIR16 },
    });
    const out = await run("air m2 8/256 ada kak?", p);
    const list = out.reply.indexOf("Air M2 8/256");
    const up = out.reply.indexOf(
      "Kalau kakak mau yang spek lebih tinggi, lebih cocok yang Air M2 16/512 mulus, 14jt kak, kakak tertarik yang manaa?",
    );
    expect(list).toBeGreaterThanOrEqual(0);
    expect(up).toBeGreaterThan(list);
    // The step up can be picked like any unit shown: "yang kedua".
    expect(out.shown).toEqual([AIR.serial, AIR16.serial]);
  });

  it("offers a step up from the alternatives too", async () => {
    const p = pos({
      search_stock: {
        matched: 0,
        units: [],
        alternatives: [AIR],
        stepUp: AIR16,
      },
    });
    const out = await run("air m3 ada kak?", p);
    expect(out.reply).toContain("Kalau mau lebih lega, ada juga");
  });
});

describe("a hand-over no longer silences the chat (owner, 2026-10-27)", () => {
  const waiting = [{ topic: "negotiation" as const, text: "kalau 7jt boleh?" }];
  const holding =
    "Siap kak 😊 Untuk stok, harga, dan kondisi unit terbarunya kami cekkan dulu ya. Admin kami segera balas di chat ini ya kak 🙏";

  it("answers a newer question that needs no person", async () => {
    const p = pos({ search_stock: { matched: 1, units: [AIR] } });
    const out = await run("kalau air m2 ada?", p, {
      waiting,
      lastReply: holding,
    });
    expect(out.handoff).toBeUndefined();
    expect(out.reply).toContain("Air M2 ada lecet tipis, 11,9jt");
  });

  it("tells a nudge once that the team is on it — and not twice", async () => {
    const first = await run("kak?", pos({}), {
      waiting,
      lastReply: "Ada kak 😊 Ini yang ready: …",
    });
    // Without "nanti aku kabari" (2026-11-16): nobody is asked to wait.
    expect(first.reply).toContain(
      "Soal tawarannya masih dicek tim kami ya kak",
    );
    expect(first.handoff).toBeUndefined();
    // The bot's previous reply already promised it: carry on instead.
    const again = await run("kak?", pos({}), { waiting, lastReply: holding });
    expect(again.reply).not.toContain("masih dicek");
    expect(again.reply).not.toContain("Selamat datang");
  });

  it("does not welcome a customer mid-conversation", async () => {
    const out = await run("halo kak", pos({}), {
      waiting,
      lastReply: "Ada kak 😊",
    });
    expect(out.reply).not.toContain("Selamat datang");
  });

  it("hands a second question for a person over with its own line — a repeat is the worker's to drop (2026-11-16)", async () => {
    // This REVERSES 2026-10-27's "sekalian aku tanyain": each topic is said
    // once per conversation, and voice.ts drops it when it was.
    const out = await run("air m2 bisa nego ga kak?", pos({}), {
      waiting,
      lastReply: holding,
    });
    expect(out.handoff?.topic).toBe("negotiation");
    expect(out.reply).toBe(
      "Untuk nego harganya nanti aku tanyain ke owner dulu ya kak",
    );
  });

  it("leaves a short action item, not a code", async () => {
    const out = await run("air m2 bisa nego ga kak?", pos({}));
    expect(out.handoff?.summary).toBe(
      'Perlu jawab tawaran — Air M2\n"air m2 bisa nego ga kak?"',
    );
  });
});

describe("selling, not holding (owner, 2026-10-27)", () => {
  const BEST = { ...AIR, batteryHealth: 91, left: 1 };
  const UP = {
    serial: "C02AIRM216",
    model: "MacBook Air M2",
    variant: "16/512",
    grade: "A",
    price: "Rp 14.000.000",
    cycleCount: 120,
  };
  const budi = {
    name: "Budi",
    usage: true,
    preferences: false,
    budget: true,
    apps: false,
  };

  it("leads with the cheapest grade, names the other grades in one line, then one step up (2026-10-28)", async () => {
    const C = {
      ...BEST,
      serial: "C02AIRM2CC",
      grade: "C",
      price: "Rp 9.500.000",
      condition: { faults: ["Baterai lemah"], marks: ["Lecet halus"] },
      serviced: "never" as const,
      photos: 0,
    };
    const A = {
      ...AIR,
      serial: "C02AIRM2AA",
      grade: "A",
      price: "Rp 12.500.000",
      count: 2,
    };
    const p = pos({
      search_stock: {
        matched: 3,
        units: [C, BEST],
        otherGrades: [A],
        stepUp: UP,
      },
    });
    const out = await run("budget 12jt ada macbook air?", p, { known: budi });
    // The owner's shape (2026-11-18): the pick, why, and ONE other option —
    // a cleaner grade first — ending on which one interests them.
    expect(out.reply).toBe(
      [
        "Oow okee kalau budget 12jt, yang cocok Air M2 8/256 ada bekas pemakaian, baterai 91%, baterai lemah, belum pernah servis, 9,5jt (tinggal 1 unit) kakk, soalnya masih masuk budget kakak dan sudah chip M2",
        "",
        "Kalau kakak mau yang lebih mulus, lebih cocok yang Air M2 mulus, 12,5jt kak, kakak tertarik yang manaa?",
      ].join("\n"),
    );
    // A cosmetic mark waits to be asked about; nothing is asked of them.
    expect(out.reply).not.toContain("lecet halus");
    expect(out.reply).not.toContain("?\n");
    expect(out.shown).toEqual([C.serial, A.serial, UP.serial]);
    // No photos on the lead unit: nothing is fetched, nothing offered.
    expect(p.asked.map((a) => a.name)).not.toContain("unit_photos");
  });

  it("hands a question about the unit's minus to a person (2026-11-16)", async () => {
    const C = {
      ...AIR,
      condition: { faults: [], marks: ["Dent di sudut", "Charger original"] },
      serviced: "yes" as const,
    };
    const p = pos({ check_serial: { found: true, available: true, ...C } });
    const out = await run("ada minusnya gak kak?", p, {
      known: budi,
      lastShown: [AIR.serial],
    });
    // Until 2026-11-16 the bot read QC's marks out; a person answers now.
    expect(out.handoff?.topic).toBe("unit_details");
    expect(out.reply).toMatch(
      /^Untuk detail minus unitnya nanti tim kami konfirmasi ya kak/,
    );
    expect(out.reply).not.toMatch(/bentar|aku cek/i);
    expect(p.asked).toHaveLength(0);
  });

  it("sends the variant's own link when they ask to buy online (2026-10-28)", async () => {
    const link = "https://shopee.co.id/product/976133661/19990430237";
    const p = pos({
      check_serial: {
        found: true,
        available: true,
        ...AIR,
        links: { shopee: link },
      },
    });
    const out = await run("bisa checkout di shopee kak?", p, {
      known: budi,
      lastShown: [AIR.serial],
    });
    expect(out.handoff).toBeUndefined();
    expect(out.reply).toContain(`Ini link Shopee-nya:\n${link}`);
    const none = await run(
      "bisa checkout di shopee kak?",
      pos({ check_serial: { found: true, available: true, ...AIR } }),
      { known: budi, lastShown: [AIR.serial] },
    );
    expect(none.reply).toBe("Bisa order langsung lewat WA ini aja kak 😊");
  });

  it("hands a buyer to a person as a closing task naming who, which unit and its price", async () => {
    const p = pos({
      check_serial: { found: true, available: true, ...AIR },
    });
    const out = await run("oke kak saya ambil yang pertama, mau COD", p, {
      known: budi,
      lastShown: [AIR.serial],
    });
    expect(out.handoff).toMatchObject({ topic: "closing", serial: AIR.serial });
    expect(out.handoff?.summary.split("\n")[0]).toBe(
      "Perlu closing — Budi siap ambil MacBook Air M2 8/256 Rp 11,9jt, mau COD",
    );
    expect(out.reply).toContain("Siap kak, nanti tim kami bantu prosesnya ya");
  });

  it("answers a keep with the DP rule and asks for the DP at once, filing nothing yet (2026-11-25)", async () => {
    const p = pos({});
    const out = await run("mau keep unit ini dong kak", p, {
      known: budi,
      lastShown: [AIR.serial],
    });
    // A keep is the DP flow (owner, 2026-11-25): no visit time asked first.
    expect(out.handoff).toBeUndefined();
    expect(out.reply).toBe(
      "Siapp kak 😊 Untuk amankan unitnya bisa DP Rp 500rb kak, unit kami tahan 7 hari. Setelah transfer, kirim buktinya ya, tim kami cek dulu 🙏\nMau DP sekarang kak?",
    );
    expect(out.reply).not.toContain("rencananya mau ke toko");
    expect(p.asked.map((a) => a.name)).not.toContain("propose_reservation");
    // The unit rides on, so a time and a name later still file it.
    expect(out.shown).toEqual([AIR.serial]);
  });

  it("asks which unit beside the DP when none was shown", async () => {
    const out = await run("mau keep dong kak", pos({}), { known: budi });
    expect(out.reply).toContain("Mau DP sekarang kak?");
    expect(out.reply).toContain("Sekalian unit yang mana ya kak");
  });

  it("hands a yes to 'Mau DP sekarang kak?' to a person to send the account", async () => {
    const p = pos({ check_serial: { found: true, available: true, ...AIR } });
    const out = await run("boleh kak", p, {
      known: budi,
      lastShown: [AIR.serial],
      lastReply:
        "Siapp kak Untuk amankan unitnya bisa DP Rp 500rb kak, unit kami tahan 7 hari.\nMau DP sekarang kak?",
    });
    expect(out.handoff).toMatchObject({ topic: "closing", serial: AIR.serial });
    expect(out.handoff?.summary.split("\n")[0]).toMatch(
      /^Perlu closing — Budi/,
    );
    expect(out.reply).toContain("nomor rekening untuk DP-nya");
  });

  it("files a keep request once it has the unit, the name and the time", async () => {
    const p = pos({
      propose_reservation: {
        ok: true,
        requested: true,
        requestId: "req_2",
        keep: true,
        when: "2026-10-16 14:00",
        custName: "Budi",
        units: [AIR],
      },
    });
    const out = await run(
      "tolong di keep dulu ya kak, besok jam 2 saya transfer",
      p,
      {
        known: budi,
        lastShown: [AIR.serial],
      },
    );
    expect(p.asked.find((a) => a.name === "propose_reservation")?.args).toEqual(
      {
        serials: AIR.serial,
        when: "2026-10-16T14:00",
        custName: "Budi",
        keep: true,
      },
    );
    expect(out.handoff).toBeUndefined();
    expect(out.reply).toContain("Nanti tim kami konfirmasi");
    expect(out.reply).toContain("Untuk amankan unitnya bisa DP Rp 500rb kak");
    expect(out.reply.endsWith("Mau DP sekarang kak?")).toBe(true);
  });

  it("files the keep when the time comes in the next message", async () => {
    const p = pos({
      propose_reservation: {
        ok: true,
        requested: true,
        requestId: "req_3",
        keep: true,
        when: "2026-10-16 14:00",
        custName: "Budi",
        units: [AIR],
      },
    });
    await run("besok jam 2 kak", p, {
      known: budi,
      lastShown: [AIR.serial],
      lastReply:
        "Siapp kak 😊 Untuk amankan unitnya bisa DP Rp 500rb kak, unit kami tahan 7 hari.\nMau DP sekarang kak?",
    });
    expect(
      p.asked.find((a) => a.name === "propose_reservation")?.args,
    ).toMatchObject({ serials: AIR.serial, keep: true });
  });

  it("still hands a keep to a person while bookings are switched off", async () => {
    const off = { ...LIVE, reserve: false } as AgentCapabilities;
    const out = await run("bisa di keep dulu ga kak?", pos({}), {
      known: budi,
      lastShown: [AIR.serial],
      capabilities: off,
      route: routeMessage("bisa di keep dulu ga kak?", { capabilities: off }),
    });
    expect(out.handoff?.topic).toBe("closing");
    expect(out.handoff?.summary).toContain("minta unit di-keep (DP)");
  });

  it("hands a DP the customer says they paid to staff to verify — never records it", async () => {
    const p = pos({});
    const out = await run("kak sudah saya transfer dp 500rb ya", p, {
      known: budi,
      lastShown: [AIR.serial],
    });
    expect(out.handoff?.topic).toBe("order_payment");
    expect(out.handoff?.summary).toMatch(
      /^Perlu verifikasi DP — Budi kirim bukti transfer Rp 500rb/,
    );
    expect(out.reply).toContain("bukti DP-nya nanti tim kami cek");
    // Beside a waiting request, the task says it is that request's DP.
    const linked = await run("kak sudah saya transfer dp 500rb ya", pos({}), {
      known: budi,
      lastShown: [AIR.serial],
      proposalOpen: true,
    });
    expect(linked.handoff?.summary).toMatch(/^Perlu verifikasi DP — /);
    expect(linked.handoff?.summary).toContain(
      "ada permintaan reservasi yang menunggu",
    );
    // Nothing was written: the bot holds nothing and records no money.
    expect(p.asked.map((a) => a.name)).not.toContain("propose_reservation");
  });

  it("books a visit with no unit to hold — only a name and a time", async () => {
    const p = pos({
      propose_reservation: {
        ok: true,
        requested: true,
        requestId: "req_4",
        when: "2026-10-16 14:00",
        custName: "Budi",
        units: [],
      },
    });
    const out = await run(
      "besok jam 2 saya mau datang ke toko, atas nama Budi",
      p,
    );
    const asked = p.asked.find((a) => a.name === "propose_reservation");
    expect(asked?.args).toEqual({
      when: "2026-10-16T14:00",
      custName: "Budi",
      keep: false,
    });
    // Read back the way the approval says it (2026-11-06), not "2026-10-16 14:00".
    expect(out.reply).toContain("16 Oktober 2026 jam 14.00, atas nama Budi");
    expect(out.reply).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(out.reply).not.toMatch(/tahan/i);
  });

  it("asks for what a visit still needs without promising to hold anything", async () => {
    const out = await run("mau datang ke toko kak");
    expect(out.reply).toContain("Boleh banget kak");
    expect(out.reply).not.toMatch(/tahan/i);
  });

  it("writes a stock watch on a yes to 'Mau saya kabari?', and nothing on a no", async () => {
    const p = pos({ watch_stock: { saved: true } });
    const yes = await run("iya boleh kak", p, {
      watchOffer: { query: "air m3 16/512", budget: 20_000_000 },
    });
    expect(p.asked.find((a) => a.name === "watch_stock")?.args).toEqual({
      query: "air m3 16/512",
      budget: 20_000_000,
    });
    expect(yes.reply).toContain("Nanti aku kabarin di sini");

    const q = pos({});
    const no = await run("ga usah kak", q, {
      watchOffer: { query: "air m3 16/512" },
    });
    expect(q.asked.map((a) => a.name)).not.toContain("watch_stock");
    expect(no.reply).toContain("gak apa-apa");
  });
});

describe("the reply to a visit reminder (2026-10-27)", () => {
  const reminded = {
    code: "RV-2026/10-000004",
    // Saturday 17 October 2026, 14:00 Jakarta.
    scheduledFor: new Date("2026-10-17T07:00:00.000Z"),
    unit: "MacBook Air M2 8/256",
  };
  const turn = (text: string, p: ReturnType<typeof pos>) =>
    visitReplyTurn({
      db: {} as PrismaClient,
      ctx: input(text, p).ctx,
      text,
      capabilities: LIVE,
      dispatch: p.dispatch,
      reminded,
      name: "Budi",
    });

  it("keeps the visit on a yes and leaves a colleague 'Perlu sambut'", async () => {
    const out = await turn("iya jadi kak", pos({}));
    expect(out?.reply).toContain("Ditunggu Sabtu 14.00 ya");
    expect(out?.task).toEqual({
      topic: "visit",
      kind: "RESERVATION",
      summary:
        "Perlu sambut — Budi datang Sabtu 14.00 lihat MacBook Air M2 8/256",
    });
    expect(out?.handoff).toBeUndefined();
  });

  it("closes the visit on a no and asks gently about another day", async () => {
    const p = pos({ cancel_reservation: { ok: true, code: reminded.code } });
    const out = await turn("maaf kak ga jadi", p);
    expect(p.asked[0]).toEqual({
      name: "cancel_reservation",
      args: { code: reminded.code },
    });
    expect(out?.reply).toContain("Enaknya hari apa kak?");
  });

  it("moves the visit when they name a new time", async () => {
    const p = pos({
      reschedule_reservation: {
        ok: true,
        code: reminded.code,
        when: "2026-10-18 11:00",
      },
    });
    const out = await turn("bisa minggu jam 11 aja kak?", p);
    expect(p.asked[0]?.args).toEqual({
      when: "2026-10-18T11:00",
      code: reminded.code,
    });
    expect(out?.reply).toContain("Minggu 11.00");
  });

  it("leaves anything else to the ordinary turn", async () => {
    expect(await turn("garansinya berapa lama kak?", pos({}))).toBeNull();
  });
});

describe("a keep on a unit that has just sold (2026-11-06, F9)", () => {
  it("says it sold before noting the visit", async () => {
    const answers = [
      { ok: false, unavailable: true },
      {
        ok: true,
        requested: true,
        requestId: "req_9",
        when: "2026-10-16 14:00",
        custName: "Budi",
        units: [],
      },
    ];
    const asked: string[] = [];
    const dispatch = async (name: string) => {
      asked.push(name);
      if (name === "propose_reservation")
        return answers.shift() ?? { error: "x" };
      return { saved: true };
    };
    const out = await runRules(
      input(
        "mau keep yang ini kak, atas nama Budi besok jam 2",
        { asked: [], dispatch },
        {
          lastShown: [AIR.serial],
          route: routeMessage(
            "mau keep yang ini kak, atas nama Budi besok jam 2",
            {
              capabilities: LIVE,
              shown: true,
            },
          ),
        },
      ),
    );
    expect(out.reply).toMatch(/barusan terjual/);
    expect(out.reply).toMatch(/aku catat/);
    expect(out.reply.indexOf("barusan terjual")).toBeLessThan(
      out.reply.indexOf("aku catat"),
    );
  });
});

describe("what the bot leads with (2026-11-06, W1/F10/W3)", () => {
  it("searches cheapest first when they gave no budget", async () => {
    const p = pos({ search_stock: { matched: 1, units: [AIR] } });
    const out = await run("ada air m2?", p);
    expect(p.asked.find((a) => a.name === "search_stock")?.args).toMatchObject({
      sort: "cheapest",
    });
    // Nothing is known about them yet, so nothing is "the best fit for you".
    expect(out.reply).toMatch(/paling terjangkau/);
    expect(out.reply).not.toMatch(/paling pas/);
  });

  it("calls it the best fit only once they said a budget or a use", async () => {
    const p = pos({ search_stock: { matched: 1, units: [AIR] } });
    const out = await run("budget 12jt buat kuliah, ada air m2?", p);
    expect(p.asked.find((a) => a.name === "search_stock")?.args).toMatchObject({
      sort: "priciest",
    });
    expect(out.reply).toMatch(/^Oow okee kalau untuk kuliah, yang cocok/);
  });
});

describe("several models in one question (2026-11-06, W3)", () => {
  it("searches each one and says which are in and which are not", async () => {
    const M3 = {
      ...AIR,
      serial: "C02AIRM3XX",
      model: "MacBook Air M3",
      price: "Rp 16.000.000",
    };
    const queries: string[] = [];
    const dispatch = async (name: string, args: unknown) => {
      if (name !== "search_stock") return { saved: true };
      const q = String((args as { query?: string }).query ?? "");
      queries.push(q);
      if (q.endsWith("m2")) return { matched: 1, units: [AIR] };
      if (q.endsWith("m3")) return { matched: 1, units: [M3] };
      return { matched: 0, units: [] };
    };
    const out = await runRules(
      input("Pengen tau harga macbook air m2, m3, dan m4", {
        asked: [],
        dispatch,
      }),
    );
    expect(queries).toEqual([
      "macbook air m2",
      "macbook air m3",
      "macbook air m4",
    ]);
    expect(out.reply).toMatch(/Air M2[^\n]*11,9jt/);
    expect(out.reply).toMatch(/Air M3[^\n]*16jt/);
    expect(out.reply).toMatch(/M4[^\n]*kosong/);
    expect(out.shown).toEqual([AIR.serial, M3.serial]);
  });
});

describe("a booking given one detail per message (2026-11-09, Task 12)", () => {
  const request = {
    ok: true,
    requested: true,
    requestId: "req_s",
    when: "2026-10-17 14:00",
    custName: "Rina",
    units: [AIR],
  };

  it("keeps the unit, then the time, then the name, and files it when complete", async () => {
    const p = pos({
      propose_reservation: request,
      remember_customer: { saved: true },
    });
    const keep = "mau keep yang ini kak";
    const a = await run(keep, p, {
      lastShown: [AIR.serial],
      route: routeMessage(keep, { capabilities: LIVE, shown: true }),
    });
    expect(a.state?.booking).toMatchObject({
      serial: AIR.serial,
      keep: true,
      when: null,
    });
    const b = await run("sabtu jam 2", p, {
      lastReply: a.reply,
      state: a.state!,
    });
    expect(b.state?.booking?.when).toBe("2026-10-17T14:00");
    expect(p.asked.some((x) => x.name === "propose_reservation")).toBe(false);
    const c = await run("atas nama Rina", p, {
      lastReply: b.reply,
      state: b.state!,
    });
    expect(
      p.asked.find((x) => x.name === "propose_reservation")?.args,
    ).toMatchObject({
      serials: AIR.serial,
      when: "2026-10-17T14:00",
      custName: "Rina",
      keep: true,
    });
    expect(c.reply).toContain("aku catat");
    expect(c.state?.booking ?? null).toBeNull();
  });

  it("takes a bare name as the answer when only the name is missing", async () => {
    const p = pos({ propose_reservation: request });
    const state = {
      v: 1 as const,
      booking: {
        serial: AIR.serial,
        when: "2026-10-17T14:00",
        name: null,
        keep: false,
      },
      pendingSearch: null,
    };
    await run("Rina", p, { state, lastReply: "Boleh atas nama siapa kak?" });
    expect(
      p.asked.find((x) => x.name === "propose_reservation")?.args,
    ).toMatchObject({ custName: "Rina" });
  });

  it("a yes to 'cariin yang mirip?' runs the search that was offered", async () => {
    const p = pos({ search_stock: { matched: 1, units: [AIR] } });
    const state = {
      v: 1 as const,
      booking: null,
      pendingSearch: "macbook air m3",
    };
    await run("iya kak boleh", p, {
      state,
      lastReply: "Yah, yang itu lagi kosong kak. Mau aku cariin yang mirip?",
    });
    expect(p.asked.find((x) => x.name === "search_stock")?.args).toMatchObject({
      query: "macbook air m3",
    });
  });
});

describe("a booking draft is not filled by an unrelated message (final review, 2026-11-09)", () => {
  const request = {
    ok: true,
    requested: true,
    requestId: "req_x",
    when: "2026-10-16 14:00",
    custName: "Rina",
    units: [AIR],
  };

  it("a stock question with a time in it answers the stock question, files nothing", async () => {
    const p = pos({
      propose_reservation: request,
      search_stock: { matched: 1, units: [AIR] },
    });
    const state = {
      v: 1 as const,
      booking: {
        serial: AIR.serial,
        when: null,
        name: "Rina",
        keep: false,
        age: 0,
      },
      pendingSearch: null,
    };
    await run("besok jam 2 aku ke toko, air m2 masih ada?", p, { state });
    expect(p.asked.some((x) => x.name === "propose_reservation")).toBe(false);
    expect(p.asked.some((x) => x.name === "search_stock")).toBe(true);
  });

  it("a bare word counts as the name only right after the bot asked for one", async () => {
    const p = pos({ propose_reservation: request });
    const state = {
      v: 1 as const,
      booking: {
        serial: AIR.serial,
        when: "2026-10-16T14:00",
        name: null,
        keep: false,
        age: 0,
      },
      pendingSearch: null,
    };
    await run("Rina", p, { state, lastReply: "Air M2 masih ada kak, 11,9jt." });
    expect(p.asked.some((x) => x.name === "propose_reservation")).toBe(false);
  });

  it("a draft nobody finished is dropped after a few messages", async () => {
    const state = {
      v: 1 as const,
      booking: {
        serial: AIR.serial,
        when: null,
        name: null,
        keep: false,
        age: 3,
      },
      pendingSearch: null,
    };
    const out = await run("garansinya berapa lama kak?", pos({}), { state });
    expect(out.state?.booking ?? null).toBeNull();
  });
});

describe("a question naming no line (owner, 2026-12-22)", () => {
  it("offers the first pick of each product the search found, the Air and the Pro", async () => {
    const AIR_M1 = {
      serial: "C02AIRM1AA",
      model: 'MacBook Air 13" M1',
      variant: "8GB · 256GB",
      grade: "A",
      price: "Rp 7.500.000",
    };
    const PRO_M1 = {
      serial: "C02PROM1AA",
      model: 'MacBook Pro 13" M1',
      variant: "8GB · 256GB",
      grade: "A",
      price: "Rp 9.500.000",
    };
    const p = pos({
      search_stock: { matched: 2, units: [AIR_M1], otherModels: [PRO_M1] },
    });
    const out = await run("halo mbak, ada laptop macbook m1 2020 ga?", p);
    expect(p.asked.find((a) => a.name === "search_stock")?.args).toMatchObject({
      query: "macbook m1 2020",
    });
    expect(out.reply).toBe(
      'Ada kak, Air 13" M1 sama Pro 13" M1. Kakak tertarik yg mana?',
    );
    expect(out.shown).toEqual([AIR_M1.serial, PRO_M1.serial]);
  });
});
