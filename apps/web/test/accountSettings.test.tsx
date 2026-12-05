/**
 * Settings → Account (2026-12-04, one database, two stores): the store's
 * people in one table — who they are, their role here, whether they may sign
 * in, Finance and Approve, and what they sold — replacing the Salespeople and
 * Staff accounts tabs. A superadmin changes it; an admin reads it.
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntdApp } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountSettings } from "../src/routes/settings/AccountSettings.js";
import type { Staff } from "../src/lib/session.js";
import type { StoreAccount } from "../src/lib/staffApi.js";
import { getDb, mutate } from "../src/mock/store.js";

vi.setConfig({ testTimeout: 60_000 });

const GS = { key: "main", name: "Gading Serpong" } as const;
const PGD = { key: "store2", name: "Pagedangan" } as const;

const person = (
  id: string,
  username: string,
  name: string,
  role: "SUPERADMIN" | "ADMIN",
  extra: Partial<StoreAccount> = {},
): StoreAccount => ({
  id,
  username,
  name,
  role,
  active: true,
  hasPassword: true,
  mustChangePassword: false,
  lastLoginAt: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  canApprove: role === "SUPERADMIN",
  canViewFinance: role === "SUPERADMIN",
  stores: role === "SUPERADMIN" ? ["main", "store2"] : ["main"],
  ...extra,
});

const PEOPLE: StoreAccount[] = [
  person("s_dina", "dina", "Dina", "ADMIN", { canViewFinance: true }),
  person("s_ersen", "ersen", "Ersen", "SUPERADMIN"),
  // In both stores, so this one can be taken away.
  person("s_hardi", "hardi", "Hardi", "ADMIN", { stores: ["main", "store2"] }),
  person("s_widatech", "widatech", "Widatech", "SUPERADMIN"),
];

const ERSEN: Staff = {
  id: "s_ersen",
  username: "ersen",
  name: "Ersen",
  role: "SUPERADMIN",
  canApprove: true,
  canViewFinance: true,
  mustChangePassword: false,
  store: GS,
  stores: [GS, PGD],
};
const HARDI: Staff = {
  ...ERSEN,
  id: "s_hardi",
  username: "hardi",
  name: "Hardi",
  role: "ADMIN",
  canApprove: false,
  canViewFinance: false,
  stores: [GS],
};

interface Call {
  method: string;
  path: string;
  body: unknown;
}
let calls: Call[];
const realFetch = globalThis.fetch;

beforeEach(() => {
  calls = [];
  globalThis.fetch = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, path, body });
      const payload =
        method === "GET"
          ? { accounts: PEOPLE }
          : method === "POST" && path === "/api/staff"
            ? {
                account: person(
                  "s_new",
                  (body as { username: string }).username,
                  (body as { name: string }).name,
                  "ADMIN",
                ),
              }
            : method === "DELETE"
              ? { id: "s_hardi", stores: [] }
              : { account: PEOPLE[0] };
      return new Response(JSON.stringify(payload), {
        status: method === "POST" && path === "/api/staff" ? 201 : 200,
        headers: { "content-type": "application/json" },
      });
    },
  ) as typeof globalThis.fetch;
  // A desktop window: the table, not the phone's cards.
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
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

function draw(me: Staff) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <AntdApp>
        <AccountSettings me={me} />
      </AntdApp>
    </QueryClientProvider>,
  );
}

/** The table row naming `name`. */
async function rowOf(name: string): Promise<HTMLElement> {
  const cell = await screen.findByText(name, { selector: "td *, td" });
  const row = cell.closest("tr");
  if (row === null) throw new Error(`no row for ${name}`);
  return row;
}

/** The cell of `row` under the column headed `title`. */
function cellUnder(row: HTMLElement, title: string): HTMLElement {
  const headers = screen
    .getAllByRole("columnheader")
    .map((h) => h.textContent?.trim());
  const index = headers.indexOf(title);
  if (index < 0) throw new Error(`no column "${title}" in ${headers.join("|")}`);
  return within(row).getAllByRole("cell")[index]!;
}

