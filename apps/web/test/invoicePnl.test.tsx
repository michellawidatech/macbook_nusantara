/**
 * One sale's P&L on its faktur (owner ask 2026-12-08: *"add a feature to see
 * the PnL per invoice"*): a screen-only view in `InvoiceModal`, for finance
 * accounts only, that never reaches the printed sheet.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { App as AntdApp } from "antd";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { InvoiceModal } from "../src/components/Invoice.js";
import { fmtPnl } from "../src/components/PnlStatement.js";
import { fmtRp } from "../src/lib/format.js";
import { StaffContext } from "../src/hooks/useStaff.js";
import { saleProfitLoss } from "../src/lib/profitLoss.js";
import type { Staff } from "../src/lib/session.js";
import { costIndex } from "../src/lib/service.js";
import { getDb } from "../src/mock/store.js";
import type { MockDb, Order } from "../src/mock/seed.js";

vi.setConfig({ testTimeout: 60_000 });

const IN = new Date(2030, 0, 10, 10).toISOString();

const staff = (canViewFinance: boolean): Staff => ({
  id: "s-1",
  username: "dina",
  name: "Dina",
  role: "ADMIN",
  canApprove: false,
  canViewFinance,
  mustChangePassword: false,
});

function sale(): { db: MockDb; order: Order } {
  const db = structuredClone(getDb());
  const unit = db.units.find((u) => costIndex(db)(u).total > 0)!;
  const order = {
    id: "o-invoice-pnl",
    code: "SI-2030/01-000088",
    ts: IN,
    customerId: null,
    serials: [unit.serial],
    prices: { [unit.serial]: 9_000_000 },
    listPrices: { [unit.serial]: 10_000_000 },
    discount: 0,
    source: "OFFLINE",
    payMethod: "TUNAI",
    settled: true,
    extra: 50_000,
    extraNote: "Delivery",
    total: 9_050_000,
  } as Order;
  db.orders.push(order);
  db.expenses.push({
    id: "e-invoice-pnl",
    kind: "ONGKIR",
    amount: 40_000,
    date: "2030-01-10",
    method: "TUNAI",
    orderId: order.id,
  } as MockDb["expenses"][number]);
  return { db, order };
}

function open(who: Staff | null, db: MockDb, order: Order) {
  return render(
    <StaffContext.Provider value={who}>
      <AntdApp>
        <InvoiceModal db={db} order={order} open onClose={() => undefined} />
      </AntdApp>
    </StaffContext.Provider>,
  );
}

const printRoot = () =>
  document.querySelector<HTMLElement>(".invoice-print-root")!;

describe("the faktur's P&L view", () => {
  it("shows a finance account the sale's statement and its headline", async () => {
    const { db, order } = sale();
    const r = saleProfitLoss(db, order.id)!;
    open(staff(true), db, order);

    await userEvent.click(screen.getByText("Profit & loss"));
    const view = await screen.findByTestId("sale-pnl");
    // 2026-12-09: four figures — sale value, made, in the making, owed.
    const kpis = within(view).getByTestId("sale-pnl-kpis");
    const kpi = (key: string) =>
      within(kpis).getByTestId(`pnl-kpi-${key}`).textContent ?? "";
    expect(kpi("value")).toContain("Sale value");
    expect(kpi("value")).toContain(fmtRp(r.totalRevenue));
    expect(kpi("projected")).toContain("Projected profit");
    expect(kpi("projected")).toContain(fmtPnl(r.netProfit));
    expect(kpi("projected")).toContain(`${(r.margin * 100).toFixed(1)}%`);
    // 2026-12-09: no "Profit" pill; only a loss is said in words.
    if (r.netProfit >= 0) expect(kpi("projected")).not.toContain("Loss");
    else expect(kpi("projected")).toContain("Loss");
    // Paid in full: realised IS the projection, nothing outstanding.
    expect(kpi("realised")).toContain("Realised profit");
    expect(kpi("realised")).toContain(fmtPnl(r.netProfit));
    expect(kpi("outstanding")).toContain("Outstanding");
    expect(kpi("outstanding")).toContain("Paid in full");
    // 2026-12-09 (owner: "make this a table as well"): a row per item, the
    // delivery charge as a row, a total row that is the statement's totals;
    // then the selling costs, the courier among them, and the net profit.
    const items = within(view).getByTestId("sale-pnl-items");
    expect(items.textContent).toContain(order.serials[0]!);
    expect(items.textContent).toContain("Delivery");
    // (A card per row here — the test renders a phone's width.)
    expect(items.textContent).toContain("Total");
    for (const figure of [r.totalRevenue, r.totalCogs, r.grossProfit])
      expect(items.textContent).toContain(fmtPnl(figure));
    // The selling costs are the sale's operating expenses (2026-12-09).
    const costs = within(view).getByTestId("sale-pnl-costs");
    expect(costs.textContent).toContain("Operating expenses");
    expect(costs.textContent).toContain("Shipping / ongkir");
    expect(costs.textContent).toContain(fmtPnl(40_000));

    // 2026-12-09 (owner: "Revenue, COGS, GP, Opex, EBIT, Net income — in
    // order"): the six lines under the KPI strip, ABOVE the item table.
    const summary = within(view).getByTestId("pnl-summary");
    const lines = within(summary).getAllByTestId("pnl-summary-line");
    expect(lines.map((l) => l.getAttribute("data-key"))).toEqual([
      "revenue",
      "cogs",
      "grossProfit",
      "operating",
      "ebit",
      "netIncome",
    ]);
    const shown = [
      ["Revenue", fmtPnl(r.totalRevenue)],
      ["Cost of goods sold (COGS)", fmtPnl(-r.totalCogs)],
      ["Gross profit", fmtPnl(r.grossProfit)],
      ["Operating expenses", fmtPnl(-r.totalCosts)],
      ["EBIT", fmtPnl(r.netProfit)],
      ["Net income", fmtPnl(r.netProfit)],
    ];
    lines.forEach((l, i) => {
      expect(l.textContent).toContain(shown[i]![0]);
      expect(l.textContent).toContain(shown[i]![1]);
    });
    expect(lines[5]!.textContent).toContain(`${(r.margin * 100).toFixed(1)}%`);
    const before = (a: Element, b: Element) =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(before(kpis, summary)).toBe(true);
    expect(before(summary, items)).toBe(true);
    expect(before(summary, costs)).toBe(true);
    // The old gross → net block under the tables is gone.
    expect(within(view).queryByTestId("sale-pnl-net")).toBeNull();

    // Screen only: never on the paper, and the paper is still there to print.
    expect(view.closest(".no-print")).not.toBeNull();
    expect(printRoot()).not.toBeNull();
    expect(printRoot().contains(view)).toBe(false);
    const paper = printRoot().textContent ?? "";
    for (const text of ["Net income", "Gross profit", "Cost of units sold"])
      expect(paper).not.toContain(text);
    expect(paper).toContain("FAKTUR PENJUALAN");
  });

  it("shows what is collected and outstanding on a sale not fully paid", async () => {
    const { db, order } = sale();
    order.settled = false;
    order.payments = [
      {
        id: "p-dp",
        method: "TUNAI",
        amount: 3_050_000,
        state: "SETTLED",
        at: IN,
      },
      {
        id: "p-due",
        method: "TUNAI",
        amount: 6_000_000,
        state: "DUE",
        at: IN,
        dueAt: "2030-02-01",
      },
    ];
    const r = saleProfitLoss(db, order.id)!;
    open(staff(true), db, order);
    await userEvent.click(screen.getByText("Profit & loss"));
    const kpis = await screen.findByTestId("sale-pnl-kpis");
    const kpi = (key: string) =>
      within(kpis).getByTestId(`pnl-kpi-${key}`).textContent ?? "";
    expect(kpi("outstanding")).toContain(fmtRp(6_000_000));
    // 2026-12-09: what is collected is said once, under Realised profit.
    expect(kpi("realised")).toContain(
      `Collected ${fmtRp(3_050_000)} of ${fmtRp(9_050_000)}`,
    );
    expect(kpi("outstanding")).toContain(`Of ${fmtRp(9_050_000)} invoiced`);
    expect(kpi("realised")).toContain(fmtPnl(r.netProfit - 6_000_000));
  });

  it("notes what of the collected money a marketplace holds", async () => {
    const { db, order } = sale();
    delete db.settings.marketplacePotFrom;
    order.source = "SHOPEE";
    order.settled = false;
    order.payments = [
      {
        id: "p-in-balance",
        method: "MARKETPLACE",
        amount: 5_000_000,
        state: "PENDING",
        channel: "SHOPEE",
        at: IN,
      },
      {
        id: "p-awaiting",
        method: "MARKETPLACE",
        amount: 4_050_000,
        state: "PENDING",
        channel: "SHOPEE",
        at: IN,
      },
    ];
    db.settlements.push({
      id: "stl-in-balance",
      paymentId: "p-in-balance",
      orderId: order.id,
      channel: "SHOPEE",
      gross: 5_000_000,
      fees: [{ id: "f", kind: "OTHER", label: "Komisi", amount: 100_000 }],
      received: 4_900_000,
      at: IN,
      staff: "t",
    } as MockDb["settlements"][number]);
    open(staff(true), db, order);
    await userEvent.click(screen.getByText("Profit & loss"));
    const kpis = await screen.findByTestId("sale-pnl-kpis");
    // 2026-12-09: said once, beside Collected under Realised profit.
    const text = within(kpis).getByTestId("pnl-kpi-realised").textContent;
    expect(text).toContain(`Incl. ${fmtRp(5_000_000)} in Shopee balance`);
    expect(text).toContain(`${fmtRp(4_050_000)} awaiting release from Shopee`);
  });

  it("has no marketplace note on a cash sale", async () => {
    const { db, order } = sale();
    open(staff(true), db, order);
    await userEvent.click(screen.getByText("Profit & loss"));
    const kpis = await screen.findByTestId("sale-pnl-kpis");
    expect(kpis.textContent).not.toMatch(/balance|awaiting release/);
  });

  it("warns when a piece's cost is unknown", async () => {
    const { db, order } = sale();
    order.serials.push("NO-SUCH-SERIAL");
    order.prices["NO-SUCH-SERIAL"] = 1_000_000;
    open(staff(true), db, order);
    await userEvent.click(screen.getByText("Profit & loss"));
    expect(
      await screen.findByText("Cost not recorded — profit overstated"),
    ).toBeInTheDocument();
  });

  it("is not there for an account without finance access", () => {
    const { db, order } = sale();
    open(staff(false), db, order);
    expect(screen.getByText("FAKTUR PENJUALAN")).toBeInTheDocument();
    expect(screen.queryByText("Profit & loss")).toBeNull();
    expect(screen.queryByTestId("sale-pnl")).toBeNull();
    expect(document.body.textContent).not.toContain("Net income");
  });

  it("is not there outside the signed-in shell", () => {
    const { db, order } = sale();
    open(null, db, order);
    expect(screen.queryByText("Profit & loss")).toBeNull();
  });
});

describe("printing, with the P&L view showing", () => {
  it("still prints the faktur, unchanged", async () => {
    const { db, order } = sale();
    open(staff(true), db, order);
    const before = printRoot().innerHTML;
    await userEvent.click(screen.getByText("Profit & loss"));
    await screen.findByTestId("sale-pnl");
    // The sheet stays mounted — only the screen hides it — and is the
    // same sheet.
    expect(printRoot().innerHTML.replace(/\d\d:\d\d:\d\d [AP]M/, "")).toBe(
      before.replace(/\d\d:\d\d:\d\d [AP]M/, ""),
    );
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    await userEvent.click(
      screen.getByRole("button", { name: /Print invoice/ }),
    );
    expect(print).toHaveBeenCalledTimes(1);
    print.mockRestore();
  });

  it("hides the sheet on screen only — print never reads that rule", () => {
    const css = readFileSync(
      join(import.meta.dirname, "..", "src", "styles", "global.css"),
      "utf8",
    );
    const at = css.indexOf(".invoice-screen-hidden");
    expect(at).toBeGreaterThan(-1);
    expect(css.indexOf(".invoice-screen-hidden", at + 1)).toBe(-1);
    expect(css.lastIndexOf("@media", at)).toBe(
      css.lastIndexOf("@media screen", at),
    );
  });
});
