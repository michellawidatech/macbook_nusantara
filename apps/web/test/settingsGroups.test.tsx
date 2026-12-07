/**
 * Settings in two groups (2026-12-04, one database, two stores; owner:
 * *"separate first with a 2 layer vertical list"*): a vertical list of group
 * headings with their items under them — **Master — both stores** for a
 * superadmin only, **Store — {{store}}** for everybody — and the chosen item
 * beside it. On a phone the list comes first and the item opens on its own
 * screen with a back arrow.
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntdApp } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsPage } from "../src/routes/settings/SettingsPage.js";
import { sessionKey, type Staff } from "../src/lib/session.js";

vi.setConfig({ testTimeout: 60_000 });

const GS = { key: "main", name: "Gading Serpong" } as const;
const PGD = { key: "store2", name: "Pagedangan" } as const;

const ADMIN: Staff = {
  id: "s_hardi",
  username: "hardi",
  name: "Hardi",
  role: "ADMIN",
  canApprove: false,
  canViewFinance: false,
  mustChangePassword: false,
  store: GS,
  stores: [GS],
};
const SUPERADMIN: Staff = {
  ...ADMIN,
  id: "s_ersen",
  username: "ersen",
  name: "Ersen",
  role: "SUPERADMIN",
  canApprove: true,
  canViewFinance: true,
  stores: [GS, PGD],
};

const STORE_ITEMS = [
  "Warehouses & locations",
  "Shop identity",
  "Account",
  "Activity",
  "Scanner",
];
const MASTER_ITEMS = [
  "Battery bands",
  "Marketplace",
  "DP",
  "Product categories",
  "Reasons",
  "Channels",
];

/** Where the page is, so a test can read `?item=`. */
let search = "";
function Where() {
  search = useLocation().search;
  return null;
}

function draw(me: Staff, at = "/settings") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(sessionKey, me);
  return render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <MemoryRouter initialEntries={[at]}>
          <Routes>
            <Route
              path="/settings"
              element={
                <>
                  <SettingsPage />
                  <Where />
                </>
              }
            />
          </Routes>
        </MemoryRouter>
      </AntdApp>
    </QueryClientProvider>,
  );
}

/** A desktop-wide window, or a phone (every min-width query answers no). */
function viewport(kind: "desktop" | "phone") {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string): MediaQueryList =>
      ({
        matches: kind === "desktop" && /min-width/.test(query),
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  });
}

const items = () =>
  screen.getAllByRole("menuitem").map((i) => i.textContent?.trim());

/** The items listed under a group heading, in order. */
function under(heading: string): (string | undefined)[] {
  const group = screen.getByText(heading).closest("li");
  if (group === null) throw new Error(`no group under "${heading}"`);
  return within(group)
    .getAllByRole("menuitem")
    .map((i) => i.textContent?.trim());
}

describe("Settings in two groups", () => {
  beforeEach(() => viewport("desktop"));

  it("shows an admin the Store group only", async () => {
    draw(ADMIN);
    await screen.findByText("Store — Gading Serpong");
    expect(items()).toEqual(STORE_ITEMS);
    expect(under("Store — Gading Serpong")).toEqual(STORE_ITEMS);
    expect(screen.queryByText("Master — both stores")).toBeNull();
    for (const gone of [
      "Battery bands",
      "Suppliers",
      "Salespeople",
      "Staff accounts",
    ]) {
      expect(screen.queryByRole("menuitem", { name: gone })).toBeNull();
    }
  });

  it("does not open a Master item for an admin who asks for it by address", async () => {
    draw(ADMIN, "/settings?item=bat");
    await screen.findByText("Store — Gading Serpong");
    expect(screen.queryByText("Battery health bands")).toBeNull();
    expect(screen.queryByLabelText("Listing markup")).toBeNull();
  });

  it("shows a superadmin both groups", async () => {
    draw(SUPERADMIN);
    await screen.findByText("Master — both stores");
    expect(under("Master — both stores")).toEqual(MASTER_ITEMS);
    expect(under("Store — Gading Serpong")).toEqual(STORE_ITEMS);
    expect(items()).toEqual([...MASTER_ITEMS, ...STORE_ITEMS]);
    expect(screen.getByRole("menu")).toHaveClass("ant-menu-inline");
    expect(screen.queryByRole("menuitem", { name: "Suppliers" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Salespeople" })).toBeNull();
    expect(
      screen.queryByRole("menuitem", { name: "Staff accounts" }),
    ).toBeNull();
  });

  it("names the store in the Store group", async () => {
    draw({ ...ADMIN, store: PGD, stores: [PGD] });
    expect(await screen.findByText("Store — Pagedangan")).toBeInTheDocument();
  });

  it("puts the chosen item beside the list and in the address", async () => {
    draw(SUPERADMIN);
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Marketplace" }),
    );
    expect(await screen.findByLabelText("Listing markup")).toBeInTheDocument();
    expect(search).toBe("?item=mkt");
    // The list stays beside it.
    expect(items()).toEqual([...MASTER_ITEMS, ...STORE_ITEMS]);
  });
});

describe("Settings on a phone", () => {
  beforeEach(() => viewport("phone"));

  it("lists first, then opens the item on its own screen with a back arrow", async () => {
    draw(ADMIN);
    await screen.findByText("Store — Gading Serpong");
    expect(items()).toEqual(STORE_ITEMS);
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();

    await userEvent.click(
      screen.getByRole("menuitem", { name: "Shop identity" }),
    );
    expect(await screen.findByLabelText("Contact")).toBeInTheDocument();
    expect(search).toBe("?item=shop");
    expect(screen.queryByRole("menuitem")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(
      await screen.findByRole("menuitem", { name: "Shop identity" }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Contact")).toBeNull();
  });
});
