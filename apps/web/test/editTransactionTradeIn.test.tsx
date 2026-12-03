/**
 * Edit transaction on a sale whose trade-in is recorded gross (owner answers
 * 2026-10-31): the value can change, a trade-in can be added or removed, the
 * unit's cost follows, and what the shop paid the customer back is corrected
 * here too. The trade-in's payment always equals the trade-in less the money
 * handed back (`lib/tradeIn.ts`).
 */
import { App as AntdApp } from "antd";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { EditTransactionModal } from "../src/routes/finance/EditTransactionModal.js";
import { getDb, mutate } from "../src/mock/store.js";
import type { Order } from "../src/mock/seed.js";

vi.setConfig({ testTimeout: 90_000 });

const TRADED = "C6YMTRADE01";

/** A sold seed sale, re-dressed as a gross trade-in sale of the owner's case. */
function grossSale(id: string, tradeValue: number, payout: number): Order {
  const base = getDb().orders.find(
    (o) => o.serials.length === 1 && !o.adjustments && !o.tradeIns && !o.lines,
  )!;
  const bill = base.prices[base.serials[0]!]!;
  const paidByTrade = Math.min(tradeValue, bill);
  mutate((d) => {
    d.units.push({
      serial: TRADED,
      skuId: d.skus[0]!.id,
      status: "TERSEDIA",
      locationId: d.myWarehouseId,
      buy: tradeValue,
      description: "Fullset",
      grade: "A",
      poId: null,
    });
    d.orders.push({
      ...structuredClone(base),
      id,
      code: `SI-${id}`,
      total: bill,
      discount: 0,
      fees: undefined,
      extra: undefined,
      tradeInGross: true,
      tradeIns: [
        { id: `${id}-t`, label: "Pro 14", serial: TRADED, value: tradeValue },
      ],
      payments: [
        {
          id: `${id}-tt`,
          method: "TUKAR_TAMBAH",
          amount: paidByTrade,
          state: "SETTLED",
          at: base.ts,
          inBalance: false,
        },
        ...(bill > paidByTrade
          ? [
              {
                id: `${id}-cash`,
                method: "TUNAI",
                amount: bill - paidByTrade,
                state: "SETTLED" as const,
                at: base.ts,
              },
            ]
          : []),
      ],
      settled: true,
    } as Order);
    if (payout > 0)
      d.expenses.push({
        id: `${id}-payout`,
        kind: "TUKAR_TAMBAH",
        amount: payout,
        date: base.ts.slice(0, 10),
        method: "TRANSFER",
        orderId: id,
        createdAt: base.ts,
      });
  });
  return getDb().orders.find((o) => o.id === id)!;
}

const renderEdit = (order: Order) =>
  render(
    <AntdApp>
      <EditTransactionModal open order={order} onClose={() => {}} />
    </AntdApp>,
  );

const save = () =>
  userEvent.click(screen.getByRole("button", { name: /^(Save|OK)/ }));

