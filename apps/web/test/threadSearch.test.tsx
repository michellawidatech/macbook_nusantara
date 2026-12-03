/**
 * The chat list's search box (owner, 2026-12-03): account name, telephone
 * number however it is spelt, or Instagram @username.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { InboxThread } from "../src/lib/inboxApi.js";
import { ThreadList, threadMatches } from "../src/routes/chatbot/ThreadList.js";

const thread = (
  phone: string,
  name: string | null,
  over: Partial<InboxThread> = {},
): InboxThread => ({
  phone,
  name,
  displayName: name,
  channel: "WHATSAPP",
  lastText: "halo",
  lastAt: "2026-12-03T04:00:00.000Z",
  lastReply: null,
  needsReply: false,
  pending: 0,
  autoReply: true,
  handoff: null,
  openActions: [],
  windowClosesAt: null,
  unread: 0,
  tags: { lead: false, reservation: false, escalation: false },
  leadScore: null,
  ...over,
});

describe("threadMatches", () => {
  const arvin = thread("6285155420933", "Arvin");
  const ig = thread("ig:1026239046430445", "Nur Abiza", {
    channel: "INSTAGRAM",
    username: "nurabiza.cv",
  });

  it("finds a name, case and part", () => {
    expect(threadMatches(arvin, "arv")).toBe(true);
    expect(threadMatches(arvin, "Budi")).toBe(false);
  });
  it("finds a number however it is typed", () => {
    for (const q of [
      "6285155420933",
      "085155420933",
      "+62 851-5542-0933",
      "8515542",
      "0933",
    ])
      expect(threadMatches(arvin, q), q).toBe(true);
    expect(threadMatches(arvin, "0811")).toBe(false);
  });
  it("finds an Instagram @username, never its ig: key as a number", () => {
    expect(threadMatches(ig, "@nurabiza")).toBe(true);
    expect(threadMatches(ig, "abiza")).toBe(true);
    expect(threadMatches(ig, "1026239")).toBe(false);
  });
  it("an empty box matches everything", () => {
    expect(threadMatches(arvin, "  ")).toBe(true);
  });
});

describe("ThreadList with a query", () => {
  it("lists only the matches, and says so when nothing matches", () => {
    const threads = [
      thread("6285155420933", "Arvin"),
      thread("628891775676", "ali"),
    ];
    const { rerender } = render(
      <ThreadList
        threads={threads}
        active={null}
        loading={false}
        onPick={() => {}}
        query="0889"
      />,
    );
    expect(screen.getByRole("button", { name: "ali" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Arvin" })).toBeNull();
    rerender(
      <ThreadList
        threads={threads}
        active={null}
        loading={false}
        onPick={() => {}}
        query="zzz"
      />,
    );
    expect(
      screen.getByText("No chat matches that name or number."),
    ).toBeTruthy();
  });
});
