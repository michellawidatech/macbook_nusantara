/**
 * Every sale outside the marketplaces names a customer with a phone — on a
 * correction too, because the chatbot's A/B report matches a purchase to a
 * chat by number.
 */
import { App as AntdApp } from "antd";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { EditTransactionModal } from "../src/routes/finance/EditTransactionModal.js";
import { getDb, mutate } from "../src/mock/store.js";
import type { Order } from "../src/mock/seed.js";

vi.setConfig({ testTimeout: 90_000 });

function walkInSale(id: string, source: Order["source"]): Order {
  const unit = getDb().units.find((u) => u.status === "TERSEDIA")!;
  const at = new Date().toISOString();
  mutate((d) => {
    d.orders.unshift({
      id,
      code: `SI-${id}`,
      ts: at,
      customerId: null,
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

/** Open the dialog and change the price, so Save is pressable. */
async function editAndSave(order: Order) {
  render(
    <AntdApp>
      <EditTransactionModal open order={order} onClose={() => {}} />
    </AntdApp>,
  );
  const price = screen.getByLabelText("Price");
  await userEvent.clear(price);
  await userEvent.type(price, "8100000");
  fireEvent.blur(price);
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
}

const saved = (id: string) => getDb().orders.find((o) => o.id === id)!;

describe("Edit transaction, the customer's phone", () => {
  it("will not save an ordinary sale that names nobody", async () => {
    const sale = walkInSale("o-phone-1", "OFFLINE");
    await editAndSave(sale);
    expect(
      await screen.findByText(/Add the customer's phone number/),
    ).toBeInTheDocument();
    expect(saved(sale.id).total).toBe(8_000_000);
  });

  it("saves a marketplace sale without one", async () => {
    const sale = walkInSale("o-phone-2", "TIKTOK");
    await editAndSave(sale);
    expect(screen.queryByText(/Add the customer's phone number/)).toBeNull();
    expect(saved(sale.id).total).toBe(8_100_000);
  });
});
