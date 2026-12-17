/**
 * Edit transaction is the one page for a sale's money (owner, 2026-10-22):
 * a marketplace payment's deductions and its "payout received" are entered
 * under it, and a sale that is no longer a marketplace sale carries no
 * reference ID. Plus the month close that locks only what is settled.
 */
import { App as AntdApp } from "antd";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { EditTransactionModal } from "../src/routes/finance/EditTransactionModal.js";
import { getDb, mutate } from "../src/mock/store.js";
import { isSaleLocked } from "../src/lib/bookClose.js";
import type { Order } from "../src/mock/seed.js";

vi.setConfig({ testTimeout: 90_000 });

function addSale(id: string, over: Partial<Order>): Order {
  const base = getDb().orders.find(
    (o) => o.serials.length > 0 && !o.adjustments && !o.tradeIns,
  )!;
  const total = base.total;
  mutate((d) => {
    d.orders.push({
      ...structuredClone(base),
      id,
      code: `SI-${id}`,
      total,
      ...over,
    } as Order);
  });
  return getDb().orders.find((o) => o.id === id)!;
}

const renderEdit = (order: Order) =>
  render(
    <AntdApp>
      <EditTransactionModal open order={order} onClose={() => {}} />
    </AntdApp>,
  );

describe("a Shopee payment's payout, in the Edit transaction dialog", () => {
  it("takes deductions, in one save, and asks for no Received", async () => {
    const draft = getDb().orders.find(
      (o) => o.serials.length > 0 && !o.adjustments && !o.tradeIns,
    )!;
    const sale = addSale("o-payout", {
      source: "SHOPEE",
      payMethod: "MARKETPLACE",
      settled: false,
      payments: [
        {
          id: "pay-o-payout",
          method: "MARKETPLACE",
          amount: draft.total,
          state: "PENDING",
          channel: "SHOPEE",
          at: "2026-10-20T03:00:00.000Z",
          ref: "2610SHP001",
        },
      ],
    });
    // The Shopee upload recorded its payout (2026-11-15: the only way one
    // starts); Edit transaction corrects it.
    mutate((d) => {
      d.settlements.push({
        id: "stl-payout",
        paymentId: "pay-o-payout",
        orderId: "o-payout",
        channel: "SHOPEE",
        gross: draft.total,
        fees: [
          {
            id: "f-adm",
            kind: "COMMISSION",
            label: "Biaya Administrasi",
            amount: 100_000,
          },
        ],
        received: draft.total - 100_000,
        at: "2026-10-21T03:00:00.000Z",
        staff: "test",
      });
    });
    renderEdit(sale);

    // The "−" at the end of the Shopee row opens a deduction nested under it.
    await userEvent.click(
      screen.getByRole("button", { name: "Add a deduction" }),
    );
    const names = screen.getAllByRole("textbox", { name: "Deduction name" });
    await userEvent.type(names.at(-1)!, "Komisi");
    const amount = screen
      .getAllByRole("spinbutton", { name: "Deduction amount" })
      .at(-1)!;
    await userEvent.type(amount, "250000");
    fireEvent.blur(amount);
    // No Pending / Settled to pick for a Shopee payment (2026-11-13): it is
    // in the Shopee balance from the sale.
    expect(
      screen.queryAllByRole("combobox", { name: "State of this payment" }),
    ).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    const after = getDb().orders.find((o) => o.id === "o-payout")!;
    const pay = after.payments!.find((p) => p.id === "pay-o-payout")!;
    // Left as the sale stored it — nothing reads it any more.
    expect(pay.state).toBe("PENDING");
    expect(pay.ref).toBe("2610SHP001");
    const s = getDb().settlements.find((x) => x.paymentId === "pay-o-payout")!;
    expect(s).toBeDefined();
    expect(s.fees.map((f) => [f.label, f.amount])).toEqual([
      ["Biaya Administrasi", 100_000],
      ["Komisi", 250_000],
    ]);
    expect(s.received).toBe(draft.total - 350_000);
    expect(after.netReceived).toBe(after.total - 350_000);
    // A correction keeps the day the payout was recorded.
    expect(s.at).toBe("2026-10-21T03:00:00.000Z");
  });

  it("offers no deduction on a payment the upload has not recorded", () => {
    // Owner, 2026-11-15: deductions come from the Shopee upload; nobody
    // starts one by hand.
    const draft = getDb().orders.find(
      (o) => o.serials.length > 0 && !o.adjustments && !o.tradeIns,
    )!;
    const sale = addSale("o-nopayout", {
      source: "SHOPEE",
      payMethod: "MARKETPLACE",
      settled: false,
      payments: [
        {
          id: "pay-o-nopayout",
          method: "MARKETPLACE",
          amount: draft.total,
          state: "PENDING",
          channel: "SHOPEE",
          at: "2026-10-20T03:00:00.000Z",
        },
      ],
    });
    renderEdit(sale);
    expect(
      screen.queryByRole("button", { name: "Add a deduction" }),
    ).toBeNull();
  });
});

describe("the reference ID follows the channel", () => {
  it("is not asked for, and not kept, on a sale that is no longer a marketplace's", async () => {
    const draft = getDb().orders.find(
      (o) => o.serials.length > 0 && !o.adjustments && !o.tradeIns,
    )!;
    const sale = addSale("o-noref", {
      source: "INSTAGRAM",
      payMethod: "TRANSFER",
      settled: true,
      payments: [
        {
          id: "pay-o-noref",
          method: "TRANSFER",
          amount: draft.total,
          state: "SETTLED",
          at: "2026-10-20T03:00:00.000Z",
          ref: "2610SHP999",
        },
      ],
    });
    renderEdit(sale);
    expect(screen.queryByText("Reference ID")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    const after = getDb().orders.find((o) => o.id === "o-noref")!;
    expect(after.payments!.every((p) => p.ref === undefined)).toBe(true);
  });

  it("is asked for on TikTok taken in cash", () => {
    const draft = getDb().orders.find(
      (o) => o.serials.length > 0 && !o.adjustments && !o.tradeIns,
    )!;
    const sale = addSale("o-tiktok", {
      source: "TIKTOK",
      payMethod: "TUNAI",
      settled: true,
      payments: [
        {
          id: "pay-o-tiktok",
          method: "TUNAI",
          amount: draft.total,
          state: "SETTLED",
          at: "2026-10-20T03:00:00.000Z",
        },
      ],
    });
    renderEdit(sale);
    expect(screen.getByText("Reference ID")).toBeTruthy();
  });
});

describe("the retired book close (2026-10-27)", () => {
  // A month a shop closed before the retirement stays stored, and is ignored:
  // since 2026-12-17 only a reconciled day freezes (`lib/bookClose.ts`).
  const closed = {
    booksClosedAt: "2026-10-31T16:59:59.999Z",
    reconciliations: [],
  };

  it("locks no sale, even a settled one inside the old closed month", () => {
    const sale = {
      id: "x",
      code: "SI-X",
      ts: "2026-10-10T03:00:00.000Z",
      customerId: null,
      serials: [],
      prices: {},
      discount: 0,
      source: "SHOPEE",
      payMethod: "TRANSFER",
      settled: true,
      total: 1_000_000,
      payments: [
        {
          id: "p",
          method: "TRANSFER",
          amount: 1_000_000,
          state: "SETTLED",
          at: "2026-10-10T03:00:00.000Z",
        },
      ],
    } as Order;
    expect(isSaleLocked(sale, closed)).toBe(false);
  });
});
