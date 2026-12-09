/**
 * One purchase invoice's Profit & Loss (owner ask 2026-12-08: *"have a tab to
 * see the inbound and invoice in the PnL page, then in inbound"*). Shown on
 * the inbound's own page (`InboundDetailPage`, finance accounts only — the
 * page decides) and from the P&L page's Per inbound tab.
 *
 * The arithmetic is `inboundProfitLoss` (lib/inboundProfit.ts); this draws
 * it the way the faktur's P&L draws a sale (`SaleProfitLossView`): a headline
 * — net realised profit said in words and by sign as well as colour, the
 * margin and how much of the purchase has been earned back — then a small
 * statement whose lines open to what they were added up from, then the units
 * by where they are now: sold (each sale's code opens its faktur on its P&L),
 * in stock, back with the supplier, and the counted products the stock model
 * cannot trace to a purchase.
 *
 * ## Made and making (owner ask 2026-12-09)
 *
 * *"The P&L should show … what they buy, how much they are making, and how
 * much they have made — both for invoice and inbound."* The single "net
 * realised profit" headline became a KPI row (`PnlKpiRow`): **Purchase
 * cost**, **Realised profit** (made — today's net realised profit, with its
 * margin), **Projected profit** (making — realised plus the units in stock
 * at their asking price less their cost, with the projected margin) and
 * **Capital recovered** (revenue of units sold ÷ purchase cost). Units in
 * stock with no asking price are out of the projection and a warning says
 * how many. Copy reworded to standard finance terms the same day ("Inventory
 * position", "Unit details", "Written off"); the tables are unchanged.
 *
 * ## Design pass (owner 2026-12-09: *"so many AI slop design"*)
 *
 * The figures are one flat strip (`PnlKpiRow`) with no "Profit" pill — a
 * loss says so in words and colour; the caption restating the page title
 * is gone (the inbound page puts supplier · date beside the view switch,
 * the P&L page's popup in its title); the counts line is gone (Inventory
 * position says it); what Realised and Projected profit mean is behind an
 * info tip on each, and the revenue basis is the one footnote at the foot.
 * Status is a dot and a word (`StatusDot`); the tables are the quiet style
 * (`PnlTableTheme`), and Unit details has its search on its heading's row.
 */
import { useMemo, useState } from "react";
import { Alert, Button, Flex, Typography, theme } from "antd";
import { useTranslation } from "react-i18next";
import { DataTable, type DataTableProps } from "./DataTable";
import { ProTable } from "./ProTable";
import { InvoiceModal } from "./Invoice";
import { QuietNotice } from "./QuietNotice";
import { SaleLink } from "./SaleLink";
import {
  fmtPnl,
  PnlFootnote,
  PnlKpiRow,
  PnlSectionHeading,
  PnlTableTheme,
  StatusDot,
  withTotalRow,
  type StatusTone,
} from "./PnlStatement";
import { tagOf, UNIT_STATUS } from "../i18n/enumLabels.js";
import { fmtDate, fmtRp } from "../lib/format.js";
import { inboundProfitLoss } from "../lib/inboundProfit.js";
import type { MockDb } from "../mock/seed.js";
import { COLUMN, SPACE, TYPE } from "../theme/tokens";

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;

/** A figure in a table cell: right-aligned, tabular. */
const num = { align: "right" as const, width: COLUMN.money };

/** An empty figure. */
const dash = <Typography.Text type="secondary">—</Typography.Text>;

/** One of a `DataTable`'s columns, for `withTotalRow`. */
type ColumnOf<T extends object> = DataTableProps<T>["columns"][number];

/** Where one of the inbound's units is now (2026-12-08). */
type Where = "sold" | "held" | "returned" | "lost";
const WHERE_ORDER: readonly Where[] = ["sold", "held", "returned", "lost"];

interface UnitRow {
  readonly key: string;
  readonly where: Where;
  readonly serial: string;
  readonly name: string;
  readonly cost: number;
  /** The sale's or the supplier return's code. */
  readonly code?: string;
  readonly orderId?: string;
  readonly at?: string;
  readonly price?: number;
  readonly codeShare?: number;
  readonly revenue?: number;
  readonly profit?: number;
  /** An unsold unit's own status (Available, QC, Service…). */
  readonly status?: string;
}

