import { describe, expect, it } from "vitest";
import { chatHandler, type ChatHandlerFacts } from "../src/chatHandler.js";

const bot: ChatHandlerFacts = {
  abStaff: false,
  autoReply: true,
  instagram: false,
  instagramBotOn: true,
  humanAgentOnly: false,
  handedOver: false,
  botTurns: 0,
  replyLimit: 3,
  openTasks: 0,
  staffActive: false,
  botGroup: false,
};

describe("who answers a chat (2026-12-28)", () => {
  it("is the bot when nothing says otherwise", () => {
    expect(chatHandler(bot)).toEqual({ handler: "BOT", reason: null });
    expect(chatHandler({ ...bot, botTurns: 2 }).handler).toBe("BOT");
    expect(
      chatHandler({ ...bot, instagram: true, instagramBotOn: true }).handler,
    ).toBe("BOT");
  });

  it("is staff, with the reason somebody can act on", () => {
    const cases: [Partial<ChatHandlerFacts>, string][] = [
      [{ abStaff: true }, "AB_STAFF"],
      [{ autoReply: false }, "BOT_OFF"],
      [{ instagram: true, instagramBotOn: false }, "INSTAGRAM_OFF"],
      [{ humanAgentOnly: true }, "HUMAN_WINDOW"],
      [{ handedOver: true }, "HANDED_OVER"],
      [{ botTurns: 3 }, "LIMIT"],
      [{ openTasks: 1 }, "TASK"],
      [{ staffActive: true }, "STAFF_ACTIVE"],
    ];
    for (const [over, reason] of cases)
      expect(chatHandler({ ...bot, ...over })).toEqual({
        handler: "STAFF",
        reason,
      });
  });

  it("names the first reason when several hold", () => {
    expect(
      chatHandler({ ...bot, abStaff: true, autoReply: false, handedOver: true })
        .reason,
    ).toBe("AB_STAFF");
    expect(
      chatHandler({ ...bot, handedOver: true, botTurns: 5, openTasks: 2 })
        .reason,
    ).toBe("HANDED_OVER");
  });

  it("never hands a bot-group chat over for its reply count", () => {
    const f = { ...bot, botGroup: true, botTurns: 9, replyLimit: 3 };
    expect(chatHandler(f)).toEqual({ handler: "BOT", reason: null });
    expect(chatHandler({ ...f, handedOver: true }).reason).toBe("HANDED_OVER");
  });
});
