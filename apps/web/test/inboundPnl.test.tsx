/**
 * P&L per invoice and per inbound (owner ask 2026-12-08: *"have a tab to see
 * the inbound and invoice in the PnL page, then in inbound, and then in sales
 * transaction only"*): two tabs on Profit & Loss, and a P&L view on the
 * purchase invoice's own page for finance accounts only.
 */
import { App as AntdApp } from "antd";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import dayjs from "dayjs";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { StaffContext } from "../src/hooks/useStaff.js";
import type { Staff } from "../src/lib/session.js";
import { fmtRp } from "../src/lib/format.js";
import { getDb, mutate } from "../src/mock/store.js";
import type { MockDb, Order } from "../src/mock/seed.js";
import { ProfitLossPage } from "../src/routes/finance/ProfitLossPage.js";
import { InboundDetailPage } from "../src/routes/inbound/InboundDetailPage.js";

vi.setConfig({ testTimeout: 90_000 });

const staff = (canViewFinance: boolean): Staff => ({
  id: "s-1",
  username: "dina",
  name: "Dina",
  role: "ADMIN",
  canApprove: false,
  canViewFinance,
  mustChangePassword: false,
});

const SERIAL = "PNLUI0000001";
const PO = "po-ui-pnl";
const PO_CODE = "PI-UI-PNL-0001";
const SALE_CODE = "SI-UI-PNL-0001";

beforeAll(() => {
  // A purchase of today and a sale of its machine today, so the month the
  // page opens on always has both.
  const db = getDb();
  const sku = db.skus[0]!;
  const supplier = db.suppliers[0]!;
  const now = new Date().toISOString();
  mutate((d) => {
    d.pos.push({
      id: PO,
      code: PO_CODE,
      supplierId: supplier.id,
      invoice: "INV-UI-PNL",
      date: dayjs().format("YYYY-MM-DD"),
      locationId: "wh-1",
      items: [
        {
          id: "poi-ui-pnl",
          skuId: sku.id,
          serial: SERIAL,
          qty: 1,
          unitCost: 5_000_000,
        },
      ],
      payments: [],
      fees: [],
      discount: 0,
      status: "RECEIVED",
    } as MockDb["pos"][number]);
    d.units.push({
      serial: SERIAL,
      skuId: sku.id,
      status: "TERJUAL",
      locationId: "wh-1",
      buy: 5_000_000,
      description: "",
      poId: PO,
    } as MockDb["units"][number]);
    d.orders.push({
      id: "o-ui-pnl",
      code: SALE_CODE,
      ts: now,
      customerId: null,
      serials: [SERIAL],
      prices: { [SERIAL]: 6_000_000 },
      discount: 0,
      source: "OFFLINE",
      payMethod: "TUNAI",
      settled: true,
      total: 6_000_000,
    } as Order);
    // A Shopee sale with its payout recorded (owner 2026-12-09: collected,
    // with a note that the money is in Shopee's balance).
    d.orders.push({
      id: "o-ui-pnl-shopee",
      code: "SI-UI-PNL-SHOPEE",
      ts: now,
      customerId: null,
      serials: [],
      prices: {},
      discount: 0,
      source: "SHOPEE",
      payMethod: "MARKETPLACE",
      settled: false,
      total: 3_300_000,
      payments: [
        {
          id: "p-ui-pnl-shopee",
          method: "MARKETPLACE",
          amount: 3_300_000,
          state: "PENDING",
          channel: "SHOPEE",
          at: now,
        },
      ],
    } as Order);
    d.settlements.push({
      id: "stl-ui-pnl-shopee",
      paymentId: "p-ui-pnl-shopee",
      orderId: "o-ui-pnl-shopee",
      channel: "SHOPEE",
      gross: 3_300_000,
      fees: [{ id: "f", kind: "OTHER", label: "Komisi", amount: 100_000 }],
      received: 3_200_000,
      at: now,
      staff: "t",
    } as MockDb["settlements"][number]);
  });
});

function page(who: Staff | null = staff(true)) {
  return render(
    <StaffContext.Provider value={who}>
      <AntdApp>
        <MemoryRouter>
          <ProfitLossPage />
        </MemoryRouter>
      </AntdApp>
    </StaffContext.Provider>,
  );
}

/** The button carrying a code — by text, as a role query is slow here. */
async function codeButton(code: string) {
  const [text] = await screen.findAllByText(code);
  return text!.closest("button")!;
}

