/**
 * Two tabs, Staff and Bot (owner, 2027-01-01): during the A/B test the group
 * decides the tab, and a bot chat that needs a person stays under Bot, marked.
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import type { InboxThread } from "../src/lib/inboxApi.js";
import { draftKey } from "../src/hooks/usePersistentState.js";
import { ThreadList, threadTab } from "../src/routes/chatbot/ThreadList.js";

const thread = (
  phone: string,
  over: Partial<InboxThread> = {},
): InboxThread => ({
  phone,
  name: phone,
  displayName: phone,
  channel: "WHATSAPP",
  lastText: "halo",
  lastAt: "2027-01-01T04:00:00.000Z",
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

const inTest = [
  thread("628111", { arm: "BOT", handler: "BOT", needsStaff: false }),
  thread("628222", { arm: "BOT", handler: "STAFF", needsStaff: true }),
  thread("628333", { arm: "STAFF", handler: "STAFF", needsStaff: true }),
];

const list = (threads: InboxThread[], abRunning = false) =>
  render(
    <ThreadList
      threads={threads}
      active={null}
      loading={false}
      onPick={() => {}}
      abRunning={abRunning}
    />,
  );

const rows = () =>
  [...document.querySelectorAll<HTMLElement>(".chat-thread-row")].map(
    (r) => r.dataset["phone"],
  );
const tab = (view: "STAFF" | "BOT") =>
  document.querySelector<HTMLElement>(`[data-view="${view}"]`)!;

describe("the Staff and Bot tabs", () => {
  beforeEach(() => localStorage.clear());

  it("follows the A/B group while a test runs, and marks the bot chat that needs a person", async () => {
    list(inTest, true);
    expect(document.querySelector('[data-view="ALL"]')).toBeNull();
    expect(rows()).toEqual(["628333"]);
    expect(tab("STAFF").textContent).toContain("Staff (1)");
    expect(tab("BOT").textContent).toBe("Bot (2 · 1 need staff)");
    expect(screen.queryByText("Needs staff")).toBeNull();

    await userEvent.click(tab("BOT"));
    expect(rows()).toEqual(["628111", "628222"]);
    const row = (phone: string) =>
      document.querySelector<HTMLElement>(`[data-phone="${phone}"]`)!;
    expect(within(row("628222")).getByText("Needs staff")).toBeTruthy();
    expect(within(row("628111")).queryByText("Needs staff")).toBeNull();
  });

  it("follows who answers when no test is running", async () => {
    list([
      thread("628111", { arm: null, handler: "BOT", needsStaff: false }),
      thread("628222", { arm: null, handler: "STAFF", needsStaff: true }),
    ]);
    expect(rows()).toEqual(["628222"]);
    expect(tab("BOT").textContent).toBe("Bot (1)");
    await userEvent.click(tab("BOT"));
    expect(rows()).toEqual(["628111"]);
  });

  it("takes the server's word that a test runs, not the listed chats' arms", async () => {
    // Running, but no listed chat is in the test yet: nothing is the bot's.
    list(
      [
        thread("628111", { arm: null, handler: "BOT" }),
        thread("628222", { arm: null, handler: "STAFF" }),
      ],
      true,
    );
    expect(rows()).toEqual(["628111", "628222"]);
    expect(tab("BOT").textContent).toBe("Bot (0)");
  });

  it("opens on Staff when an older build left All behind", () => {
    localStorage.setItem(draftKey("chat.handlerView"), JSON.stringify("ALL"));
    list(inTest, true);
    expect(rows()).toEqual(["628333"]);
  });

  it("puts a chat outside the bot group under Staff while a test runs", () => {
    expect(threadTab({ arm: "OVERFLOW", handler: "BOT" }, true)).toBe("STAFF");
    expect(threadTab({ arm: null, handler: "BOT" }, true)).toBe("STAFF");
    expect(threadTab({ arm: null, handler: "BOT" }, false)).toBe("BOT");
  });
});
