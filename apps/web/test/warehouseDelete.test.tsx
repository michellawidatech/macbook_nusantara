/**
 * Deleting a warehouse (owner ask 2026-12-05 on Settings → Warehouses &
 * locations: "should be able to remove it, like CRUD"). One nothing has ever
 * used goes, behind a confirm; one a unit, rack or document has named keeps
 * only its On switch, and the Delete button says why it is not offered.
 */
import { App as AntdApp } from "antd";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsPage } from "../src/routes/settings/SettingsPage.js";
import { getDb, mutate } from "../src/mock/store.js";
import { warehouseInUse } from "../src/lib/warehouses.js";

vi.setConfig({ testTimeout: 90_000 });

function renderSettings() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AntdApp>
        <MemoryRouter>
          <SettingsPage />
        </MemoryRouter>
      </AntdApp>
    </QueryClientProvider>,
  );
}

const has = (id: string) => getDb().warehouses.some((w) => w.id === id);

beforeEach(() => {
  localStorage.clear();
  mutate((d) => {
    d.warehouses = d.warehouses.filter((w) => !w.id.startsWith("wh-zz-del"));
    d.racks = d.racks.filter((r) => !r.warehouseId.startsWith("wh-zz-del"));
    d.warehouses.push({
      id: "wh-zz-del-unused",
      code: "05",
      name: "SERVICE IBENK",
      active: true,
    });
  });
});

describe("deleting a warehouse", () => {
  it("removes one nothing has used, after the confirm", async () => {
    renderSettings();
    await userEvent.click(
      screen.getByRole("button", {
        name: "Delete warehouse 05 · SERVICE IBENK",
      }),
    );
    const confirm = await screen.findByRole("tooltip", {
      name: /Delete warehouse 05 · SERVICE IBENK\?/,
    });
    expect(has("wh-zz-del-unused")).toBe(true);
    await userEvent.click(
      within(confirm).getByRole("button", { name: "Delete" }),
    );
    expect(has("wh-zz-del-unused")).toBe(false);
  });

  it("does not offer it for a warehouse that has been used, and says why", async () => {
    const used = getDb().warehouses.find((w) => w.id === "wh-1")!;
    expect(warehouseInUse(getDb(), used.id)).toBe(true);
    renderSettings();
    const button = screen.getByRole("button", {
      name: `Delete warehouse ${used.code} · ${used.name}`,
    });
    expect(button).toBeDisabled();
    await userEvent.hover(button.parentElement!);
    expect(
      await screen.findByText(/has been used.*switch it off instead/i),
    ).toBeInTheDocument();
  });

  it("counts a rack alone as use", () => {
    mutate((d) => {
      d.racks.push({
        id: "rack-zz-del",
        warehouseId: "wh-zz-del-unused",
        name: "Rack 1",
        active: false,
      });
    });
    expect(warehouseInUse(getDb(), "wh-zz-del-unused")).toBe(true);
    renderSettings();
    expect(
      screen.getByRole("button", {
        name: "Delete warehouse 05 · SERVICE IBENK",
      }),
    ).toBeDisabled();
  });
});
