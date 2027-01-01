/**
 * Monthly reconciliation: statement lines that cancel each other out are
 * offered together and set aside with one note, and come back together on
 * Undo (owner, 2026-12-03).
 */
import { App as AntdApp } from "antd";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MonthlyReconciliation } from "../src/routes/finance/MonthlyReconciliation.js";
import { getDb, mutate } from "../src/mock/store.js";

vi.setConfig({ testTimeout: 90_000 });

const AT = "2026-11-30T10:00:00.000Z";
const line = (
  lineNo: number,
  date: string,
  description: string,
  amount: number,
) => ({
  id: `sl-${lineNo}`,
  reconciliationId: "rc-nov",
  lineNo,
  date,
  description,
  amount,
  status: "UNMATCHED" as const,
  matches: [],
});

beforeEach(() => {
  mutate((d) => {
    d.reconciliations = [
      {
        id: "rc-nov",
        kind: "MONTHLY",
        pot: "BANK",
        periodStart: "2026-11-01",
        periodEnd: "2026-11-30",
        posBalance: 0,
        actualBalance: 0,
        status: "OPEN",
        staff: "Dina",
        createdAt: AT,
        updatedAt: AT,
        edits: [],
        asides: [],
      },
    ];
    d.statementLines = [
      line(111, "2026-11-21", "BI-FAST CR DINA JULIANA", 10_000),
      line(112, "2026-11-21", "BI-FAST CR DINA JULIANA", 10_000),
      line(113, "2026-11-21", "TRSF E-BANKING DB Salah tf dina", -20_000),
      line(135, "2026-11-24", "BI-FAST CR EDWINADITYA SEKAR", 111_500),
      line(136, "2026-11-24", "TRSF E-BANKING DB Ongkir user RIRIN", -111_500),
    ];
  });
});

const status = (no: number) =>
  getDb().statementLines.find((l) => l.lineNo === no)!.status;

describe("lines that cancel each other out", () => {
  it("offers both groups, sets one aside with one note, and Undo brings the group back", async () => {
    render(
      <AntdApp>
        <MemoryRouter>
          <MonthlyReconciliation recId="rc-nov" onBack={() => {}} />
        </MemoryRouter>
      </AntdApp>,
    );
    expect(screen.getByText("These cancel out (2)")).toBeTruthy();
    const group = document.querySelector(
      '[data-offset="sl-113+sl-111+sl-112"]',
    ) as HTMLElement;
    fireEvent.click(
      within(group).getByText("Set aside together").closest("button")!,
    );
    const dialog = (
      await screen.findByText("Set 3 lines aside together")
    ).closest(".ant-modal") as HTMLElement;
    const note = within(dialog).getByRole("textbox") as HTMLTextAreaElement;
    expect(note.value).toBe("Cancels out (#111, #112, #113): ");
    await userEvent.type(note, "salah transfer");
    fireEvent.click(within(dialog).getByText("Set aside").closest("button")!);

    await vi.waitFor(() => expect(status(111)).toBe("IGNORED"));
    expect([status(112), status(113), status(135)]).toEqual([
      "IGNORED",
      "IGNORED",
      "UNMATCHED",
    ]);
    expect(getDb().statementLines.find((l) => l.lineNo === 113)!.note).toBe(
      "Cancels out (#111, #112, #113): salah transfer",
    );
    expect(screen.getByText("These cancel out (1)")).toBeTruthy();

    // Any line of the group brings the whole group back.
    const undos = screen.getAllByText("Undo");
    expect(undos).toHaveLength(3);
    fireEvent.click(undos[0]!.closest("button")!);
    await vi.waitFor(() => expect(status(111)).toBe("UNMATCHED"));
    expect([status(112), status(113)]).toEqual(["UNMATCHED", "UNMATCHED"]);
  });
});
