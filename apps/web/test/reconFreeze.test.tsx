/**
 * Reconciled days are frozen (owner ask 2026-12-17). The browser's net:
 * `mutate` refuses a change to a frozen day's money (`lib/reconFreeze.ts`),
 * and the Daily log shows the lock and keeps Reopen / Delete for an owner.
 */
import { App as AntdApp } from "antd";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FrozenDayError, getDb, mutate } from "../src/mock/store.js";
import type { Expense, Reconciliation } from "../src/mock/seed.js";

vi.setConfig({ testTimeout: 90_000 });

let role: "SUPERADMIN" | "ADMIN" = "ADMIN";
vi.mock("../src/lib/session.js", async (original) => ({
  ...(await original<typeof import("../src/lib/session.js")>()),
  useSession: () => ({ data: { role } }),
}));

const { ReconciliationPage } =
  await import("../src/routes/finance/ReconciliationPage.js");

const DAY = "2026-12-10";
const LATER = "2026-12-11";

const pots = (status: Reconciliation["status"] = "MATCHED"): Reconciliation[] =>
  (["BANK", "CASH"] as const).map((pot) => ({
    id: `rc-fz-${pot}`,
    kind: "DAILY",
    pot,
    periodStart: DAY,
    periodEnd: DAY,
    posBalance: 0,
    actualBalance: 0,
    status,
    staff: "Dina",
    createdAt: `${DAY}T10:00:00.000Z`,
    updatedAt: `${DAY}T10:00:00.000Z`,
    edits: [],
    asides: [],
  }));

const expense = (id: string, date: string): Expense => ({
  id,
  kind: "OPERATIONAL",
  amount: 75_000,
  date,
  method: "TUNAI",
  note: "ZZ freeze",
});

beforeEach(() => {
  role = "ADMIN";
  mutate((d) => {
    d.reconciliations = d.reconciliations.filter(
      (r) => !r.id.startsWith("rc-fz-"),
    );
    d.expenses = d.expenses.filter((e) => !e.id.startsWith("exp-fz-"));
    d.expenses.push(expense("exp-fz-0", DAY));
  });
  mutate((d) => {
    d.reconciliations.push(...pots());
  });
});

describe("the store refuses a frozen day's money", () => {
  it("refuses a new, changed or re-dated movement on the day, and says so", () => {
    expect(() =>
      mutate((d) => {
        d.expenses.push(expense("exp-fz-1", DAY));
      }),
    ).toThrow(FrozenDayError);
    expect(() =>
      mutate((d) => {
        d.expenses.find((e) => e.id === "exp-fz-0")!.amount = 1;
      }),
    ).toThrow(FrozenDayError);
    expect(() =>
      mutate((d) => {
        d.expenses.find((e) => e.id === "exp-fz-0")!.date = LATER;
      }),
    ).toThrow(FrozenDayError);
    // Nothing of it reached the store.
    expect(getDb().expenses.find((e) => e.id === "exp-fz-0")).toMatchObject({
      amount: 75_000,
      date: DAY,
    });
    expect(getDb().expenses.some((e) => e.id === "exp-fz-1")).toBe(false);
  });

  it("takes money that is in neither the drawer nor the bank", () => {
    mutate((d) => {
      d.expenses.push({ ...expense("exp-fz-3", DAY), method: "TRANSFER_LUAR" });
    });
    expect(getDb().expenses.some((e) => e.id === "exp-fz-3")).toBe(true);
  });

  it("takes words, and the next day's money", () => {
    mutate((d) => {
      d.expenses.find((e) => e.id === "exp-fz-0")!.note = "ZZ freeze, typo";
      d.expenses.push(expense("exp-fz-2", LATER));
    });
    expect(getDb().expenses.some((e) => e.id === "exp-fz-2")).toBe(true);
  });

  it("thaws a day an owner reopened", () => {
    mutate((d) => {
      for (const r of d.reconciliations)
        if (r.id.startsWith("rc-fz-")) r.status = "OPEN";
    });
    mutate((d) => {
      d.expenses.find((e) => e.id === "exp-fz-0")!.amount = 80_000;
    });
    expect(getDb().expenses.find((e) => e.id === "exp-fz-0")!.amount).toBe(
      80_000,
    );
  });
});

/** `test/setup.ts` answers "no" to every media query: a phone. This is a desk. */
function useDesktopViewport() {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string): MediaQueryList => {
      const min = /min-width:\s*(\d+)px/.exec(query);
      return {
        matches: min !== null && Number(min[1]) <= 1200,
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      } as MediaQueryList;
    },
  });
}

describe("the Daily log", () => {
  beforeEach(() => useDesktopViewport());
  const renderPage = () =>
    render(
      <AntdApp>
        <MemoryRouter>
          <ReconciliationPage />
        </MemoryRouter>
      </AntdApp>,
    );
  const rowOf = () =>
    screen.getByTestId(`pot-BANK-${DAY}`).closest("tr") as HTMLElement;

  it("locks a frozen day for staff", () => {
    renderPage();
    const row = rowOf();
    expect(within(row).getAllByText("Frozen").length).toBeGreaterThan(0);
    expect(within(row).queryByText(/Reopen/)).not.toBeInTheDocument();
    expect(within(row).queryByText("Delete")).not.toBeInTheDocument();
  });

  it("lets an owner reopen it or delete it", () => {
    role = "SUPERADMIN";
    renderPage();
    const row = rowOf();
    // By text, not by role: a role query over this table takes seconds.
    expect(
      within(row).getByText("Reopen Bank").closest("button"),
    ).not.toBeNull();
    expect(
      within(row).getByText("Delete").closest("button"),
    ).not.toBeDisabled();
  });
});
