/**
 * The A/B test card on Chatbot → Evaluation (owner, 2026-12-28): the owner
 * starts it with a share and a daily cap, staff only read it, and a running
 * test shows the three groups side by side.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntdApp } from "antd";
import type { AbArm, AbArmSummary, AbReport } from "../src/lib/chatApi.js";

const arm = (a: AbArm, chats: number, buyers: number): AbArmSummary => ({
  arm: a,
  chats,
  answeredPct: 100,
  firstReplyMedianS: 30,
  within5MinPct: 90,
  wroteAgainPct: 50,
  oneMessagePct: 20,
  botRepliesPerChat: a === "BOT" ? 2 : 0,
  staffRepliesPerChat: 1,
  handedOverPct: 10,
  switchedOn: a === "STAFF" ? 1 : 0,
  buyers,
  buyerPct: chats ? (buyers / chats) * 100 : null,
  revenue: String(buyers * 9_000_000),
});

const idle: AbReport = {
  config: null,
  running: false,
  asOf: "2026-12-28T10:00:00.000Z",
  saleWindowDays: 14,
  arms: [],
  difference: null,
};
const running: AbReport = {
  config: { start: "2026-12-28T10:00:00.000Z", end: null, pct: 25, cap: 10 },
  running: true,
  asOf: "2026-12-28T10:00:00.000Z",
  saleWindowDays: 14,
  arms: [arm("BOT", 10, 1), arm("STAFF", 30, 2), arm("OVERFLOW", 3, 0)],
  difference: { diffPct: 3.3, lowPct: -15, highPct: 21, conclusive: false },
};

const getAbReport = vi.fn<() => Promise<AbReport>>();
const startAbTest = vi.fn<(pct: number, cap: number) => Promise<AbReport>>();
const stopAbTest = vi.fn<() => Promise<AbReport>>();
vi.mock("../src/lib/chatApi.js", async (original) => ({
  ...(await original<typeof import("../src/lib/chatApi.js")>()),
  getAbReport: () => getAbReport(),
  startAbTest: (p: number, c: number) => startAbTest(p, c),
  stopAbTest: () => stopAbTest(),
}));

const { AbTestCard } = await import("../src/routes/chatbot/AbTestCard.js");

vi.setConfig({ testTimeout: 90_000 });

const draw = (isOwner: boolean) =>
  render(
    <AntdApp>
      <AbTestCard isOwner={isOwner} />
    </AntdApp>,
  );

beforeEach(() => {
  getAbReport.mockReset();
  startAbTest.mockReset();
  stopAbTest.mockReset();
});

describe("the A/B test card", () => {
  it("lets the owner start a test with the share and the daily cap", async () => {
    getAbReport.mockResolvedValue(idle);
    startAbTest.mockResolvedValue(running);
    draw(true);
    expect(
      await screen.findByText(/No A\/B test has run yet/),
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: /Start A\/B test/ }),
    );
    await userEvent.click(await screen.findByRole("button", { name: "OK" }));
    expect(startAbTest).toHaveBeenCalledWith(25, 10);
    expect(await screen.findByText(/Running since/)).toBeInTheDocument();
    const table = screen.getByRole("table");
    expect(within(table).getByText("New chats")).toBeInTheDocument();
    expect(within(table).getByText("30")).toBeInTheDocument();
    expect(screen.getByText(/Not enough chats yet/)).toBeInTheDocument();
  });

  it("shows staff the figures and no start or stop", async () => {
    getAbReport.mockResolvedValue(running);
    draw(false);
    expect(await screen.findByText(/Running since/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Stop A\/B test/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Start A\/B test/ }),
    ).toBeNull();
  });

  it("lets the owner stop a running test", async () => {
    getAbReport.mockResolvedValue(running);
    stopAbTest.mockResolvedValue({
      ...running,
      running: false,
      config: { ...running.config!, end: "2026-12-29T10:00:00.000Z" },
    });
    draw(true);
    await userEvent.click(
      await screen.findByRole("button", { name: /Stop A\/B test/ }),
    );
    await userEvent.click(await screen.findByRole("button", { name: "OK" }));
    expect(stopAbTest).toHaveBeenCalled();
    expect(await screen.findByText(/Stopped on/)).toBeInTheDocument();
  });
});
