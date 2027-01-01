/**
 * Settings → Reasons: the "Counts as a loss in Profit & Loss" switch (owner
 * 2026-12-07). Two iPads adjusted out as "Internal Use" showed in Profit &
 * Loss as a Rp 19.6 jt stock adjustment; the shop keeps them, so it is not a
 * loss. The switch is per stock-adjustment reason, off unless somebody turns
 * it on, and `lib/profitLoss.ts` reads it (`test/profitLoss.test.ts`).
 *
 * Drawn as `test/settingsGroups.test.tsx` draws Settings: a superadmin, the
 * Master group's "Reasons" item.
 */
import { App as AntdApp } from "antd";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsPage } from "../src/routes/settings/SettingsPage.js";
import { getDb, mutate } from "../src/mock/store.js";
import { sessionKey, type Staff } from "../src/lib/session.js";

vi.setConfig({ testTimeout: 90_000 });

const GS = { key: "main", name: "Gading Serpong" } as const;

const SUPERADMIN: Staff = {
  id: "s_ersen",
  username: "ersen",
  name: "Ersen",
  role: "SUPERADMIN",
  canApprove: true,
  canViewFinance: true,
  mustChangePassword: false,
  store: GS,
  stores: [GS],
};

function renderReasons() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(sessionKey, SUPERADMIN);
  render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <MemoryRouter initialEntries={["/settings?item=rsn"]}>
          <SettingsPage />
        </MemoryRouter>
      </AntdApp>
    </QueryClientProvider>,
  );
}

const reason = (id: string) => getDb().reasons.find((r) => r.id === id)!;

beforeEach(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string): MediaQueryList =>
      ({
        matches: /min-width/.test(query),
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  });
  mutate((d) => {
    for (const r of d.reasons)
      if (r.id === "rsn-adj-internal") delete r.countsAsLoss;
  });
});

describe("Reasons: counts as a loss in Profit & Loss", () => {
  it("shows the switch on stock adjustment reasons, off by default, and saves it", async () => {
    renderReasons();
    expect(
      await screen.findByRole("columnheader", {
        name: /Counts as a loss in Profit & Loss/,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Off: the unit leaves stock at cost/),
    ).toBeInTheDocument();

    const row = screen.getByText("Internal Use").closest("tr")!;
    const sw = within(row).getByRole("switch", {
      name: "Internal Use counts as a loss",
    });
    expect(sw).not.toBeChecked();

    await userEvent.click(sw);
    expect(reason("rsn-adj-internal").countsAsLoss).toBe(true);
    expect(sw).toBeChecked();

    await userEvent.click(sw);
    expect(reason("rsn-adj-internal").countsAsLoss).toBe(false);
  });

  it("does not offer it on a return's reasons", async () => {
    renderReasons();
    await screen.findByText("Internal Use");
    await userEvent.click(screen.getByText("Return from customer"));
    expect(
      screen.queryByRole("columnheader", {
        name: /Counts as a loss in Profit & Loss/,
      }),
    ).toBeNull();
    expect(screen.queryByText(/Off: the unit leaves stock at cost/)).toBeNull();
  });
});
