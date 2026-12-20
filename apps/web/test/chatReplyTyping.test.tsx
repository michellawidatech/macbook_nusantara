/**
 * Typing a reply on /chat redraws the reply box and nothing else (owner
 * report 2026-12-20: "why is typing in the chatbot so slow"). The reply's
 * text used to live on the whole inbox, so every keystroke redrew every
 * bubble, the thread list and the profile panel — and wrote localStorage.
 */
import { useState } from "react";
import { App as AntdApp } from "antd";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InboxConversation, InboxThread } from "../src/lib/inboxApi.js";

const PHONE = "628980092978";

const THREADS: InboxThread[] = [
  {
    phone: PHONE,
    name: "Michella",
    displayName: "Michella Arlene Wijaya R.",
    channel: "WHATSAPP",
    lastText: "Ok ok",
    lastAt: "2026-10-14T03:34:00.000Z",
    lastReply: null,
    needsReply: true,
    pending: 1,
    autoReply: true,
    handoff: null,
    openActions: [],
    windowClosesAt: "2026-10-16T03:34:00.000Z",
    unread: 3,
    tags: { lead: true, reservation: true, escalation: false },
    leadScore: 72,
  },
  {
    phone: "628111000888",
    name: null,
    displayName: null,
    channel: "WHATSAPP",
    lastText: "Halo",
    lastAt: "2026-10-14T02:00:00.000Z",
    lastReply: "Halo kak",
    needsReply: false,
    pending: 0,
    autoReply: true,
    handoff: null,
    openActions: [],
    windowClosesAt: "2026-10-15T02:00:00.000Z",
    unread: 0,
    tags: { lead: false, reservation: false, escalation: true },
    leadScore: null,
  },
];

const BOT_TEXT = "Ada kak, Air M2 8/256 siap 😊";

const CONVERSATION: InboxConversation = {
  phone: PHONE,
  name: "Michella",
  channel: "WHATSAPP",
  windowClosesAt: "2026-10-16T03:34:00.000Z",
  messages: [
    {
      id: "m1",
      waMessageId: "wamid.1",
      text: "Air M2 ada?",
      at: "2026-10-14T03:30:00.000Z",
      direction: "IN",
      status: "DIJAWAB_AGEN",
      msgType: "text",
      handoff: null,
      reply: {
        text: BOT_TEXT,
        byAgent: true,
        by: null,
        at: "2026-10-14T03:30:10.000Z",
        evaluation: null,
      },
    },
    {
      id: "m2",
      waMessageId: "wamid.2",
      text: "Harganya?",
      at: "2026-10-14T03:31:00.000Z",
      direction: "IN",
      status: "DIJAWAB_STAF",
      msgType: "text",
      handoff: null,
      reply: {
        text: "Rp 9.500.000 kak",
        byAgent: false,
        by: "Ersen",
        at: "2026-10-14T03:32:00.000Z",
        evaluation: null,
      },
    },
  ],
  summary: null,
  directive: null,
  handoff: null,
  autoReply: { enabled: true, by: null, at: null },
  customer: null,
  actions: [],
  profile: null,
  lead: { on: true, score: 72, by: "BOT" },
  reservations: [],
};

const markRead = vi.fn(async (_phone: string) => ({ ok: true as const }));
let ratingRenders = 0;

vi.mock("../src/lib/inboxApi.js", async (original) => ({
  ...(await original<typeof import("../src/lib/inboxApi.js")>()),
  listThreads: async () => ({ threads: THREADS }),
  getConversation: async () => CONVERSATION,
  markRead: (phone: string) => markRead(phone),
}));
vi.mock("../src/lib/chatApi.js", async (original) => ({
  ...(await original<typeof import("../src/lib/chatApi.js")>()),
  agentStatus: async () => ({ enabled: true, mode: "api-key" }),
}));
vi.mock("../src/routes/chatbot/ReplyRating.js", () => ({
  ReplyRating: () => {
    ratingRenders += 1;
    return null;
  },
}));

const { ChatInbox } = await import("../src/routes/chatbot/ChatPage.js");

vi.setConfig({ testTimeout: 90_000 });

function Harness() {
  const [picked, setPicked] = useState<string | null>(PHONE);
  return <ChatInbox picked={picked} onPick={setPicked} />;
}

beforeEach(() => {
  localStorage.clear();
});

describe("typing a reply", () => {
  it("does not redraw the conversation on each keystroke", async () => {
    const user = userEvent.setup();
    render(
      <AntdApp>
        <Harness />
      </AntdApp>,
    );
    const box = await screen.findByRole("textbox", { name: "Reply" });
    await screen.findByText(BOT_TEXT);
    // Let the opening reads (mark read, agent status) settle.
    await waitFor(() => expect(markRead).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    const before = ratingRenders;
    await user.type(box, "halo kak");
    expect(box).toHaveValue("halo kak");
    expect(ratingRenders).toBe(before);
  });

  it("still keeps the draft per chat on this device", async () => {
    const user = userEvent.setup();
    render(
      <AntdApp>
        <Harness />
      </AntdApp>,
    );
    const box = await screen.findByRole("textbox", { name: "Reply" });
    await user.type(box, "siap");
    await waitFor(() =>
      expect(localStorage.getItem(`nusantara.draft.chat.reply.${PHONE}`)).toBe(
        JSON.stringify("siap"),
      ),
    );
  });
});
