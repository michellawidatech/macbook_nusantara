/**
 * Settings pared back (owner ask 2026-10-22: *"remove settings that are not
 * important. Like … supplier code"*). A supplier has no origin code any more:
 * the serial stopped carrying one on 2026-09-21 and nothing has read it
 * since, so the Suppliers page — the one place a supplier is added since
 * Settings lost its Suppliers item (2026-12-04) — does not ask for it.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntdApp } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { SettingsPage } from "../src/routes/settings/SettingsPage.js";
import { SuppliersPage } from "../src/routes/suppliers/SuppliersPage.js";
import { getDb } from "../src/mock/store.js";
import { pressPageAction } from "./pageActions.js";
import { sessionKey, type Staff } from "../src/lib/session.js";

vi.setConfig({ testTimeout: 60_000 });

/** Master items are a superadmin's (2026-12-04). */
const SUPERADMIN: Staff = {
  id: "s_ersen",
  username: "ersen",
  name: "Ersen",
  role: "SUPERADMIN",
  canApprove: true,
  canViewFinance: true,
  mustChangePassword: false,
  store: { key: "main", name: "Gading Serpong" },
};

function wrap(node: React.ReactNode) {
  const client = new QueryClient();
  client.setQueryData(sessionKey, SUPERADMIN);
  return render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <MemoryRouter>{node}</MemoryRouter>
      </AntdApp>
    </QueryClientProvider>,
  );
}

describe("a supplier without an origin code", () => {
  it("is added on Suppliers without being asked for one", async () => {
    wrap(<SuppliersPage />);
    pressPageAction("Add supplier");
    // The page action is named "Add supplier" too; the dialog's is in a modal.
    const dialog = await vi.waitFor(() => {
      const found = screen
        .getAllByRole("button", { name: "Add supplier" })
        .map((b) => b.closest<HTMLElement>(".ant-modal"))
        .find((m) => m !== null);
      if (!found) throw new Error("the add dialog is not open");
      return found;
    });
    expect(within(dialog).queryByText("Origin code")).toBeNull();
    await userEvent.type(
      within(dialog).getByLabelText("Name"),
      "Gudang Apel Baru",
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Add supplier" }),
    );
    await vi.waitFor(() =>
      expect(
        getDb().suppliers.find((s) => s.name === "Gudang Apel Baru"),
      ).toBeDefined(),
    );
  });
});

/*
 * Two more that reached nothing (owner ask 2026-10-22): the per-marketplace
 * fee table, unread since deductions became typed per payout (2026-09-20),
 * and the shop address, which the faktur no longer prints. The listing
 * markup stays — it IS the marketplace price — and so does the contact,
 * which the chatbot gives out.
 */
describe("Settings without the settings that reach nothing", () => {
  it("keeps the listing markup and drops the marketplace fee boxes", async () => {
    wrap(<SettingsPage />);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Marketplace" }),
    );
    expect(await screen.findByLabelText("Listing markup")).toBeInTheDocument();
    expect(screen.queryByLabelText(/ fee$/)).toBeNull();
  });

  it("keeps the shop's contact and drops its address", async () => {
    wrap(<SettingsPage />);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Shop identity" }),
    );
    expect(await screen.findByLabelText("Contact")).toBeInTheDocument();
    expect(screen.queryByLabelText("Address")).toBeNull();
  });
});
