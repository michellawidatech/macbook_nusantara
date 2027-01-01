/**
 * A price corrected on a paid sale corrects the money too (owner report
 * 2026-12-07, SI-2026/12-000020): two MacBooks typed at Rp 8,9 jt + 8 jt and
 * a charger — Rp 17,5 jt, paid by one transfer of Rp 17,5 jt — when the real
 * price was Rp 16,5 jt. The prices were edited and the payment stayed, so
 * the Sales list read "Rp 17.500.000 dari Rp 16.500.000" and Cash Flow kept
 * +17,5 jt. Edit transaction now says the payments are above the bill,
 * offers to set the one payment to the bill, and will not save until the
 * money adds up.
 */
import { App as AntdApp } from "antd";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { EditTransactionModal } from "../src/routes/finance/EditTransactionModal.js";
import { getDb, mutate } from "../src/mock/store.js";
import { skuTracksSerial } from "../src/lib/serialTracking.js";
import type { Order } from "../src/mock/seed.js";

vi.setConfig({ testTimeout: 90_000 });

const WARNING =
  /Payments \(Rp\s?17\.500\.000\) are more than the bill \(Rp\s?16\.500\.000\)\. Correct the payment amount — or, if the customer got money back, record it as a refund\./;

/** The owner's sale: 8,9 jt + 8 jt + a 600 rb charger, one transfer of 17,5 jt. */
function ownersSale(id: string): Order {
  const db = getDb();
  const [a, b] = db.units.filter((u) => u.status === "TERSEDIA");
  const charger = db.skus.find((k) => !skuTracksSerial(db, k.id))!;
  const at = new Date().toISOString();
  const sale: Order = {
    id,
    code: `SI-${id}`,
    ts: at,
    customerId: "c-1",
    serials: [a!.serial, b!.serial],
    prices: { [a!.serial]: 8_900_000, [b!.serial]: 8_000_000 },
    lines: [{ id: `${id}-l`, skuId: charger.id, qty: 1, price: 600_000 }],
    discount: 0,
    source: "OFFLINE",
    payMethod: "TRANSFER",
    settled: true,
    payments: [
      {
        id: `${id}-tf`,
        method: "TRANSFER",
        amount: 17_500_000,
        state: "SETTLED",
        at,
      },
    ],
    total: 17_500_000,
  };
  mutate((d) => {
    d.orders.unshift(structuredClone(sale));
  });
  return getDb().orders.find((o) => o.id === id)!;
}

const renderEdit = (order: Order) =>
  render(
    <AntdApp>
      <EditTransactionModal open order={order} onClose={() => {}} />
    </AntdApp>,
  );

async function typePrice(index: number, amount: string) {
  const price = screen.getAllByLabelText("Price")[index]!;
  await userEvent.clear(price);
  await userEvent.type(price, amount);
  fireEvent.blur(price);
}

const save = () =>
  userEvent.click(screen.getByRole("button", { name: "Save" }));

describe("Edit transaction, a price lowered on a paid sale", () => {
  it("says the payment is above the bill and will not save", async () => {
    const sale = ownersSale("o-over-1");
    renderEdit(sale);
    await typePrice(0, "7900000");
    expect(screen.getByText(WARNING)).toBeInTheDocument();

    await save();
    // Refused, with the same words.
    expect((await screen.findAllByText(WARNING)).length).toBeGreaterThan(1);
    const o = getDb().orders.find((x) => x.id === sale.id)!;
    expect(o.prices).toEqual(sale.prices);
    expect(o.total).toBe(17_500_000);
    expect(o.payments![0]!.amount).toBe(17_500_000);
  });

  it("sets the one payment to the bill in a press, and saves settled", async () => {
    const sale = ownersSale("o-over-2");
    renderEdit(sale);
    await typePrice(0, "7900000");
    await userEvent.click(
      screen.getByRole("button", { name: /Set payment to Rp\s?16\.500\.000/ }),
    );
    expect(screen.queryByText(WARNING)).toBeNull();
    expect(
      screen.getByRole("spinbutton", { name: "Amount" }),
    ).toHaveDisplayValue(/16\.500\.000/);

    await save();
    const o = getDb().orders.find((x) => x.id === sale.id)!;
    expect(o.total).toBe(16_500_000);
    expect(o.payments).toHaveLength(1);
    expect(o.payments![0]).toMatchObject({
      id: `${sale.id}-tf`,
      method: "TRANSFER",
      amount: 16_500_000,
      state: "SETTLED",
    });
    expect(o.settled).toBe(true);
  });

  it("offers no one-press fix over two payments — the person splits it", async () => {
    const sale = ownersSale("o-over-3");
    mutate((d) => {
      const o = d.orders.find((x) => x.id === sale.id)!;
      o.payments = [
        { ...o.payments![0]!, amount: 10_000_000 },
        {
          id: `${sale.id}-cash`,
          method: "TUNAI",
          amount: 7_500_000,
          state: "SETTLED",
          at: o.ts,
        },
      ];
    });
    renderEdit(getDb().orders.find((x) => x.id === sale.id)!);
    await typePrice(0, "7900000");
    expect(screen.getByText(WARNING)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Set payment to/ })).toBeNull();
  });

  it("leaves a sale alone whose money was already above its bill (an exchange kept the difference)", async () => {
    const sale = ownersSale("o-over-4");
    mutate((d) => {
      const o = d.orders.find((x) => x.id === sale.id)!;
      o.payments = [{ ...o.payments![0]!, amount: 18_000_000 }];
    });
    renderEdit(getDb().orders.find((x) => x.id === sale.id)!);
    // An edit that does not make it worse is not the edit's problem.
    await typePrice(1, "8100000");
    expect(screen.queryByText(/are more than the bill/)).toBeNull();
    await save();
    const o = getDb().orders.find((x) => x.id === sale.id)!;
    expect(o.total).toBe(17_600_000);
    expect(o.payments![0]!.amount).toBe(18_000_000);
  });
});

describe("Edit transaction, a trade-in worth more than the bill", () => {
  it("is unaffected: no warning, and a lower price saves", async () => {
    const db = getDb();
    const unit = db.units.find((u) => u.status === "TERSEDIA")!;
    const id = "o-over-trade";
    const at = new Date().toISOString();
    mutate((d) => {
      d.orders.unshift({
        id,
        code: `SI-${id}`,
        ts: at,
        customerId: "c-1",
        serials: [unit.serial],
        prices: { [unit.serial]: 5_000_000 },
        discount: 0,
        source: "OFFLINE",
        payMethod: "TUKAR_TAMBAH",
        settled: true,
        total: 5_000_000,
        tradeInGross: true,
        tradeIns: [{ id: `${id}-t`, label: "Pro 14", value: 7_000_000 }],
        payments: [
          {
            id: `${id}-tt`,
            method: "TUKAR_TAMBAH",
            amount: 5_000_000,
            state: "SETTLED",
            at,
            inBalance: false,
          },
        ],
      } as Order);
      d.expenses.push({
        id: `${id}-payout`,
        kind: "TUKAR_TAMBAH",
        amount: 2_000_000,
        date: at.slice(0, 10),
        method: "TRANSFER",
        orderId: id,
        createdAt: at,
      });
    });
    renderEdit(getDb().orders.find((o) => o.id === id)!);
    await typePrice(0, "4500000");
    expect(screen.queryByText(/are more than the bill/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Set payment to/ })).toBeNull();
    await save();
    const o = getDb().orders.find((x) => x.id === id)!;
    expect(o.total).toBe(4_500_000);
    expect(o.prices[unit.serial]).toBe(4_500_000);
  });
});