describe("the Account tab", () => {
  it("shows an admin the store's people without controls", async () => {
    draw(HARDI);
    expect(
      await screen.findByText("People in Gading Serpong"),
    ).toBeInTheDocument();
    for (const name of ["Dina", "Ersen", "Hardi", "Widatech"]) {
      expect(await rowOf(name)).toBeTruthy();
    }
    expect(cellUnder(await rowOf("Ersen"), "Role")).toHaveTextContent(
      "Superadmin",
    );
    expect(cellUnder(await rowOf("Dina"), "Role")).toHaveTextContent("Admin");
    expect(
      screen.getByText("Only a superadmin can change accounts."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Add person/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Remove from this store/ }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /Reset password/ })).toBeNull();
    const table = screen.getByRole("table");
    const switches = within(table).getAllByRole("switch");
    expect(switches.length).toBeGreaterThan(0);
    for (const s of switches) expect(s).toBeDisabled();
    // Their own account is theirs to look after.
    expect(screen.getByText("My account")).toBeInTheDocument();
    expect(screen.getByLabelText("Default warehouse")).toBeInTheDocument();
  });

  it("lets a superadmin add a person to this store", async () => {
    draw(ERSEN);
    await rowOf("Dina");
    expect(
      screen.queryByText("Only a superadmin can change accounts."),
    ).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /Add person/ }));
    await user.type(await screen.findByLabelText(/^Name/), "Mila Dua");
    // Suggested from the name.
    expect(screen.getByLabelText(/^Username/)).toHaveValue("mila");
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: /Add person/ }),
    );
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === "POST" && c.path === "/api/staff")
          ?.body,
      ).toMatchObject({
        name: "Mila Dua",
        username: "mila",
        role: "ADMIN",
        canViewFinance: false,
      }),
    );
  });

  it("removes a person from this store but not a superadmin", async () => {
    draw(ERSEN);
    const user = userEvent.setup();
    // Superadmins have every store; Dina has only this one (switch her off
    // instead) — neither is offered the remove.
    for (const name of ["Ersen", "Widatech", "Dina"]) {
      expect(
        within(await rowOf(name)).queryByRole("button", {
          name: /Remove from this store/,
        }),
      ).toBeNull();
    }
    await user.click(
      within(await rowOf("Hardi")).getByRole("button", {
        name: /Remove from this store/,
      }),
    );
    const confirm = await screen.findByRole("dialog");
    await user.click(
      within(confirm).getByRole("button", { name: /Remove from this store/ }),
    );
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === "DELETE")?.path,
      ).toBe("/api/staff/s_hardi/access"),
    );
  });

  it("keeps the salespeople's sales figures on the Account tab", async () => {
    const template = getDb().orders[0]!;
    await mutate((d) => {
      d.salesmen.push(
        { id: "sp-dina-old", name: "DINA", active: false },
        { id: "s_dina", name: "Dina", active: true },
      );
      d.orders.push(
        {
          ...template,
          id: "o-dina-old",
          code: "SI-OLD-DINA",
          salesmanId: "sp-dina-old",
          serials: ["DINAOLD1", "DINAOLD2"],
          lines: [],
          prices: { DINAOLD1: 1_200_000, DINAOLD2: 1_000_000 },
          listPrices: { DINAOLD1: 1_000_000, DINAOLD2: 1_000_000 },
        },
        {
          ...template,
          id: "o-dina-new",
          code: "SI-NEW-DINA",
          salesmanId: "s_dina",
          serials: ["DINANEW1"],
          lines: [],
          prices: { DINANEW1: 1_000_000 },
          listPrices: { DINANEW1: 1_000_000 },
        },
      );
    });
    draw(HARDI);
    const dina = await rowOf("Dina");
    expect(cellUnder(dina, "Sales")).toHaveTextContent("2");
    expect(cellUnder(dina, "Units sold")).toHaveTextContent("3");
    expect(cellUnder(dina, "Upsell")).toHaveTextContent("200.000");
    // Nobody else picks up DINA's history.
    expect(cellUnder(await rowOf("Hardi"), "Units sold")).toHaveTextContent(
      "0",
    );
  });
});
