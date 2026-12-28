/**
 * The chat list separates what staff answer from what the bot answers
 * (owner, 2026-12-28).
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import type { InboxThread } from "../src/lib/inboxApi.js";
import { ThreadList } from "../src/routes/chatbot/ThreadList.js";

const thread = (
  phone: string,
  name: string,
  over: Partial<InboxThread> = {},
): InboxThread => ({
  phone,
  name,
  displayName: name,
  channel: "WHATSAPP",
  lastText: "halo",
  lastAt: "2026-12-28T04:00:00.000Z",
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

const threads = [
  thread("628111", "Bot chat", { handler: "BOT", handlerReason: null }),
  thread("628222", "Handed over", {
    handler: "STAFF",
    handlerReason: "HANDED_OVER",
    needsReply: true,
  }),
  thread("628333", "A/B staff", {
    handler: "STAFF",
    handlerReason: "AB_STAFF",
  }),
];

const rows = () =>
  [...document.querySelectorAll<HTMLElement>(".chat-thread-row")].map(
    (r) => r.dataset["phone"],
  );

describe("who answers each chat", () => {
  beforeEach(() => localStorage.clear());

  it("opens on the chats staff answer, and switches to the bot's and to all", async () => {
    render(
      <ThreadList
        threads={threads}
        active={null}
        loading={false}
        onPick={() => {}}
      />,
    );
    expect(rows()).toEqual(["628222", "628333"]);
    const staffOption = document.querySelector('[data-view="STAFF"]')!;
    expect(staffOption.textContent).toContain("Staff answers (2)");
    await userEvent.click(document.querySelector('[data-view="BOT"]')!);
    expect(rows()).toEqual(["628111"]);
    await userEvent.click(document.querySelector('[data-view="ALL"]')!);
    expect(rows()).toEqual(["628111", "628222", "628333"]);
  });

  it("tags every row Staff or Bot", async () => {
    render(
      <ThreadList
        threads={threads}
        active={null}
        loading={false}
        onPick={() => {}}
      />,
    );
    await userEvent.click(document.querySelector('[data-view="ALL"]')!);
    const row = (phone: string) =>
      document.querySelector<HTMLElement>(`[data-phone="${phone}"]`)!;
    expect(within(row("628111")).getByText("Bot")).toBeTruthy();
    expect(within(row("628222")).getByText("Staff")).toBeTruthy();
    expect(
      row("628333").querySelector('[data-handler="STAFF"]'),
    ).not.toBeNull();
    expect(screen.queryAllByText("Staff")).toHaveLength(2);
  });
});