describe("the P&L page's Per invoice tab", () => {
  it("lists each sale and opens its faktur on its P&L", async () => {
    page();
    await userEvent.click(screen.getByRole("tab", { name: "Per invoice" }));
    // 2026-12-09: realised (collected) beside the projected profit.
    expect(
      (await screen.findAllByText("Realised profit (collected)")).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText("Projected profit").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Sale value").length).toBeGreaterThan(0);
    const button = await codeButton(SALE_CODE);
    expect(button.getAttribute("aria-label")).toBe(
      `Open the P&L of ${SALE_CODE}`,
    );
    await userEvent.click(button);
    expect(await screen.findByTestId("sale-pnl")).toBeInTheDocument();
  });

  it("notes a sale's collected money that is in a marketplace balance", async () => {
    page();
    await userEvent.click(screen.getByRole("tab", { name: "Per invoice" }));
    expect(
      (await screen.findAllByText(`${fmtRp(3_300_000)} in Shopee balance`))
        .length,
    ).toBeGreaterThan(0);
  });
});

describe("the P&L page's Per inbound tab", () => {
  it("lists each inbound and opens its P&L", async () => {
    page();
    await userEvent.click(screen.getByRole("tab", { name: "Per inbound" }));
    // The rule the figures follow is said on the tab.
    expect(
      await screen.findByText(/Inbounds dated in this period/),
    ).toBeInTheDocument();
    // 2026-12-09: the projection beside the realised profit.
    expect(screen.getAllByText("Realised profit").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Projected profit").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Capital recovered").length).toBeGreaterThan(0);
    const button = await codeButton(PO_CODE);
    await userEvent.click(button);
    const view = await screen.findByTestId("inbound-pnl");
    // 2026-12-09: the code is the popup's title, not a caption in the view.
    expect(view.closest(".ant-modal")?.textContent).toContain(PO_CODE);
    expect(view.textContent).not.toContain(PO_CODE);
    expect(view.textContent).toContain(SERIAL);
    expect(view.textContent).toContain(SALE_CODE);
  });
});

function detail(who: Staff | null, id = PO) {
  return render(
    <StaffContext.Provider value={who}>
      <AntdApp>
        <MemoryRouter initialEntries={[`/inbound/${id}`]}>
          <Routes>
            <Route path="/inbound/:poId" element={<InboundDetailPage />} />
          </Routes>
        </MemoryRouter>
      </AntdApp>
    </StaffContext.Provider>,
  );
}

describe("the inbound page's P&L", () => {
  it("shows a finance account the inbound's P&L", async () => {
    detail(staff(true));
    await userEvent.click(await screen.findByText("Profit & loss"));
    const view = await screen.findByTestId("inbound-pnl");
    // 2026-12-09: four figures — what was bought, made and in the making,
    // and how much of the cost has come back.
    const kpis = within(view).getByTestId("inbound-pnl-kpis");
    const kpi = (key: string) =>
      within(kpis).getByTestId(`pnl-kpi-${key}`).textContent ?? "";
    expect(kpi("cost")).toContain("Purchase cost");
    expect(kpi("cost")).toContain("Rp");
    expect(kpi("realised")).toContain("Realised profit");
    // 2026-12-09: no "Profit" pill — a loss alone is said in words.
    expect(kpi("realised")).toContain("Rp");
    expect(kpi("realised")).not.toMatch(/\dProfit|Loss/);
    expect(kpi("projected")).toContain("Projected profit");
    expect(kpi("projected")).toContain("Projected margin");
    expect(kpi("recovered")).toContain("Capital recovered");
    expect(kpi("recovered")).toContain("%");
    // Its sold unit, with the sale it went on.
    expect(view.textContent).toContain(SERIAL);
    expect(view.textContent).toContain(SALE_CODE);
    // 2026-12-08 (owner: "make this like a table, and mark which one is
    // already sold and not"): a summary by where the units are, then every
    // unit on its own row, its status said in words.
    // Who and when, beside the view switch rather than inside the view.
    expect(screen.getByTestId("inbound-pnl-meta").textContent).not.toBe("");
    const summary = within(view).getByTestId("inbound-pnl-summary");
    expect(summary.textContent).toContain("Sold");
    expect(summary.textContent).toContain("In stock");
    expect(summary.textContent).toContain("Total");
    const units = within(view).getByTestId("inbound-pnl-units");
    expect(units.textContent).toContain(SERIAL);
    expect(units.textContent).toContain(SALE_CODE);
    expect(within(units).getAllByText("Sold").length).toBeGreaterThan(0);
  });

  it("is not there for an account without finance access", async () => {
    detail(staff(false));
    expect(await screen.findAllByText(PO_CODE)).not.toHaveLength(0);
    expect(screen.queryByText("Profit & loss")).toBeNull();
    expect(screen.queryByTestId("inbound-pnl")).toBeNull();
  });

  it("is not there outside the signed-in shell", async () => {
    detail(null);
    expect(await screen.findAllByText(PO_CODE)).not.toHaveLength(0);
    expect(screen.queryByText("Profit & loss")).toBeNull();
  });
});
