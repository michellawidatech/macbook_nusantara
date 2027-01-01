/**
 * A sales invoice's own page (owner ask 2026-12-09: *"for the invoice, we can
 * just click it in the history of transaction, and it will actually open up a
 * new page like inbound, not like a popup when seeing the receipt"*).
 *
 * - Transaction History's order number is a real link to
 *   `/finance/transactions/:orderId`; the receipt icon still opens the
 *   printable faktur popup.
 * - The page opens on the invoice; finance accounts get *Invoice | Profit &
 *   loss* and the P&L with its KPI row.
 * - A sale that is not this store's (or not anybody's) is the usual 404.
 */
import { pressPageAction } from "./pageActions.js";
import { App as AntdApp } from "antd";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { StaffContext } from "../src/hooks/useStaff.js";
import type { Staff } from "../src/lib/session.js";
import { fmtRp } from "../src/lib/format.js";
import { getDb, mutate } from "../src/mock/store.js";
import type { Order } from "../src/mock/seed.js";
import { SaleDetailPage } from "../src/routes/finance/SaleDetailPage.js";
import { TransactionsPage } from "../src/routes/finance/TransactionsPage.js";

vi.setConfig({ testTimeout: 90_000 });

const staff = (canViewFinance: boolean): Staff => ({
  id: "s-1",
  username: "dina",
  name: "Dina",
  role: "ADMIN",
  canApprove: false,
  canViewFinance,
  mustChangePassword: false,
});

const ID = "o-detail-page";
const CODE = "SI-DETAIL-PAGE-01";
const SHOPEE_ID = "o-detail-shopee";

function desktop() {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string): MediaQueryList =>
      ({
        matches: /min-width/.test(query),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  });
}

beforeAll(() => {
  const unit = getDb().units[0]!;
  mutate((d) => {
    d.orders.push({
      id: ID,
      code: CODE,
      ts: new Date().toISOString(),
      customerId: null,
      serials: [unit.serial],
      prices: { [unit.serial]: 7_000_000 },
      discount: 0,
      source: "OFFLINE",
      payMethod: "TUNAI",
      settled: false,
      total: 7_000_000,
      payments: [
        {
          id: "p-detail-dp",
          method: "TUNAI",
          amount: 2_000_000,
          state: "SETTLED",
          at: new Date().toISOString(),
        },
        {
          id: "p-detail-due",
          method: "TUNAI",
          amount: 5_000_000,
          state: "DUE",
          at: new Date().toISOString(),
          dueAt: "2099-01-01",
        },
      ],
    } as Order);
    // A Shopee sale whose payout is recorded: collected, but in Shopee's
    // seller balance rather than the bank (owner 2026-12-09).
    d.orders.push({
      id: SHOPEE_ID,
      code: "SI-DETAIL-SHOPEE-01",
      ts: new Date().toISOString(),
      customerId: null,
      serials: [],
      prices: {},
      discount: 0,
      source: "SHOPEE",
      payMethod: "MARKETPLACE",
      settled: false,
      total: 5_200_000,
      payments: [
        {
          id: "p-detail-shopee",
          method: "MARKETPLACE",
          amount: 5_200_000,
          state: "PENDING",
          channel: "SHOPEE",
          at: new Date().toISOString(),
        },
      ],
    } as Order);
    d.settlements.push({
      id: "stl-detail-shopee",
      paymentId: "p-detail-shopee",
      orderId: SHOPEE_ID,
      channel: "SHOPEE",
      gross: 5_200_000,
      fees: [{ id: "f", kind: "OTHER", label: "Komisi", amount: 200_000 }],
      received: 5_000_000,
      at: new Date().toISOString(),
      staff: "t",
    } as (typeof d.settlements)[number]);
  });
});

function app(path: string, who: Staff | null = staff(true)) {
  return render(
    <StaffContext.Provider value={who}>
      <AntdApp>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route
              path="/finance/transactions"
              element={<TransactionsPage />}
            />
            <Route
              path="/finance/transactions/:orderId"
              element={<SaleDetailPage />}
            />
          </Routes>
        </MemoryRouter>
      </AntdApp>
    </StaffContext.Provider>,
  );
}

