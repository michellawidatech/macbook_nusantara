/**
 * Money that moves the cash and the bank but is not profit (owner,
 * 2026-12-07): an old-system (B2Soft) receivable or payable settled
 * (`SISTEM_LAMA`), and the owner putting money in or taking it out
 * (`MODAL`). Staff had filed an old customer's payment for Macs as a balance
 * mismatch and an old receivable as interest, because Add adjustment offered
 * nothing better — and Profit & Loss showed both as income.
 *
 * Profit & Loss and the charts leave them out (`profitLoss.test.ts`,
 * `cashflowCharts.test.ts`); here: the balances and both reconciliations
 * count them, and Add adjustment offers them on both sides.
 */
import { App as AntdApp, ConfigProvider } from "antd";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { balancesOfRows, cashflowRows } from "../src/lib/cashflowRows.js";
import { posBalanceAt, potMovements } from "../src/lib/reconciliation.js";
import { makeT } from "../src/i18n/translate.js";
import { getDb } from "../src/mock/store.js";
import {
  EXPENSE_CATEGORIES,
  INCOME_REASONS,
  type MockDb,
} from "../src/mock/seed.js";
import { IncomeExpensePage } from "../src/routes/finance/CashflowPage.js";
import { pressPageAction } from "./pageActions.js";

vi.setConfig({ testTimeout: 90_000 });

const t = makeT("en");
const DAY = "2030-01-12";
const AT = new Date(2030, 0, 12, 10).toISOString();

/** The demo store with its money emptied — every figure is the test's. */
function empty(): MockDb {
  const db = structuredClone(getDb());
  db.orders = [];
  db.expenses = [];
  db.incomes = [];
  db.settlements = [];
  db.returns = [];
  db.deposits = [];
  db.pos = db.pos.map((p) => ({ ...p, payments: [] }));
  db.customers = db.customers.map((c) => ({ ...c, openingPayments: [] }));
  db.reservations = [];
  db.settings = {
    ...db.settings,
    openingCash: 0,
    openingBank: 0,
    openingBalanceAt: undefined,
  };
  delete db.settings.marketplacePotFrom;
  return db;
}

describe("old-system debts and the owner's capital", () => {
  it("are categories on both sides, kept out of Profit & Loss", () => {
    for (const list of [INCOME_REASONS, EXPENSE_CATEGORIES])
      for (const value of ["SISTEM_LAMA", "MODAL"])
        expect(list.find((c) => c.value === value)).toMatchObject({
          outsidePnl: true,
        });
  });

  it("move the cash and the bank, and both reconciliations see them", () => {
    const db = empty();
    const money = (id: string, amount: number, method: string) => ({
      id,
      amount,
      date: DAY,
      method,
      createdAt: AT,
    });
    db.incomes.push(
      { ...money("i-lama", 50_000_000, "TRANSFER"), reason: "SISTEM_LAMA" },
      { ...money("i-modal", 3_000_000, "TUNAI"), reason: "MODAL" },
    );
    db.expenses.push(
      { ...money("e-lama", 20_000_000, "TRANSFER"), kind: "SISTEM_LAMA" },
      { ...money("e-modal", 1_000_000, "TUNAI"), kind: "MODAL" },
    );
    const rows = cashflowRows(db, t);

    expect(balancesOfRows(rows, db.settings)).toMatchObject({
      bank: 30_000_000,
      cash: 2_000_000,
    });
    expect(posBalanceAt(rows, db.settings, "BANK", DAY)).toBe(30_000_000);
    expect(posBalanceAt(rows, db.settings, "CASH", DAY)).toBe(2_000_000);
    expect(
      potMovements(rows, db.settings, "BANK", DAY, DAY)
        .map((r) => r.category)
        .sort(),
    ).toEqual(["SISTEM_LAMA", "SISTEM_LAMA"]);
  });
});

/** The options of the open Select dropdown. */
const openOptions = () =>
  Array.from(
    document.querySelectorAll<HTMLElement>(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option",
    ),
  );

describe("Add adjustment", () => {
  it("offers both on money in and money out, and says they stay out of P&L", async () => {
    render(
      // Not virtual: the expense list is longer than the screenful a virtual
      // list draws, and jsdom cannot scroll it.
      <ConfigProvider virtual={false}>
        <AntdApp>
          <MemoryRouter>
            <IncomeExpensePage />
          </MemoryRouter>
        </AntdApp>
      </ConfigProvider>,
    );
    pressPageAction(/Add adjustment/);
    const dialog = (await screen.findByText("Record it")).closest(
      ".ant-modal",
    ) as HTMLElement;

    // Money in: and the reminder that a unit's money is a sale or an invoice.
    await userEvent.click(within(dialog).getByText("Income"));
    expect(dialog.textContent).toContain(
      "Payment for units belongs to a sale or a purchase invoice, not here.",
    );
    const reason = within(dialog).getByRole("combobox", { name: "Reason" });
    fireEvent.mouseDown(reason);
    const income = await waitFor(() => {
      const labels = openOptions().map((o) => o.textContent);
      expect(labels).toContain("Old-system receivable / payable");
      expect(labels).toContain("Owner capital / withdrawal");
      return openOptions();
    });
    fireEvent.click(
      income.find((o) => o.textContent === "Owner capital / withdrawal")!,
    );
    await waitFor(() =>
      expect(dialog.textContent).toContain("Stays out of Profit & Loss"),
    );

    // Money out.
    await userEvent.click(within(dialog).getByText("Expense"));
    expect(dialog.textContent).not.toContain(
      "Payment for units belongs to a sale or a purchase invoice, not here.",
    );
    fireEvent.mouseDown(
      within(dialog).getByRole("combobox", { name: "Reason" }),
    );
    const expense = await waitFor(() => {
      const labels = openOptions().map((o) => o.textContent);
      expect(labels).toContain("Old-system receivable / payable");
      expect(labels).toContain("Owner capital / withdrawal");
      return openOptions();
    });
    fireEvent.click(
      expense.find((o) => o.textContent === "Old-system receivable / payable")!,
    );
    await waitFor(() =>
      expect(dialog.textContent).toContain("Stays out of Profit & Loss"),
    );
  });
});
