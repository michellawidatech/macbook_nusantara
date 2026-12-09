/**
 * One sale's Profit & Loss, on its faktur (owner ask 2026-12-08: *"add a
 * feature to see the PnL per invoice"*). Decided with the owner the same day:
 *
 * - **A full small statement, not a profit figure** — revenue at the asking
 *   price with its discounts, charges and returns; what each piece cost;
 *   gross profit; the costs that name this sale (what the marketplace kept
 *   on its payout, the courier, a compensation); net profit and margin.
 *   The arithmetic is `saleProfitLoss` in lib/profitLoss.ts, built from the
 *   period statement's own pieces, so it agrees with the Statement and its
 *   Invoice profit column.
 * - **On the faktur's modal, screen only.** `InvoiceModal` offers it beside
 *   the faktur; it sits outside `.invoice-print-root` and carries `no-print`,
 *   so the printed sheet is the same as before, whichever view is showing.
 * - **Finance accounts only** (`canViewFinance`, per store) — the modal
 *   decides; this draws.
 *
 * ## Made and making (owner ask 2026-12-09)
 *
 * *"The P&L should show, per invoice: what they buy, how much they are
 * making, and how much they have made."* The single net-profit headline
 * became a KPI strip (`PnlKpiRow`): **Sale value** (revenue after returns),
 * **Realised profit** (made: net profit less what is still outstanding —
 * `SaleProfitLoss.realisedProfit`), **Projected profit** (making: the net
 * profit once the sale is paid) and **Outstanding**. Collected counts money
 * a marketplace holds for the sale, and the Realised profit figure says how
 * much of it (owner 2026-12-09: *"Collected, but give note still in Shopee
 * balance"* — `useMarketplaceNotes`).
 *
 * ## A table, not a statement (owner 2026-12-09)
 *
 * *"I think should make this a table as well"* — the vertical Revenue /
 * Cost of goods sold / Selling costs statement became the inbound P&L's
 * shape: one row per item (sale price, discount, revenue, cost, profit),
 * the charges, the returns and what came back into stock as rows of their
 * own, a total row that IS the statement's Total revenue, Total cost of
 * goods sold and Gross profit (`SaleProfitLoss.items`); then the selling
 * costs, and the net profit and margin. Same numbers; the quiet table style
 * of the design pass the same day (`PnlTableTheme`).
 *
 * ## Six lines first (owner 2026-12-09)
 *
 * *"Make sure the PnL covers these: Revenue, COGS, GP, Opex, EBIT, Net
 * income — in order. Then the detail can be seen below these 6 lines."* The
 * gross → net block that closed the view became the period statement's
 * six-line summary (`PnlSummary`, `salePnlSummary`), under the KPI strip and
 * ABOVE the tables. The sale's selling costs are its Operating expenses (the
 * costs table is headed so), and with no non-operating result its EBIT and
 * Net income are the same figure — both shown, so it reads as the main P&L.
 */
import { Alert, Flex, Typography, theme } from "antd";
import { ClockCircleOutlined, RollbackOutlined } from "@ant-design/icons";
import { useTranslation } from "react-i18next";
import type { TFunction } from "../i18n/translate.js";
import { fmtRp } from "../lib/format.js";
import {
  saleProfitLoss,
  salePnlSummary,
  type SaleProfitLoss,
} from "../lib/profitLoss.js";
import type { MockDb, Order } from "../mock/seed.js";
import { COLUMN, SPACE, TYPE } from "../theme/tokens";
import { DataTable, type DataTableProps } from "./DataTable";
import { QuietNotice } from "./QuietNotice";
import {
  fmtPnl,
  PnlFootnote,
  PnlKpiRow,
  PnlSectionHeading,
  InfoTip,
  PnlSummary,
  PnlTableTheme,
  StatusDot,
  useMarketplaceNotes,
  usePnlLineLabel,
  withTotalRow,
} from "./PnlStatement";

