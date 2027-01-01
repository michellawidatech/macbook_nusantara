/**
 * Every sale outside the marketplaces names a customer with a phone, so Edit
 * transaction must not be the second door: changing the channel or the
 * customer into a sale without one is refused. Correcting an old walk-in
 * sale's other facts is not that door, and saves as before.
 */
import { App as AntdApp } from "antd";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { EditTransactionModal } from "../src/routes/finance/EditTransactionModal.js";
import { getDb, mutate } from "../src/mock/store.js";
import type { Order } from "../src/mock/seed.js";

vi.setConfig({ testTimeout: 90_000 });

function sale(
  id: string,
  source: Order["source"],
  customerId: string | null,
): Order {
  const unit = getDb().units.find((u) => u.status === "TERSEDIA")!;
  const at = new Date().toISOString();
  mutate((d) => {
    d.orders.unshift({
      id,
      code: `SI-${id}`,
      ts: at,
      customerId,
      serials: [unit.serial],
      prices: { [unit.serial]: 8_000_000 },
      discount: 0,
      source,
      payMethod: "TRANSFER",
      settled: true,
      payments: [
        {
          id: `${id}-tf`,
          method: "TRANSFER",
          amount: 8_000_000,
          state: "SETTLED",
          at,
        },
      ],
      total: 8_000_000,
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
  userEvent.click(screen.getByRole("button", { name: "Save" }));

const saved = (id: string) => getDb().orders.find((o) => o.id === id)!;

describe("Edit transaction, the customer's phone", () => {
  it("saves a price correction on an old walk-in sale with no phone", async () => {
    const order = sale("o-phone-1", "OFFLINE", null);
    renderEdit(order);
    const price = screen.getByLabelText("Price");
    await userEvent.clear(price);
    await userEvent.type(price, "8100000");
    fireEvent.blur(price);
    await save();
    expect(screen.queryByText(/Add the customer's phone number/)).toBeNull();
    expect(saved(order.id).total).toBe(8_100_000);
  });

  it("will not save when the customer is cleared", async () => {
    const order = sale("o-phone-2", "OFFLINE", "c-1");
    renderEdit(order);
    const clear = document.querySelector<HTMLElement>(
      ".ant-modal .ant-select-clear",
    )!;
    await userEvent.click(clear);
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    await save();
    expect(
      await screen.findByText(/Add the customer's phone number/),
    ).toBeInTheDocument();
    expect(saved(order.id).customerId).toBe("c-1");
  });
});
