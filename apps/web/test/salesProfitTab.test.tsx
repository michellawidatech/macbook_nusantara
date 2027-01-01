/**
 * The P&L page's plain Sales tab (owner ask 2026-12-09): one row per invoice
 * — date, invoice, customer, items, revenue, cost, profit — with a total; its
 * Download writes every invoice with the total. The inbounds, with what sold
 * and the potential profit of what has not, are the Inbound tab.
 */
import { App as AntdApp } from "antd";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ProfitLossPage } from "../src/routes/finance/ProfitLossPage.js";
import { getDb, mutate } from "../src/mock/store.js";
import type { Order } from "../src/mock/seed.js";
import { fmtRp } from "../src/lib/format.js";
import {
  invoiceProfits,
  itemsText,
  monthPeriod,
} from "../src/lib/profitLoss.js";

vi.setConfig({ testTimeout: 90_000 });

const written = vi.hoisted(() => ({
  filename: "",
  cols: [] as string[],
  rows: [] as unknown[],
  totals: {} as Record<string, unknown>,
}));
vi.mock("../src/lib/tableExport.js", () => {
  const take = (o: {
    filename: string;
    rows: readonly unknown[];
    columns: readonly { title: string }[];
    totals?: Record<string, unknown>;
  }) => {
    written.filename = o.filename;
    written.rows = [...o.rows];
    written.cols = o.columns.map((c) => c.title);
    written.totals = o.totals ?? {};
  };
  return { exportXlsx: take, exportPdf: take };
});

function page() {
  const base = getDb().orders.find((o) => o.serials.length > 0)!;
  if (!getDb().orders.some((o) => o.id === "o-pnl-sales"))
    mutate((d) => {
      d.orders.push({
        ...structuredClone(base),
        id: "o-pnl-sales",
        code: "SI-PNL-SALES",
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

describe("the Sales tab", () => {
  it("has one row per invoice with who, what, revenue, cost and profit", async () => {
    page();
    // Statement first, then Sales, Inbound, By month (owner 2026-12-09).
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Statement",
      "Sales",
      "Inbound",
      "By month",
    ]);
    await userEvent.click(screen.getByRole("tab", { name: "Sales" }));
    const sales = await screen.findByTestId("pnl-sales");
    const rows = invoiceProfits(getDb(), monthPeriod(new Date()));
    const mine = rows.find((r) => r.code === "SI-PNL-SALES")!;
    expect(mine.items.length).toBeGreaterThan(0);
    expect(mine.profit).toBe(mine.revenue - mine.cost);

    // A card per invoice at the test's (phone) width.
    expect(within(sales).getByText("SI-PNL-SALES")).toBeTruthy();
    expect(sales.textContent).toContain(itemsText(mine.items));
    expect(sales.textContent).toContain(fmtRp(mine.revenue));
    expect(sales.textContent).toContain(fmtRp(mine.cost));
    expect(sales.textContent).toContain(fmtRp(mine.profit));
    // The totals, under the heading.
    expect(sales.textContent).toContain(
      `Profit ${fmtRp(rows.reduce((n, r) => n + r.profit, 0))}`,
    );
    await userEvent.click(screen.getByRole("tab", { name: "Inbound" }));
    expect(
      (await screen.findByTestId("pnl-sales-inbounds")).textContent,
    ).toContain("Potential profit");
  });

  it("downloads every invoice, with the total", async () => {
    page();
    await userEvent.click(screen.getByRole("tab", { name: "Sales" }));
    const sales = await screen.findByTestId("pnl-sales");
    await userEvent.click(
      within(sales).getByRole("button", { name: /Download/ }),
    );
    await userEvent.click(await screen.findByText("Excel (.xlsx)"));
    expect(written.filename).toMatch(/^laba-rugi-penjualan-.*\.xlsx$/);
    expect(written.cols).toEqual([
      "Date",
      "Invoice",
      "Customer",
      "Items sold",
      "Revenue",
      "Cost",
      "Profit",
    ]);
    const rows = invoiceProfits(getDb(), monthPeriod(new Date()));
    expect(written.rows).toHaveLength(rows.length);
    expect(written.totals.profit).toBe(rows.reduce((n, r) => n + r.profit, 0));
  });

  it("narrows the list, its totals and its Download with the search", async () => {
    page();
    await userEvent.click(screen.getByRole("tab", { name: "Sales" }));
    const sales = await screen.findByTestId("pnl-sales");
    await userEvent.type(
      within(sales).getByRole("textbox", {
        name: "Search invoice, customer or item",
      }),
      "SI-PNL-SALES",
    );
    expect(sales.textContent).toContain("1 invoices");
    await userEvent.click(
      within(sales).getByRole("button", { name: /Download/ }),
    );
    await userEvent.click(await screen.findByText("Excel (.xlsx)"));
    expect(written.rows).toHaveLength(1);
  });
});
