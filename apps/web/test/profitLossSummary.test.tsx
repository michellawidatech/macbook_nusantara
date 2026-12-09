/**
 * The six-line summary (owner 2026-12-09): *"Make sure the PnL covers these:
 * Revenue, COGS, GP, Opex, EBIT, Net income — in order. Then the detail can
 * be seen below these 6 lines."* On the Statement tab, in the By month table,
 * and on one sale's P&L (test/invoicePnl.test.tsx).
 */
import { App as AntdApp } from "antd";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { fmtPnl, PnlSummary } from "../src/components/PnlStatement.js";
import { ProfitLossPage } from "../src/routes/finance/ProfitLossPage.js";
import { getDb, mutate } from "../src/mock/store.js";
import type { Order } from "../src/mock/seed.js";

vi.setConfig({ testTimeout: 90_000 });

// The export's writer, caught: what the Statement export would write.
const written = vi.hoisted(() => ({
  rows: [] as unknown[],
  cols: [] as string[],
}));
vi.mock("../src/lib/tableExport.js", () => {
  const take = (o: {
    rows: readonly unknown[];
    columns: readonly { title: string }[];
  }) => {
    written.rows = [...o.rows];
    written.cols = o.columns.map((c) => c.title);
  };
  return { exportXlsx: take, exportPdf: take };
});

const SIX = [
  "Revenue",
  "Cost of goods sold (COGS)",
  "Gross profit",
  "Operating expenses",
  "EBIT",
  "Net income",
];

/** Each string found in `text` after the one before it. */
function inOrder(text: string, parts: readonly string[]): boolean {
  let at = -1;
  for (const p of parts) {
    const next = text.indexOf(p, at + 1);
    if (next <= at) return false;
    at = next;
  }
  return true;
}

function page() {
  const base = getDb().orders.find((o) => o.serials.length > 0)!;
  if (!getDb().orders.some((o) => o.id === "o-pnl-six"))
    mutate((d) => {
      d.orders.push({
        ...structuredClone(base),
        id: "o-pnl-six",
        code: "SI-PNL-SIX",
        ts: new Date().toISOString(),
      } as Order);
    });
  return render(
    <AntdApp>
      <MemoryRouter>
        <ProfitLossPage />
      </MemoryRouter>
    </AntdApp>,
  );
}

describe("the Statement tab", () => {
  it("opens with the six lines in order, the details below them", async () => {
    page();
    // The page opens on Sales (2026-12-09); the Statement is the next tab.
    await userEvent.click(screen.getByRole("tab", { name: "Statement" }));
    const summary = await screen.findByTestId("pnl-summary");
    const lines = within(summary).getAllByTestId("pnl-summary-line");
    expect(lines.map((l) => l.getAttribute("data-key"))).toEqual([
      "revenue",
      "cogs",
      "grossProfit",
      "operating",
      "ebit",
      "netIncome",
    ]);
    lines.forEach((l, i) => expect(l.textContent).toContain(SIX[i]));
    expect(summary.textContent).toContain("% of revenue");
    expect(lines[0]!.textContent).toContain("100.0%");
    // The non-operating result is explained, not a seventh line.
    expect(
      within(summary).getByRole("button", {
        name: "EBIT plus non-operating income less non-operating expenses (see details)",
      }),
    ).toBeTruthy();

    const details = screen.getByTestId("pnl-details");
    expect(
      summary.compareDocumentPosition(details) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(details.textContent).toContain("Details");
    expect(
      inOrder(details.textContent ?? "", [
        "Revenue",
        "Total revenue",
        "Cost of goods sold (COGS)",
        "Gross profit",
        "Operating expenses",
        "Total operating expenses",
        "EBIT",
        "Non-operating income & expenses",
        "Net income",
      ]),
    ).toBe(true);
    // The old names are gone.
    for (const old of ["Net operating income", "Net profit"])
      expect(details.textContent).not.toContain(old);

    // A line of the details still lists its transactions on the right.
    await userEvent.click(within(details).getByText("Sales"));
    expect(
      (await screen.findAllByText("Invoice profit")).length,
    ).toBeGreaterThan(0);
  });
});

describe("the Statement export", () => {
  it("writes the six lines first, then the details, in the same order", async () => {
    page();
    await userEvent.click(screen.getByRole("button", { name: /Export/ }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Download" }),
    );
    expect(written.cols).toEqual(["Account", "Amount", "% of revenue"]);
    const labels = (written.rows as { label: string }[]).map((r) => r.label);
    expect(labels.slice(0, 7)).toEqual(["Summary", ...SIX]);
    expect(labels[7]).toBe("Details");
    expect(
      inOrder(labels.slice(8).join("\n"), [
        "Revenue",
        "Total revenue",
        "Cost of goods sold (COGS)",
        "Gross profit",
        "Operating expenses",
        "EBIT",
        "Non-operating income & expenses",
        "Net income",
      ]),
    ).toBe(true);
  });
});

describe("the By month tab", () => {
  it("has the six figures as columns, in order", async () => {
    page();
    await userEvent.click(screen.getByRole("tab", { name: "By month" }));
    const table = await screen.findByTestId("pnl-months-table");
    // A card per month at the test's (phone) width: label/value lines in
    // the columns' order.
    expect(
      inOrder(table.textContent ?? "", [
        "Revenue",
        "Cost of goods sold (COGS)",
        "Gross profit",
        "Operating expenses",
        "EBIT",
        "Net income",
      ]),
    ).toBe(true);
  });
});

describe("a loss on the summary", () => {
  it("is brackets, the error colour and the word — not colour alone", () => {
    render(
      <PnlSummary
        lines={[
          {
            key: "revenue",
            amount: 1_000_000,
            deduct: false,
            subtotal: false,
            ofRevenue: 1,
          },
          {
            key: "netIncome",
            amount: -250_000,
            deduct: false,
            subtotal: true,
            ofRevenue: -0.25,
          },
        ]}
      />,
    );
    const [, net] = screen.getAllByTestId("pnl-summary-line");
    expect(net!.textContent).toContain(fmtPnl(-250_000));
    expect(net!.textContent).toContain("Loss");
    expect(net!.textContent).toContain("(25.0%)");
  });
});
