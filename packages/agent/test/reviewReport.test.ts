/** The nightly report's prompt and the reading of its answer (2027-01-01). */
import { describe, expect, it } from "vitest";
import { REPORT_SCHEMA, buildReportPrompt, readReport } from "../src/index.js";

const prompt = buildReportPrompt({
  flags: [
    {
      from: "628111222333",
      messageId: null,
      category: "TONE",
      severity: "GOOD",
      quote: "Halo kak",
      suggestion: "Warm.",
    },
    {
      from: "628999888777",
      messageId: "wm_b",
      category: "WRONG_FACT",
      severity: "BAD",
      quote: "8,3jt, WA 0812-3456-7890",
      suggestion: "Call +62 813 9999 8888.",
    },
    {
      from: "628111222333",
      messageId: "wm_a",
      category: "UNANSWERED",
      severity: "BAD",
      quote: "Baterainya aman",
      suggestion: "Answer the warranty question.",
    },
  ],
  knowledge: [
    { handle: "K7", question: "Garansi?", answer: "1 bulan." },
    { handle: "K8", question: "COD?", answer: "Bisa." },
  ],
  earlierItems: [{ id: "item_1", kind: "RULE", text: "Answer price first." }],
});

const chats = new Map([
  ["c1", { from: "628111222333", messageId: "wm_a" }],
  ["c2", { from: "628999888777", messageId: "wm_b" }],
]);
const knowledge = new Map([["K7", "kn_7"]]);

describe("the reporter's prompt", () => {
  it("calls chats c1…cn and knowledge K…, with no phone number", () => {
    const all = prompt.system + prompt.user;
    for (const n of ["628111222333", "628999888777", "3456", "9999"])
      expect(all).not.toContain(n);
    expect(prompt.user).toContain("c1 [TONE, GOOD]");
    expect(prompt.user).toContain("c2 [WRONG_FACT, BAD]");
    expect(prompt.user).toContain("c1 [UNANSWERED, BAD]");
    expect(prompt.user).toContain("8,3jt");
    expect(prompt.user).toContain("K7: Q: Garansi? A: 1 bulan.");
    expect(prompt.user).toContain("item_1 [RULE] Answer price first.");
  });

  it("returns what each chat handle stands for", () => {
    // The first line a chat's flags name is the one an item links to.
    expect([...prompt.chats]).toEqual([
      ["c1", { from: "628111222333", messageId: "wm_a" }],
      ["c2", { from: "628999888777", messageId: "wm_b" }],
    ]);
  });

  it("asks for the report's shape", () => {
    expect(REPORT_SCHEMA.required).toEqual([
      "insights",
      "wentWell",
      "wentWrong",
      "items",
      "recurred",
    ]);
  });
});

describe("reading the reporter's answer", () => {
  const body = {
    insights: "Prices asked twice.",
    wentWell: "Greeting.",
    wentWrong: "Warranty.",
    items: [
      {
        kind: "PROPOSAL",
        proposalKind: "KB",
        text: "Add the warranty answer",
        question: "Garansi berapa lama?",
        answer: "1 bulan kak.",
        knowledge: "K7",
        chats: ["c2", "c9", "c2"],
      },
      {
        kind: "PROPOSAL",
        proposalKind: "KB",
        text: "No answer given",
        question: "COD?",
        chats: ["c1"],
      },
      { kind: "WRONG", text: "Battery", question: "x", chats: ["[c1]"] },
      { kind: "PROPOSAL", text: "No kind of proposal", chats: [] },
      { kind: "NOPE", text: "x", chats: [] },
      { kind: "INSIGHT", text: "", chats: [] },
    ],
    recurred: [
      { item: "item_1", recurred: false },
      { item: "item_2", recurred: "yes" },
    ],
  };

  it("maps chats and knowledge back, and drops what is incomplete", () => {
    expect(
      readReport(
        "```json\n" + JSON.stringify(body) + "\n```",
        chats,
        knowledge,
      ),
    ).toEqual({
      insights: "Prices asked twice.",
      wentWell: "Greeting.",
      wentWrong: "Warranty.",
      items: [
        {
          kind: "PROPOSAL",
          proposalKind: "KB",
          text: "Add the warranty answer",
          question: "Garansi berapa lama?",
          answer: "1 bulan kak.",
          knowledgeId: "kn_7",
          threads: [{ from: "628999888777", messageId: "wm_b" }],
        },
        {
          kind: "WRONG",
          proposalKind: null,
          text: "Battery",
          question: null,
          answer: null,
          knowledgeId: null,
          threads: [{ from: "628111222333", messageId: "wm_a" }],
        },
      ],
      recurred: [{ itemId: "item_1", recurred: false }],
    });
  });

  it("is null when the answer is not the report", () => {
    expect(readReport("nope", chats, knowledge)).toBeNull();
    expect(readReport('{"flags":[]}', chats, knowledge)).toBeNull();
  });
});
