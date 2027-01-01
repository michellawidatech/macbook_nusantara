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
  purchases: [],
};
const running: AbReport = {
  config: { start: "2026-12-28T10:00:00.000Z", end: null, pct: 25, cap: 10 },
  running: true,
  asOf: "2026-12-28T10:00:00.000Z",
  saleWindowDays: 14,
  arms: [arm("BOT", 10, 1), arm("STAFF", 30, 2), arm("OVERFLOW", 3, 0)],
  difference: { diffPct: 3.3, lowPct: -15, highPct: 21, conclusive: false },
  purchases: [],
};
const bought: AbReport = {
  ...running,
  purchases: [
    {
      code: "SI-2026/12-000002",
      at: "2026-12-31T05:00:00.000Z",
      total: "8500000",
      platform: "WHATSAPP",
      group: "BOT",
      daysFromFirstMessage: 3,
      botReplied: true,
      handedOver: false,
      convertedByBot: true,
    },
    {
      code: "SI-2026/12-000001",
      at: "2026-12-30T05:00:00.000Z",
      total: "4000000",
      platform: "SHOPEE",
      group: "NO_PHONE",
      daysFromFirstMessage: null,
      botReplied: false,
      handedOver: false,
      convertedByBot: false,
    },
  ],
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

const exportXlsx = vi.fn();
vi.mock("../src/lib/tableExport.js", () => ({
  exportXlsx: (o: unknown) => exportXlsx(o),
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
    const table = screen.getAllByRole("table")[0]!;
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

  it("lists the purchases and exports them", async () => {
    getAbReport.mockResolvedValue(bought);
    draw(false);
    const row = (await screen.findByText("SI-2026/12-000002")).closest("tr")!;
    expect(within(row).getByText("Bot")).toBeInTheDocument();
    expect(within(row).getByText("WhatsApp")).toBeInTheDocument();
    expect(within(row).getByText("Rp 8.500.000")).toBeInTheDocument();
    expect(within(row).getByLabelText("Converted by bot")).toBeInTheDocument();
    const other = screen.getByText("SI-2026/12-000001").closest("tr")!;
    expect(within(other).getByText("No phone")).toBeInTheDocument();
    expect(within(other).getByText("None")).toBeInTheDocument();
    expect(within(other).queryByLabelText("Converted by bot")).toBeNull();

    await userEvent.click(
      screen.getByRole("button", { name: /Export \.xlsx/ }),
    );
    const sheet = exportXlsx.mock.calls[0]![0] as {
      rows: AbReport["purchases"];
      columns: {
        value: (r: AbReport["purchases"][number]) => unknown;
        width?: number;
      }[];
    };
    // Excel reads these as characters, not the screen's pixels.
    for (const c of sheet.columns)
      expect(c.width ?? 16).toBeLessThanOrEqual(30);
    expect(sheet.rows).toHaveLength(2);
    expect(sheet.columns.map((c) => c.value(sheet.rows[1]!))).toContain(
      "No phone",
    );
  });
});