/** One row of the sale's table: an item, a charge, a return, or the total. */
export interface SalePnlRow {
  readonly key: string;
  readonly kind: "item" | "code" | "charge" | "return" | "back" | "total";
  readonly label: string;
  /** Under the label: the serial, "×2", a return's reason. */
  readonly sub?: string;
  /** The sub line is a serial (monospace). */
  readonly serial?: boolean;
  /** Of an item's pieces, how many came back — and of how many. */
  readonly returnedQty?: number;
  readonly qty?: number;
  readonly sale?: number;
  /** Knocked off, positive. */
  readonly discount?: number;
  readonly revenue?: number;
  readonly cost?: number;
  readonly profit: number;
}

/**
 * The sale's revenue and cost as table rows (2026-12-09). Every figure is a
 * piece of one of the statement's lines, so the rows add up to the
 * statement: Σ revenue = `totalRevenue`, Σ cost = `totalCogs`, Σ profit =
 * `grossProfit` — the last row says so.
 */
export function salePnlRows(r: SaleProfitLoss, t: TFunction): SalePnlRow[] {
  const line = (key: string) =>
    [...r.revenue, ...r.cogs].find((l) => l.key === key)?.items ?? [];
  const rows: SalePnlRow[] = [
    ...r.items.map((x, i): SalePnlRow => ({
      key: `item-${i}`,
      kind: "item",
      label: x.name,
      sub: x.serial !== "" ? x.serial : `×${x.qty}`,
      serial: x.serial !== "",
      qty: x.qty,
      returnedQty: x.returnedQty,
      sale: x.sale,
      discount: x.discount,
      revenue: x.revenue,
      cost: x.cost,
      profit: x.revenue - x.cost,
    })),
    ...(r.codeRemainder !== 0
      ? [
          {
            key: "code",
            kind: "code" as const,
            label:
              r.discountCode === ""
                ? t("invoicePnl.discountCodeRow", "Discount code")
                : t("invoicePnl.discountCodeNamed", "Discount code {{code}}", {
                    code: r.discountCode,
                  }),
            discount: r.codeRemainder,
            revenue: -r.codeRemainder,
            profit: -r.codeRemainder,
          },
        ]
      : []),
    ...line("charges").map((i, n): SalePnlRow => ({
      key: `charge-${n}`,
      kind: "charge",
      label: i.description || t("saleDetail.charge", "Additional charge"),
      revenue: i.amount,
      profit: i.amount,
    })),
    ...line("returns").map((i, n): SalePnlRow => ({
      key: `return-${n}`,
      kind: "return",
      label: t("invoicePnl.returnRow", "Return {{code}}", { code: i.ref }),
      // The item reads "SI-… · reason"; the sale's code is the page's.
      sub: i.description.startsWith(`${r.code} · `)
        ? i.description.slice(r.code.length + 3)
        : i.description,
      revenue: i.amount,
      profit: i.amount,
    })),
    ...line("cogsReturned").map((i, n): SalePnlRow => ({
      key: `back-${n}`,
      kind: "back",
      label: t("invoicePnl.backInStock", "Back in stock"),
      sub: i.description,
      cost: i.amount,
      profit: -i.amount,
    })),
  ];
  const sum = (f: (x: SalePnlRow) => number | undefined) =>
    rows.reduce((n, x) => n + (f(x) ?? 0), 0);
  return [
    ...rows,
    {
      key: "total",
      kind: "total",
      label: t("invoicePnl.total", "Total"),
      sale: sum((x) => x.sale),
      discount: sum((x) => x.discount),
      revenue: r.totalRevenue,
      cost: r.totalCogs,
      profit: r.grossProfit,
    },
  ];
}

/** A figure in a table cell: right-aligned (tabular from `.pnl-table`). */
const num = { align: "right" as const, width: COLUMN.money };

