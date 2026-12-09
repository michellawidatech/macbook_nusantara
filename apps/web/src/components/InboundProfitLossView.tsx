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
 */
import { useMemo, useState } from "react";
import { Alert, Button, Flex, Tag, Typography } from "antd";
import {
  CheckCircleOutlined,
  InboxOutlined,
  RollbackOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import { useTranslation } from "react-i18next";
import { EnumTag } from "./EnumTag";
import { DataTable } from "./DataTable";
import { ProTable } from "./ProTable";
import { InvoiceModal } from "./Invoice";
import { SaleLink } from "./SaleLink";
import { fmtPnl, PnlKpiRow } from "./PnlStatement";
import { UNIT_STATUS } from "../i18n/enumLabels.js";
import { fmtDate, fmtRp } from "../lib/format.js";
import { inboundProfitLoss } from "../lib/inboundProfit.js";
import type { MockDb } from "../mock/seed.js";
import { COLUMN, SPACE, TYPE } from "../theme/tokens";

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;

/** A figure in a table cell: right-aligned, tabular. */
const num = { align: "right" as const, width: COLUMN.money };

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

/** Said in words and with an icon as well as colour (never colour alone). */
function WhereTag({
  where,
  text,
}: {
  readonly where: Where;
  /** Said instead of the status word — the summary's losses row. */
  readonly text?: string;
}) {
  const whereLabel = useWhereLabel();
  const label = text ?? whereLabel(where);
  const [color, icon] =
    where === "sold"
      ? ["success", <CheckCircleOutlined key="i" />]
      : where === "held"
        ? ["processing", <InboxOutlined key="i" />]
        : where === "returned"
          ? ["purple", <RollbackOutlined key="i" />]
          : ["error", <WarningOutlined key="i" />];
  return (
    <Tag color={color} icon={icon} style={{ marginInlineEnd: 0 }}>
      {label}
    </Tag>
  );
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

  const heading = (text: string) => (
    <Typography.Title level={5} style={{ margin: 0 }}>
      {text}
    </Typography.Title>
  );

  return (
    <Flex
      vertical
      gap={SPACE.md}
      data-testid="inbound-pnl"
      style={{ lineHeight: 1.5 }}
    >
      <Flex vertical gap={SPACE.xs} data-testid="inbound-pnl-headline">
        <Typography.Text type="secondary">
          {[
            t("inboundPnl.title", "Inbound P&L"),
            r.code,
            r.supplier,
            fmtDate(r.date),
          ]
            .filter(Boolean)
            .join(" · ")}
        </Typography.Text>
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
              value: fmtPnl(r.netProfit),
              profit: r.netProfit >= 0,
              note: t("invoicePnl.margin", "Margin {{pct}}", {
                pct: pct(r.margin),
              }),
            },
            {
              key: "projected",
              label: t("pnl.projectedProfit", "Projected profit"),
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
        <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
          {t(
            "inboundPnl.counts",
            "{{bought}} units purchased · {{sold}} sold · {{held}} in stock · {{returned}} returned to supplier · {{lost}} written off",
            {
              bought: r.unitsBought,
              sold: r.sold.length,
              held: r.inStock.length,
              returned: r.returned.length,
              lost: r.lost.length,
            },
          )}
        </Typography.Text>
        <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
          {t(
            "inboundPnl.projectionNote",
            "Projected profit values units in stock at their current selling price.",
          )}
        </Typography.Text>
      </Flex>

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
      <div data-testid="inbound-pnl-summary">
        <DataTable
          size="small"
          rowKey="key"
          paginated={false}
          dataSource={summary}
          rowClassName={(row) => (row.key === "total" ? "pnl-total-row" : "")}
          columns={[
            {
              title: t("inboundPnl.where", "Inventory position"),
              key: "where",
              render: (_, row) =>
                row.key === "total" ? (
                  <strong>{row.label}</strong>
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
              render: (_, row) => (
                <span style={{ fontVariantNumeric: "tabular-nums" }}>
                  {row.key === "total" ? (
                    <strong>{row.units}</strong>
                  ) : (
                    row.units
                  )}
                </span>
              ),
            },
            {
              title: t("pnl.cost", "Cost"),
              key: "cost",
              ...num,
              render: (_, row) =>
                row.key === "total" ? (
                  <strong>{fmtRp(row.cost)}</strong>
                ) : (
                  fmtRp(row.cost)
                ),
            },
            {
              title: t("pnl.revenue", "Revenue"),
              key: "revenue",
              ...num,
              render: (_, row) =>
                row.revenue === undefined ? (
                  <Typography.Text type="secondary">—</Typography.Text>
                ) : row.key === "total" ? (
                  <strong>{fmtRp(row.revenue)}</strong>
                ) : (
                  fmtRp(row.revenue)
                ),
            },
            {
              title: t("pnl.profit", "Profit"),
              key: "profit",
              ...num,
              render: (_, row) =>
                row.profit === undefined ? (
                  <Typography.Text type="secondary">—</Typography.Text>
                ) : (
                  <strong>{fmtPnl(row.profit)}</strong>
                ),
            },
          ]}
        />
      </div>
      <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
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
      </Typography.Text>

      {heading(
        t(
          "inboundPnl.allUnits",
          "Unit details · {{sold}} sold, {{held}} in stock",
          {
            sold: r.sold.length,
            held: r.inStock.length,
          },
        ),
      )}
      <div data-testid="inbound-pnl-units">
        <ProTable<UnitRow>
          persistKey="inboundPnl.units"
          rowKey="key"
          dataSource={units}
          searchPlaceholder={t(
            "inboundPnl.searchUnits",
            "Search product, serial or invoice",
          )}
          locale={{
            emptyText: t("inboundPnl.noUnits", "This inbound has no units."),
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
                <Flex vertical gap={2} align="flex-start">
                  <WhereTag where={u.where} />
                  {/* Only when it says more than "In stock" — on service, at QC. */}
                  {u.status !== undefined && u.status !== "TERSEDIA" && (
                    <EnumTag map={UNIT_STATUS} value={u.status} />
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
              title: t("inboundPnl.saleOrReturn", "Sales invoice / return"),
              key: "code",
              width: COLUMN.code,
              render: (_, u) =>
                u.code === undefined ? (
                  <Typography.Text type="secondary">—</Typography.Text>
                ) : (
                  <Flex vertical gap={0} align="flex-start">
                    {u.orderId !== undefined && saleLinks ? (
                      <SaleLink orderId={u.orderId} code={u.code} view="pnl" />
                    ) : u.orderId !== undefined ? (
                      <Button
                        type="link"
                        size="small"
                        style={{ paddingInline: 0 }}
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
                  <Typography.Text type="secondary">—</Typography.Text>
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
                u.profit === undefined ? (
                  <Typography.Text type="secondary">—</Typography.Text>
                ) : (
                  <strong>{fmtPnl(u.profit)}</strong>
                ),
            },
          ]}
        />
      </div>

      {r.counted.length > 0 && (
        <>
          {heading(t("inboundPnl.countedHeading", "Counted products"))}
          <Alert
            type="info"
            showIcon
            title={t(
              "inboundPnl.countedNotAttributed",
              "Counted products are excluded from realised and projected profit",
            )}
            description={t(
              "inboundPnl.countedNotAttributedHint",
              "They are costed at the average across all purchases, so their sales cannot be traced to this inbound.",
            )}
          />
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
        </>
      )}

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