interface SummaryRow {
  readonly key: Where | "total";
  readonly label: string;
  readonly units: number;
  readonly cost: number;
  readonly revenue?: number;
  readonly profit?: number;
}

function useWhereLabel(): (w: Where) => string {
  const { t } = useTranslation();
  return (w) =>
    w === "sold"
      ? t("inboundPnl.whereSold", "Sold")
      : w === "held"
        ? t("inboundPnl.whereHeld", "In stock")
        : w === "returned"
          ? t("inboundPnl.whereReturned", "Returned to supplier")
          : t("inboundPnl.whereLost", "Written off");
}

/** Said in words with a dot beside it (never colour alone). */
function WhereTag({
  where,
  text,
}: {
  readonly where: Where;
  /** Said instead of the status word — the summary's losses row. */
  readonly text?: string;
}) {
  const whereLabel = useWhereLabel();
  const tone: StatusTone =
    where === "sold"
      ? "success"
      : where === "held"
        ? "neutral"
        : where === "returned"
          ? "purple"
          : "error";
  return <StatusDot tone={tone}>{text ?? whereLabel(where)}</StatusDot>;
}

export function InboundProfitLossView({
  db,
  poId,
  saleLinks = false,
}: {
  readonly db: MockDb;
  readonly poId: string;
  /**
   * A sale's code links to its own page, on its P&L (2026-12-09) — on the
   * inbound's page. Off on the P&L page, where the faktur's popup keeps the
   * period and tab the owner is reading.
   */
  readonly saleLinks?: boolean;
}) {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  const whereLabel = useWhereLabel();
  const r = useMemo(() => inboundProfitLoss(db, poId), [db, poId]);
  /** The sale whose faktur is open — a sale code pressed. */
  const [saleOf, setSaleOf] = useState<string | null>(null);
  if (r === undefined) return null;
  const sale =
    saleOf === null ? undefined : db.orders.find((o) => o.id === saleOf);

  const soldRows: UnitRow[] = r.sold.map((u) => ({
    key: `sold-${u.serial}-${u.orderId}`,
    where: "sold",
    serial: u.serial,
    name: u.name,
    cost: u.cost,
    code: u.code,
    orderId: u.orderId,
    at: u.at,
    price: u.price,
    codeShare: u.codeShare,
    revenue: u.revenue,
    profit: u.revenue - u.cost,
  }));
  const units: UnitRow[] = [
    ...soldRows,
    ...r.inStock.map((u): UnitRow => ({
      key: `held-${u.serial}`,
      where: "held",
      serial: u.serial,
      name: u.name,
      cost: u.cost,
      status: u.status,
    })),
    ...r.returned.map((u): UnitRow => ({
      key: `back-${u.serial}`,
      where: "returned",
      serial: u.serial,
      name: u.name,
      cost: u.cost,
      code: u.code,
      at: u.date,
    })),
    ...r.lost.map((u): UnitRow => ({
      key: `lost-${u.serial}-${u.at}`,
      where: "lost",
      serial: u.serial,
      name: u.name,
      cost: u.amount,
      at: u.at,
    })),
  ];
  const sum = (xs: readonly UnitRow[], f: (u: UnitRow) => number) =>
    xs.reduce((n, u) => n + f(u), 0);
  const summary: SummaryRow[] = [
    {
      key: "sold",
      label: "",
      units: r.sold.length,
      cost: r.soldCost,
      revenue: r.soldRevenue,
      profit: r.soldProfit,
    },
    {
      key: "held",
      label: "",
      units: r.inStock.length,
      cost: r.inStockCost,
    },
    ...(r.returned.length > 0
      ? [
          {
            key: "returned" as const,
            label: "",
            units: r.returned.length,
            cost: sum(
              units.filter((u) => u.where === "returned"),
              (u) => u.cost,
            ),
          },
        ]
      : []),
    ...(r.lost.length > 0 || r.totalLosses !== 0
      ? [
          {
            key: "lost" as const,
            label: "",
            units: r.lost.length,
            cost: r.totalLosses,
            profit: -r.totalLosses,
          },
        ]
      : []),
    {
      key: "total",
      label: t("inboundPnl.total", "Total"),
      units: r.unitsBought,
      cost: r.totalCost,
      revenue: r.soldRevenue,
      profit: r.netProfit,
    },
  ];

  return (
    <Flex
      vertical
      gap={SPACE.lg}
      data-testid="inbound-pnl"
      style={{ lineHeight: 1.5 }}
    >
      <div data-testid="inbound-pnl-headline">
        <PnlKpiRow
          testId="inbound-pnl-kpis"
          items={[
            {
              key: "cost",
              label: t("inboundPnl.purchaseCost", "Purchase cost"),
              value: fmtRp(r.totalCost),
              note:
                r.piecesBought > 0
                  ? t(
                      "pnl.unitsAndPieces",
                      "{{units}} units · {{pieces}} pcs",
                      {
                        units: r.unitsBought,
                        pieces: r.piecesBought,
                      },
                    )
                  : t("inboundPnl.unitsCount", "{{n}} units", {
                      n: r.unitsBought,
                    }),
            },
            {
              key: "realised",
              label: t("pnl.realisedProfit", "Realised profit"),
              info: t(
                "inboundPnl.realisedInfo",
                "Profit on the units already sold, after any write-downs and write-offs.",
              ),
              value: fmtPnl(r.netProfit),
              profit: r.netProfit >= 0,
              note: t("invoicePnl.margin", "Margin {{pct}}", {
                pct: pct(r.margin),
              }),
            },
            {
              key: "projected",
              label: t("pnl.projectedProfit", "Projected profit"),
              info: t(
                "inboundPnl.projectedInfo",
                "Realised profit plus each priced unit in stock at its current selling price, less its cost.",
              ),
              value: fmtPnl(r.projectedProfit),
              profit: r.projectedProfit >= 0,
              note: t(
                "inboundPnl.projectedMargin",
                "Projected margin {{pct}}",
                {
                  pct: pct(r.projectedMargin),
                },
              ),
            },
            {
              key: "recovered",
              label: t("pnl.capitalRecovered", "Capital recovered"),
              value: pct(r.earnedBack),
              note: t("inboundPnl.recoveredOf", "{{revenue}} of {{cost}}", {
                revenue: fmtRp(r.soldRevenue),
                cost: fmtRp(r.totalCost),
              }),
            },
          ]}
        />
      </div>

      {r.unpriced.length > 0 && (
        <Alert
          type="warning"
          showIcon
          data-testid="inbound-pnl-unpriced"
          title={t(
            "inboundPnl.unpriced",
            "{{n}} units have no selling price — projection excludes them",
            { n: r.unpriced.length },
          )}
          description={r.unpriced.join(", ")}
        />
      )}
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
              {t("inboundPnl.costMissingHint", "Costed at Rp 0:")}{" "}
              {r.missingCost.join(", ")}
            </>
          }
        />
      )}
      {r.soldUnrecorded.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title={t(
            "inboundPnl.soldUnrecorded",
            "Marked as sold without a sales record — excluded from all figures:",
          )}
          description={r.soldUnrecorded.join(", ")}
        />
      )}

      {/*
       * 2026-12-08 (owner: "make this like a table, and mark which one is
       * already sold and not"): the statement became two tables — where the
       * units are now, summed, and every unit on its own row marked Sold,
       * In stock, Returned to supplier or Lost.
       */}
      <PnlTableTheme>
        <Flex vertical gap={SPACE.lg}>
          <Flex vertical gap={SPACE.sm} data-testid="inbound-pnl-summary">
            <PnlSectionHeading>
              {t("inboundPnl.where", "Inventory position")}
            </PnlSectionHeading>
            <DataTable<SummaryRow>
              size="small"
              rowKey="key"
              paginated={false}
              dataSource={summary}
              columns={withTotalRow<SummaryRow, ColumnOf<SummaryRow>>(
                [
                  {
                    title: t("inboundPnl.status", "Status"),
                    key: "where",
                    render: (_, row) =>
                      row.key === "total" ? (
                        row.label
                      ) : row.key === "lost" ? (
                        <WhereTag
                          where="lost"
                          text={t(
                            "inboundPnl.whereLosses",
                            "Write-downs & write-offs",
                          )}
                        />
                      ) : (
                        <WhereTag where={row.key} />
                      ),
                  },
                  {
                    title: t("inboundPnl.units", "Units"),
                    key: "units",
                    align: "right",
                    width: COLUMN.qty,
                    render: (_, row) => row.units,
                  },
                  {
                    title: t("pnl.cost", "Cost"),
                    key: "cost",
                    ...num,
                    render: (_, row) => fmtRp(row.cost),
                  },
                  {
                    title: t("pnl.revenue", "Revenue"),
                    key: "revenue",
                    ...num,
                    render: (_, row) =>
                      row.revenue === undefined ? dash : fmtRp(row.revenue),
                  },
                  {
                    title: t("pnl.profit", "Profit"),
                    key: "profit",
                    ...num,
                    render: (_, row) =>
                      row.profit === undefined ? dash : fmtPnl(row.profit),
                  },
                ],
                (row) => row.key === "total",
                token,
              )}
            />
          </Flex>

          <Flex vertical gap={SPACE.sm} data-testid="inbound-pnl-units">
            <ProTable<UnitRow>
              persistKey="inboundPnl.units"
              size="small"
              rowKey="key"
              dataSource={units}
              heading={
                <PnlSectionHeading
                  counts={t(
                    "inboundPnl.unitCounts",
                    "{{sold}} sold · {{held}} in stock",
                    { sold: r.sold.length, held: r.inStock.length },
                  )}
                >
                  {t("inboundPnl.unitDetails", "Unit details")}
                </PnlSectionHeading>
              }
              searchPlaceholder={t(
                "inboundPnl.searchUnits",
                "Search product, serial or invoice",
              )}
              locale={{
                emptyText: t(
                  "inboundPnl.noUnits",
                  "This inbound has no units.",
                ),
              }}
              columns={[
                {
                  title: t("inboundPnl.status", "Status"),
                  key: "where",
                  width: COLUMN.status + 16,
                  facet: true,
                  facetLabel: t("inboundPnl.status", "Status"),
                  facetValue: (u) => whereLabel(u.where),
                  sortValue: (u) => WHERE_ORDER.indexOf(u.where),
                  defaultSortOrder: "ascend",
                  render: (_, u) => (
                    <Flex vertical gap={0} align="flex-start">
                      <WhereTag where={u.where} />
                      {/* Only when it says more than "In stock" — on service, at QC. */}
                      {u.status !== undefined && u.status !== "TERSEDIA" && (
                        <Typography.Text
                          type="secondary"
                          style={{ fontSize: TYPE.sm, paddingInlineStart: 14 }}
                        >
                          {tagOf(UNIT_STATUS, u.status, t).label}
                        </Typography.Text>
                      )}
                    </Flex>
                  ),
                },
                {
                  title: t("pnl.product", "Product"),
                  key: "name",
                  searchable: true,
                  searchValue: (u) => `${u.name} ${u.serial} ${u.code ?? ""}`,
                  sortValue: (u) => u.name,
                  render: (_, u) => (
                    <Flex vertical gap={0}>
                      <Typography.Text>{u.name}</Typography.Text>
                      <Typography.Text
                        type="secondary"
                        style={{ fontFamily: "monospace", fontSize: TYPE.sm }}
                      >
                        {u.serial}
                      </Typography.Text>
                    </Flex>
                  ),
                },
                {
                  title: t("pnl.cost", "Cost"),
                  key: "cost",
                  ...num,
                  sortValue: (u) => u.cost,
                  render: (_, u) => fmtRp(u.cost),
                },
                {
                  title: t("inboundPnl.invoice", "Invoice"),
                  key: "code",
                  width: COLUMN.code,
                  render: (_, u) =>
                    u.code === undefined ? (
                      dash
                    ) : (
                      <Flex vertical gap={0} align="flex-start">
                        {u.orderId !== undefined && saleLinks ? (
                          <SaleLink
                            orderId={u.orderId}
                            code={u.code}
                            view="pnl"
                          />
                        ) : u.orderId !== undefined ? (
                          <Button
                            type="link"
                            size="small"
                            style={{ paddingInline: 0, height: "auto" }}
                            aria-label={t(
                              "inboundPnl.openSale",
                              "Open the P&L of {{code}}",
                              { code: u.code },
                            )}
                            onClick={() => setSaleOf(u.orderId!)}
                          >
                            {u.code}
                          </Button>
                        ) : (
                          <Typography.Text>{u.code}</Typography.Text>
                        )}
                        {u.at !== undefined && u.at !== "" && (
                          <Typography.Text
                            type="secondary"
                            style={{ fontSize: TYPE.sm }}
                          >
                            {fmtDate(u.at)}
                          </Typography.Text>
                        )}
                      </Flex>
                    ),
                },
                {
                  title: t("pnl.revenue", "Revenue"),
                  key: "revenue",
                  ...num,
                  sortValue: (u) => u.revenue ?? -Infinity,
                  render: (_, u) =>
                    u.revenue === undefined ? (
                      dash
                    ) : (
                      <Flex vertical gap={0} align="flex-end">
                        <Typography.Text>{fmtRp(u.revenue)}</Typography.Text>
                        {(u.codeShare ?? 0) !== 0 && (
                          <Typography.Text
                            type="secondary"
                            style={{ fontSize: TYPE.sm }}
                          >
                            {t(
                              "inboundPnl.soldForLessCode",
                              "{{price}} less {{share}} discount code",
                              {
                                price: fmtRp(u.price ?? 0),
                                share: fmtRp(u.codeShare ?? 0),
                              },
                            )}
                          </Typography.Text>
                        )}
                      </Flex>
                    ),
                },
                {
                  title: t("pnl.profit", "Profit"),
                  key: "profit",
                  ...num,
                  sortValue: (u) => u.profit ?? -Infinity,
                  render: (_, u) =>
                    u.profit === undefined ? dash : fmtPnl(u.profit),
                },
              ]}
            />
          </Flex>

          {r.counted.length > 0 && (
            <Flex vertical gap={SPACE.sm}>
              <PnlSectionHeading>
                {t("inboundPnl.countedHeading", "Counted products")}
              </PnlSectionHeading>
              <QuietNotice
                info={t(
                  "inboundPnl.countedNotAttributedHint",
                  "They are costed at the average across all purchases, so their sales cannot be traced to this inbound.",
                )}
              >
                {t(
                  "inboundPnl.countedNotAttributed",
                  "Counted products are excluded from realised and projected profit",
                )}
              </QuietNotice>
              <DataTable
                size="small"
                rowKey="poItemId"
                paginated={false}
                dataSource={[...r.counted]}
                columns={[
                  { title: t("pnl.product", "Product"), dataIndex: "name" },
                  {
                    title: t("inboundPnl.qtyPurchased", "Qty purchased"),
                    dataIndex: "qty",
                    align: "right",
                    width: COLUMN.qty,
                  },
                  {
                    title: t("inboundPnl.costEach", "Unit cost"),
                    key: "costEach",
                    ...num,
                    render: (_, c) => fmtRp(c.costEach),
                  },
                  {
                    title: t("pnl.cost", "Cost"),
                    key: "cost",
                    ...num,
                    render: (_, c) => fmtRp(c.cost),
                  },
                  {
                    title: t("inboundPnl.returnedQty", "Returned to supplier"),
                    dataIndex: "returnedQty",
                    align: "right",
                    width: COLUMN.qty,
                  },
                  {
                    title: t("inboundPnl.onHand", "On hand (all purchases)"),
                    dataIndex: "onHand",
                    align: "right",
                    width: COLUMN.qty + 40,
                  },
                  {
                    title: t("inboundPnl.averageCost", "Average cost"),
                    key: "averageCost",
                    ...num,
                    render: (_, c) => fmtRp(c.averageCost),
                  },
                ]}
              />
            </Flex>
          )}
        </Flex>
      </PnlTableTheme>

      <PnlFootnote>
        {t(
          "inboundPnl.revenueNote",
          "Unit revenue is net of its discount-code share; invoice-level charges and fees remain on each sales invoice.",
        )}
        {r.totalLosses !== 0 &&
          " " +
            t(
              "inboundPnl.lossesInTotal",
              "Total profit is after {{amount}} of write-downs and write-offs.",
              { amount: fmtRp(r.totalLosses) },
            )}
      </PnlFootnote>

      <InvoiceModal
        db={db}
        {...(sale ? { order: sale } : {})}
        open={sale !== undefined}
        initialView="pnl"
        onClose={() => setSaleOf(null)}
      />
    </Flex>
  );
}