describe("a gross trade-in in Edit transaction", () => {
  it("moves the trade-in's payment and the unit's cost with a new value", async () => {
    const sale = grossSale("o-ti-edit", 2_000_000, 0);
    renderEdit(sale);
    const value = screen.getByRole("spinbutton", { name: "Trade-in value" });
    await userEvent.clear(value);
    await userEvent.type(value, "3000000");
    fireEvent.blur(value);
    expect(
      screen.getByText(/The trade-in pays Rp 3\.000\.000 of the bill/),
    ).toBeInTheDocument();
    await save();

    const o = getDb().orders.find((x) => x.id === sale.id)!;
    expect(o.tradeIns![0]!.value).toBe(3_000_000);
    expect(o.payments!.find((p) => p.method === "TUKAR_TAMBAH")!.amount).toBe(
      3_000_000,
    );
    expect(o.total).toBe(sale.total);
    expect(getDb().units.find((u) => u.serial === TRADED)!.buy).toBe(3_000_000);
  });

  it("keeps the trade-in's own payment on save — same row, on the sale's date (2026-12-03)", async () => {
    // Owner report: every save wrote a new trade-in payment dated at the save,
    // so Income & Expense listed SI-…000007's trade-in on 3 Dec, not 1 Dec.
    const sale = grossSale("o-ti-keep", 2_000_000, 0);
    renderEdit(sale);
    const value = screen.getByRole("spinbutton", { name: "Trade-in value" });
    await userEvent.clear(value);
    await userEvent.type(value, "2500000");
    fireEvent.blur(value);
    await save();
    const o = getDb().orders.find((x) => x.id === sale.id)!;
    const trade = o.payments!.filter((p) => p.method === "TUKAR_TAMBAH");
    expect(trade).toHaveLength(1);
    expect(trade[0]!.id).toBe("o-ti-keep-tt");
    expect(trade[0]!.at).toBe(o.ts);
    expect(trade[0]!.amount).toBe(2_500_000);
  });

  it("corrects what the shop paid the customer, and keeps the invariant", async () => {
    // Trade-in worth 2jt more than the bill; the shop paid 2jt back.
    const base = getDb().orders.find(
      (o) =>
        o.serials.length === 1 && !o.adjustments && !o.tradeIns && !o.lines,
    )!;
    const bill = base.prices[base.serials[0]!]!;
    const sale = grossSale("o-ti-payout", bill + 2_000_000, 2_000_000);
    renderEdit(sale);
    const amount = screen.getByRole("spinbutton", { name: "Amount paid" });
    await userEvent.clear(amount);
    await userEvent.type(amount, "1500000");
    fireEvent.blur(amount);
    // 500rb less handed back is 500rb more of the bill paid by the trade-in.
    await save();

    const db = getDb();
    const o = db.orders.find((x) => x.id === sale.id)!;
    expect(db.expenses.find((e) => e.id === "o-ti-payout-payout")!.amount).toBe(
      1_500_000,
    );
    expect(o.payments!.find((p) => p.method === "TUKAR_TAMBAH")!.amount).toBe(
      bill + 500_000,
    );
  });

  it("will not remove a trade-in that bought back a unit the shop sold (2026-11-17)", async () => {
    const sale = grossSale("o-ti-back", 2_000_000, 0);
    mutate((d) => {
      d.events.push({
        id: "ev-ti-back",
        serial: TRADED,
        seq: 99,
        type: "DITERIMA",
        at: sale.ts,
        fromStatus: "TERJUAL",
        toStatus: "QC",
        locationId: d.myWarehouseId,
        refCode: sale.code,
        staff: "Test",
      });
    });
    const before = getDb().events.filter((e) => e.serial === TRADED).length;
    renderEdit(sale);
    await userEvent.click(
      screen.getByRole("button", { name: "Remove trade-in Pro 14" }),
    );
    await save();
    expect(
      await screen.findByText(
        `${TRADED} was sold by the shop before, so removing this trade-in would erase its earlier history. Correct its value instead.`,
      ),
    ).toBeInTheDocument();
    const db = getDb();
    expect(db.units.some((u) => u.serial === TRADED)).toBe(true);
    expect(db.events.filter((e) => e.serial === TRADED)).toHaveLength(before);
    expect(db.orders.find((o) => o.id === sale.id)!.tradeIns).toHaveLength(1);
  });

  it("will not remove a trade-in whose unit has been sold on", async () => {
    const sale = grossSale("o-ti-moved", 2_000_000, 0);
    mutate((d) => {
      d.units.find((u) => u.serial === TRADED)!.status = "TERJUAL";
    });
    renderEdit(sale);
    expect(
      screen.getByRole("button", { name: "Remove trade-in Pro 14" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("spinbutton", { name: "Trade-in value" }),
    ).toBeDisabled();
  });
});
