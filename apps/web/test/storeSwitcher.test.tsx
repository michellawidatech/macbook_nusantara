/**
 * Two stores in one POS (2026-12-04): the brand says "Macbook Nusantara" and,
 * under it, the store's location; an account allowed into both opens a
 * dropdown of the stores from it. Every request says which store the tab was
 * loaded for, and drafts are kept per store.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppLayout } from "../src/layouts/AppLayout.js";
import { LocaleProvider } from "../src/i18n/LocaleProvider.js";
import { ThemeProvider } from "../src/theme/ThemeProvider.js";
import type { Staff } from "../src/lib/session.js";
import { api, setActiveStore } from "../src/lib/api.js";
import { draftKey } from "../src/hooks/usePersistentState.js";
import { App as AntdApp } from "antd";
import { StaffAccountsSettings } from "../src/routes/settings/StaffAccountsSettings.js";

const GS = { key: "main", name: "Gading Serpong" } as const;
const PG = { key: "store2", name: "Pagedangan" } as const;

const base: Staff = {
  id: "s1",
  username: "ersen",
  name: "Ersen Tan",
  role: "OWNER",
  canApprove: false,
  canViewFinance: true,
  mustChangePassword: false,
};

function renderShell(staff: Staff) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <LocaleProvider>
        <ThemeProvider>
          <MemoryRouter initialEntries={["/stock/inventory"]}>
            <Routes>
              <Route element={<AppLayout staff={staff} />}>
                <Route path="/stock/inventory" element={<div>Inventory</div>} />
              </Route>
            </Routes>
          </MemoryRouter>
        </ThemeProvider>
      </LocaleProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  setActiveStore(undefined);
});
afterEach(() => vi.restoreAllMocks());

/** A desktop-wide window: the sider, with the brand in it. */
function desktop() {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string): MediaQueryList =>
      ({
        matches: /min-width/.test(query),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList,
  });
}

describe("the brand", () => {
  beforeEach(desktop);

  it("says Macbook Nusantara and the store's location under it", () => {
    renderShell({ ...base, store: GS, stores: [GS] });
    expect(screen.getAllByText("Macbook Nusantara").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Gading Serpong").length).toBeGreaterThan(0);
  });

  it("is not a dropdown for an account with one store", () => {
    renderShell({ ...base, store: GS, stores: [GS] });
    expect(
      screen.queryByRole("button", { name: /Switch store|Ganti toko/ }),
    ).toBeNull();
  });

  it("opens both stores for an account allowed into both", async () => {
    renderShell({ ...base, store: GS, stores: [GS, PG] });
    const triggers = screen.getAllByRole("button", {
      name: /Switch store|Ganti toko/,
    });
    await userEvent.click(triggers[0]!);
    // The sider's own nav is a menu too; the store list is the one with Pagedangan.
    const item = await screen.findByRole("menuitem", { name: /Pagedangan/ });
    const menu = item.closest('[role="menu"]') as HTMLElement;
    expect(within(menu).getByText("Gading Serpong")).toBeTruthy();
    expect(within(menu).getByText("Pagedangan")).toBeTruthy();
  });
});

describe("the store a tab belongs to", () => {
  it("rides on every request", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("{}", {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    setActiveStore("store2");
    await api("/api/katalog/supplier");
    const headers = (fetch.mock.calls[0]?.[1]?.headers ?? {}) as Record<
      string,
      string
    >;
    expect(headers["x-store"]).toBe("store2");
  });

  it("keeps drafts apart: Gading Serpong's keys unchanged, Pagedangan's prefixed", () => {
    setActiveStore("main");
    expect(draftKey("till")).toBe("nusantara.draft.till");
    setActiveStore("store2");
    expect(draftKey("till")).toBe("nusantara.draft.store2:till");
  });
});

describe("Settings → Staff accounts, per store", () => {
  const kasir = {
    id: "s_kasir",
    username: "kasir",
    name: "Kasir",
    role: "STAFF",
    canApprove: false,
    canViewFinance: false,
    active: true,
    mustChangePassword: false,
    lastLoginAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    hasPassword: true,
    homeStore: "main",
    stores: ["main"],
  };

  function renderStaff(me: Staff, calls: { method: string; body: unknown }[]) {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const method = init?.method ?? "GET";
      calls.push({
        method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      const payload =
        method === "GET"
          ? { accounts: [kasir] }
          : { account: { ...kasir, homeStore: "store2", stores: ["store2"] } };
      void input;
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    return render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <LocaleProvider>
          <ThemeProvider>
            <AntdApp>
              <StaffAccountsSettings me={me} />
            </AntdApp>
          </ThemeProvider>
        </LocaleProvider>
      </QueryClientProvider>,
    );
  }

  it("lets Ersen move an account to Pagedangan", async () => {
    const calls: { method: string; body: unknown }[] = [];
    renderStaff(
      { ...base, canManageStores: true, store: GS, stores: [GS, PG] },
      calls,
    );
    const picker = await screen.findByRole("combobox", {
      name: /Store of Kasir|Toko Kasir/,
    });
    await userEvent.click(picker);
    await userEvent.click(await screen.findByTitle("Pagedangan"));
    await vi.waitFor(() =>
      expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({
        homeStore: "store2",
        stores: ["store2"],
      }),
    );
  });

  it("shows no store control to an owner who may not grant stores", async () => {
    renderStaff(
      { ...base, canManageStores: false, store: GS, stores: [GS] },
      [],
    );
    await screen.findByText("Kasir");
    expect(
      screen.queryByRole("combobox", { name: /Store of Kasir|Toko Kasir/ }),
    ).toBeNull();
  });
});

describe("drafts that never cross a switch", () => {
  it("keeps the new purchase order's draft per store", async () => {
    const { inboundDraftKey } = await import("../src/lib/inboundDraft.js");
    setActiveStore("main");
    expect(inboundDraftKey()).toBe("nusantara.inbound.draft.v2");
    setActiveStore("store2");
    expect(inboundDraftKey()).toBe("nusantara.inbound.draft.v2.store2");
  });
});