export function SaleProfitLossView({
  db,
  order,
}: {
  readonly db: MockDb;
  readonly order: Order;
}) {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  const lineLabel = usePnlLineLabel();
  const marketplaceNotes = useMarketplaceNotes();
  const r = saleProfitLoss(db, order.id);
  if (r === undefined) return null;
  const held = marketplaceNotes(r.marketplace);

  const paid = r.outstanding <= 0;
  const margin = `${(r.margin * 100).toFixed(1)}%`;
  const rows = salePnlRows(r, t);
  const dash = <Typography.Text type="secondary">—</Typography.Text>;
  const costs = r.costs.flatMap((l) =>
    l.items.map((i, n) => ({
      key: `${l.key}-${n}`,
      line: lineLabel(l.key),
      description: i.description,
      amount: i.amount,
    })),
  );
  type CostRow = (typeof costs)[number];

  const columns: DataTableProps<SalePnlRow>["columns"] = withTotalRow<
    SalePnlRow,
    DataTableProps<SalePnlRow>["columns"][number]
  >(
    [
      {
        title: t("invoicePnl.item", "Item"),
        key: "label",
        render: (_, x) => (
          <Flex vertical gap={0} align="flex-start">
            <Typography.Text strong={x.kind === "total"}>
              {x.label}
            </Typography.Text>
            {x.sub !== undefined && x.sub !== "" && (
              <Typography.Text
                type="secondary"
                style={{
                  fontSize: TYPE.sm,
                  fontFamily: x.serial ? "monospace" : undefined,
                }}
              >
                {x.sub}
              </Typography.Text>
            )}
            {(x.returnedQty ?? 0) > 0 && (
              <span style={{ fontSize: TYPE.sm }}>
                <StatusDot tone="purple">
                  {x.returnedQty === x.qty
                    ? t("transactions.stReturned", "Returned")
                    : t(
                        "invoicePnl.partReturned",
                        "{{n}} of {{qty}} returned",
                        {
                          n: x.returnedQty,
                          qty: x.qty,
                        },
                      )}
                </StatusDot>
              </span>
            )}
          </Flex>
        ),
      },
      {
        title: t("invoicePnl.salePrice", "Sale price"),
        key: "sale",
        ...num,
        render: (_, x) => (x.sale === undefined ? dash : fmtRp(x.sale)),
      },
      {
        title: t("saleDetail.discount", "Discount"),
        key: "discount",
        ...num,
        render: (_, x) =>
          x.discount === undefined || x.discount === 0
            ? dash
            : fmtPnl(-x.discount),
      },
      {
        title: t("pnl.revenue", "Revenue"),
        key: "revenue",
        ...num,
        render: (_, x) => (x.revenue === undefined ? dash : fmtPnl(x.revenue)),
      },
      {
        title: t("pnl.cost", "Cost"),
        key: "cost",
        ...num,
        render: (_, x) => (x.cost === undefined ? dash : fmtPnl(x.cost)),
      },
      {
        title: t("pnl.profit", "Profit"),
        key: "profit",
        ...num,
        render: (_, x) => fmtPnl(x.profit),
      },
    ],
    (x) => x.kind === "total",
    token,
  );

  return (
    <Flex
      vertical
      gap={SPACE.lg}
      data-testid="sale-pnl"
      style={{ lineHeight: 1.5 }}
    >
      <div data-testid="sale-pnl-headline">
        <PnlKpiRow
          testId="sale-pnl-kpis"
          items={[
            {
              key: "value",
              label: t("invoicePnl.saleValue", "Sale value"),
              value: fmtRp(r.totalRevenue),
              note: t("invoicePnl.afterReturns", "After returns"),
            },
            {
              key: "realised",
              label: t("pnl.realisedProfit", "Realised profit"),
              info: t(
                "invoicePnl.realisedNote",
                "Realised profit reflects payments collected; it equals projected profit once the invoice is paid in full.",
              ),
              value: fmtPnl(r.realisedProfit),
              profit: r.realisedProfit >= 0,
              // One line: what is collected, and what of it a marketplace holds.
              note: [
                paid
                  ? t("invoicePnl.fullyCollected", "Fully collected")
                  : t(
                      "invoicePnl.collectedOf",
                      "Collected {{paid}} of {{bill}}",
                      {
                        paid: fmtRp(r.collected),
                        bill: fmtRp(r.bill),
                      },
                    ),
                ...held,
              ].join(" · "),
            },
            {
              key: "projected",
              label: t("pnl.projectedProfit", "Projected profit"),
              info: t(
                "invoicePnl.projectedInfo",
                "Net income once the invoice is paid in full.",
              ),
              value: fmtPnl(r.netProfit),
              profit: r.netProfit >= 0,
              note: t("invoicePnl.margin", "Margin {{pct}}", { pct: margin }),
            },
            {
              key: "outstanding",
              label: t("invoicePnl.outstanding", "Outstanding"),
              value: fmtRp(r.outstanding),
              note: paid
                ? t("invoicePnl.paidInFull", "Paid in full")
                : t("invoicePnl.ofBill", "Of {{bill}} invoiced", {
                    bill: fmtRp(r.bill),
                  }),
            },
          ]}
        />
      </div>

      <Flex vertical gap={SPACE.sm} style={{ width: "100%", maxWidth: 680 }}>
        <PnlSectionHeading>{t("pnl.summary", "Summary")}</PnlSectionHeading>
        <PnlSummary
          lines={salePnlSummary(r)}
          netInfo={t(
            "invoicePnl.netIncomeInfo",
            "One invoice has no non-operating income or expenses, so its net income equals its EBIT.",
          )}
        />
      </Flex>

      {r.missingCost.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title={t(
            "invoicePnl.costMissing",
            "Cost not recorded — profit overstated",
          )}
          description={
            <>
              {t("invoicePnl.costMissingHint", "Costed at Rp 0:")}{" "}
              {r.missingCost.map((i) => i.description).join(", ")}
            </>
          }
        />
      )}
      {r.feesPending && (
        <QuietNotice
          icon={<ClockCircleOutlined />}
          info={t(
            "invoicePnl.feesPendingHint",
            "Net income will decrease once the payout report is uploaded.",
          )}
        >
          {t("invoicePnl.feesPending", "Marketplace fees pending")}
        </QuietNotice>
      )}
      {r.returned !== "COMPLETED" && (
        <QuietNotice icon={<RollbackOutlined />}>
          {r.returned === "RETURNED"
            ? t(
                "invoicePnl.returned",
                "This invoice was fully returned; the return lines reverse it.",
              )
            : t(
                "invoicePnl.partlyReturned",
                "This invoice was partly returned; the return lines reverse that portion.",
              )}
        </QuietNotice>
      )}

      <PnlTableTheme>
        <Flex vertical gap={SPACE.lg}>
          <Flex vertical gap={SPACE.sm} data-testid="sale-pnl-items">
            <PnlSectionHeading>
              {t("invoicePnl.itemsHeading", "Revenue and cost of goods sold")}
            </PnlSectionHeading>
            <DataTable<SalePnlRow>
              size="small"
              rowKey="key"
              paginated={false}
              dataSource={rows}
              columns={columns}
            />
          </Flex>

          <Flex vertical gap={SPACE.sm} data-testid="sale-pnl-costs">
            <PnlSectionHeading
              counts={t("invoicePnl.costsNote", "This invoice's selling costs")}
            >
              {t("pnl.operating", "Operating expenses")}{" "}
              {/* Owner asked "what is selling cost" (2026-12-09). */}
              <InfoTip
                text={t(
                  "invoicePnl.costsInfo",
                  "Costs recorded against this invoice only: marketplace fees from the payout report, delivery (ongkir), customer compensation and bank fees. Shop-wide costs such as salaries, rent and advertising are in the monthly P&L.",
                )}
              />
            </PnlSectionHeading>
            {costs.length === 0 ? (
              <Typography.Text type="secondary">
                {t(
                  "invoicePnl.noCosts",
                  "No selling costs recorded for this invoice.",
                )}
              </Typography.Text>
            ) : (
              <DataTable<CostRow>
                size="small"
                rowKey="key"
                paginated={false}
                dataSource={costs}
                columns={[
                  {
                    title: t("invoicePnl.costType", "Cost"),
                    key: "line",
                    render: (_, c) => c.line,
                  },
                  {
                    title: t("invoicePnl.description", "Description"),
                    key: "description",
                    render: (_, c) => c.description || dash,
                  },
                  {
                    title: t("saleDetail.amount", "Amount"),
                    key: "amount",
                    ...num,
                    render: (_, c) => fmtPnl(c.amount),
                  },
                ]}
              />
            )}
          </Flex>
        </Flex>
      </PnlTableTheme>

      {r.items.some((x) => x.codeShare !== 0) && (
        <PnlFootnote>
          {t(
            "invoicePnl.codeShareNote",
            "An item's discount includes its share of the invoice's discount code, split by price.",
          )}
        </PnlFootnote>
      )}
    </Flex>
  );
}