describe("Transaction History's order number", () => {
  it("is a link to the sale's own page", async () => {
    desktop();
    app("/finance/transactions");
    const [text] = await screen.findAllByText(CODE);
    const link = text!.closest("a")!;
    expect(link).not.toBeNull();
    expect(link.getAttribute("href")).toBe(`/finance/transactions/${ID}`);
    await userEvent.click(link);
    const page = await screen.findByTestId("sale-detail");
    expect(within(page).getByTestId("sale-detail-invoice")).toBeTruthy();
  });

  it("leaves the receipt icon opening the printable faktur", async () => {
    desktop();
    app("/finance/transactions");
    const receipt = await screen.findByRole("button", {
      name: `Receipt for ${CODE}`,
    });
    await userEvent.click(receipt);
    expect(await screen.findByText("FAKTUR PENJUALAN")).toBeInTheDocument();
    expect(screen.queryByTestId("sale-detail")).toBeNull();
  });
});

describe("the sale's page", () => {
  it("opens on the invoice: items, payments, collected and outstanding", async () => {
    app(`/finance/transactions/${ID}`);
    const page = await screen.findByTestId("sale-detail");
    // The sale's code is the page title, as an inbound's is.
    expect(screen.getAllByText(CODE).length).toBeGreaterThan(0);
    const invoice = within(page).getByTestId("sale-detail-invoice");
    expect(invoice.textContent).toContain(getDb().units[0]!.serial);
    expect(invoice.textContent).toContain(fmtRp(7_000_000));
    expect(invoice.textContent).toContain(fmtRp(2_000_000));
    expect(invoice.textContent).toContain(fmtRp(5_000_000));
    expect(invoice.textContent).toContain("Outstanding");
    expect(screen.queryByTestId("sale-pnl")).toBeNull();
  });

  it("notes collected money still in a marketplace's balance", async () => {
    app(`/finance/transactions/${SHOPEE_ID}`);
    const page = await screen.findByTestId("sale-detail");
    const invoice = within(page).getByTestId("sale-detail-invoice");
    expect(invoice.textContent).toContain(
      `Incl. ${fmtRp(5_200_000)} in Shopee balance`,
    );
    await userEvent.click(screen.getByText("Profit & loss"));
    const kpis = await screen.findByTestId("sale-pnl-kpis");
    expect(within(kpis).getByTestId("pnl-kpi-realised").textContent).toContain(
      `Incl. ${fmtRp(5_200_000)} in Shopee balance`,
    );
  });

  it("has no marketplace note on a cash sale", async () => {
    app(`/finance/transactions/${ID}`);
    const page = await screen.findByTestId("sale-detail");
    expect(page.textContent).not.toMatch(/balance|awaiting release/);
    await userEvent.click(screen.getByText("Profit & loss"));
    const kpis = await screen.findByTestId("sale-pnl-kpis");
    expect(kpis.textContent).not.toMatch(/balance|awaiting release/);
  });

  it("gives a finance account the P&L with its KPI row", async () => {
    app(`/finance/transactions/${ID}`);
    await userEvent.click(await screen.findByText("Profit & loss"));
    const kpis = await screen.findByTestId("sale-pnl-kpis");
    // Who and when, beside the view switch (2026-12-09).
    expect(screen.getByTestId("sale-pnl-meta").textContent).toContain(" · ");
    for (const label of [
      "Sale value",
      "Realised profit",
      "Projected profit",
      "Outstanding",
    ])
      expect(kpis.textContent).toContain(label);
    expect(kpis.textContent).toContain(fmtRp(5_000_000));
  });

  it("opens on the P&L when the link asks for it", async () => {
    app(`/finance/transactions/${ID}?view=pnl`);
    expect(await screen.findByTestId("sale-pnl")).toBeInTheDocument();
  });

  it("has no P&L for an account without finance access", async () => {
    app(`/finance/transactions/${ID}?view=pnl`, staff(false));
    await screen.findByTestId("sale-detail");
    expect(screen.queryByText("Profit & loss")).toBeNull();
    expect(screen.queryByTestId("sale-pnl")).toBeNull();
  });

  it("prints through the faktur popup", async () => {
    app(`/finance/transactions/${ID}`);
    await screen.findByTestId("sale-detail");
    act(() => pressPageAction(/Print invoice/));
    expect(await screen.findByText("FAKTUR PENJUALAN")).toBeInTheDocument();
  });

  it("is a 404 for a sale that is not there", async () => {
    app("/finance/transactions/o-no-such-sale");
    expect(await screen.findByText("Sale not found")).toBeInTheDocument();
  });
});
