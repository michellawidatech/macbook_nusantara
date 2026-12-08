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
 */
import { useMemo, useState } from "react";
import { Alert, Button, Flex, Typography, theme } from "antd";
import { useTranslation } from "react-i18next";
import { EnumTag } from "./EnumTag";
import { DataTable } from "./DataTable";
import { InvoiceModal } from "./Invoice";
import {
  fmtPnl,
  PnlLineRows,
  ProfitLossWord,
  StatementRow,
  usePnlLineLabel,
} from "./PnlStatement";
import { UNIT_STATUS } from "../i18n/enumLabels.js";
import { fmtDate, fmtRp } from "../lib/format.js";
import { inboundProfitLoss } from "../lib/inboundProfit.js";
import type { MockDb } from "../mock/seed.js";
import { COLUMN, SPACE, TYPE } from "../theme/tokens";

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;

/** A figure in a table cell: right-aligned, tabular. */
const num = { align: "right" as const, width: COLUMN.money };

export function InboundProfitLossView({
  db,
  poId,
}: {
  readonly db: MockDb;
  readonly poId: string;
}) {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  const lineLabel = usePnlLineLabel();
  const r = useMemo(() => inboundProfitLoss(db, poId), [db, poId]);
  /** The sale whose faktur is open — a sale code pressed. */
  const [saleOf, setSaleOf] = useState<string | null>(null);
  if (r === undefined) return null;
  const sale =
    saleOf === null ? undefined : db.orders.find((o) => o.id === saleOf);

  const border = token.colorBorderSecondary;
  const profit = r.netProfit >= 0;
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
            t("inboundPnl.title", "Profit & loss of this inbound"),
            r.code,
            r.supplier,
            fmtDate(r.date),
          ]
            .filter(Boolean)
            .join(" · ")}
        </Typography.Text>
        <Typography.Text strong style={{ fontSize: TYPE.md }}>
          {t("inboundPnl.netProfit", "Net realised profit")}
        </Typography.Text>
        <Flex align="baseline" gap={SPACE.md} wrap>
          <span
            style={{
              fontSize: 28,
              fontWeight: 600,
              lineHeight: 1.25,
              fontVariantNumeric: "tabular-nums",
              color: token.colorText,
            }}
          >
            {fmtPnl(r.netProfit)}
          </span>
          <ProfitLossWord profit={profit} />
          <Typography.Text style={{ fontVariantNumeric: "tabular-nums" }}>
            {t("invoicePnl.margin", "Margin {{pct}}", { pct: pct(r.margin) })}
          </Typography.Text>
          <Typography.Text style={{ fontVariantNumeric: "tabular-nums" }}>
            {t("inboundPnl.earnedBack", "Earned back {{pct}} of its cost", {
              pct: pct(r.earnedBack),
            })}
          </Typography.Text>
        </Flex>
        <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
          {t(
            "inboundPnl.counts",
            "{{bought}} units bought · {{sold}} sold · {{held}} in stock · {{returned}} returned to supplier · {{lost}} lost",
            {
              bought: r.unitsBought,
              sold: r.sold.length,
              held: r.inStock.length,
              returned: r.returned.length,
              lost: r.lost.length,
            },
          )}
        </Typography.Text>
      </Flex>

      {r.missingCost.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title={t(
            "invoicePnl.costMissing",
            "Cost missing — profit overstated",
          )}
          description={
            <>
              {t(
                "inboundPnl.costMissingHint",
                "These units have no purchase cost recorded, so their cost is counted as Rp 0:",
              )}{" "}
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
            "Marked sold with no sale on record — left out of every figure:",
          )}
          description={r.soldUnrecorded.join(", ")}
        />
      )}

      <div
        role="table"
        aria-label={t("inboundPnl.title", "Profit & loss of this inbound")}
        style={{ maxWidth: 720 }}
      >
        <StatementRow
          row={{ kind: "heading", label: t("inboundPnl.purchase", "Purchase") }}
          border={border}
        />
        <PnlLineRows
          lines={r.purchase}
          label={lineLabel}
          border={border}
          keep={["inboundBuy"]}
        />
        <StatementRow
          row={{
            kind: "total",
            label: t("inboundPnl.totalCost", "Total cost"),
            amount: r.totalCost,
          }}
          border={border}
        />
        <StatementRow
          row={{ kind: "heading", label: t("inboundPnl.sold", "Sold") }}
          border={border}
        />
        <PnlLineRows
          lines={r.sales}
          label={lineLabel}
          border={border}
          keep={["inboundRevenue", "cogsSold"]}
        />
        <StatementRow
          row={{
            kind: "grand",
            label: t("inboundPnl.soldProfit", "Profit on units sold"),
            amount: r.soldProfit,
          }}
          border={border}
        />
        <StatementRow
          row={{
            kind: "heading",
            label: t("inboundPnl.losses", "Written down & lost"),
          }}
          border={border}
        />
        <PnlLineRows
          lines={r.losses}
          label={lineLabel}
          border={border}
          keep={["writeDown"]}
        />
        <StatementRow
          row={{
            kind: "total",
            label: t("inboundPnl.totalLosses", "Total written down & lost"),
            amount: r.totalLosses,
          }}
          border={border}
        />
        <StatementRow
          row={{
            kind: "grand",
            label: t("inboundPnl.netProfit", "Net realised profit"),
            amount: r.netProfit,
          }}
          border={border}
        />
      </div>
      <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
        {t(
          "inboundPnl.revenueNote",
          "A unit's revenue is its price on the sale less its share of the sale's discount code. A sale's delivery charges, marketplace fees and other costs stay on that sale's own P&L — they are not split per unit. Sales are counted to date.",
        )}
      </Typography.Text>

      {heading(t("inboundPnl.soldUnits", "Units sold"))}
      <DataTable
        size="small"
        rowKey="serial"
        paginated={false}
        dataSource={[...r.sold]}
        locale={{
          emptyText: t("inboundPnl.noSales", "No sales from this inbound yet."),
        }}
        columns={[
          // 2026-12-08: seven columns, so the profit stays on a 1512px
          // screen — the serial under the product, the date under the sale,
          // and the discount-code share under the revenue it came off.
          {
            title: t("pnl.product", "Product"),
            key: "name",
            render: (_, s) => (
              <Flex vertical gap={0}>
                <Typography.Text>{s.name}</Typography.Text>
                <Typography.Text
                  type="secondary"
                  style={{ fontFamily: "monospace", fontSize: TYPE.sm }}
                >
                  {s.serial}
                </Typography.Text>
              </Flex>
            ),
          },
          {
            title: t("inboundPnl.sale", "Sale"),
            key: "code",
            width: COLUMN.code,
            render: (_, s) => (
              <Flex vertical gap={0} align="flex-start">
                <Button
                  type="link"
                  size="small"
                  style={{ paddingInline: 0 }}
                  aria-label={t(
                    "inboundPnl.openSale",
                    "Open the P&L of {{code}}",
                    {
                      code: s.code,
                    },
                  )}
                  onClick={() => setSaleOf(s.orderId)}
                >
                  {s.code}
                </Button>
                <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
                  {fmtDate(s.at)}
                </Typography.Text>
              </Flex>
            ),
          },
          {
            title: t("pnl.revenue", "Revenue"),
            key: "revenue",
            ...num,
            render: (_, s) => (
              <Flex vertical gap={0} align="flex-end">
                <Typography.Text>{fmtRp(s.revenue)}</Typography.Text>
                {s.codeShare !== 0 && (
                  <Typography.Text
                    type="secondary"
                    style={{ fontSize: TYPE.sm }}
                  >
                    {t(
                      "inboundPnl.soldForLessCode",
                      "{{price}} less {{share}} code",
                      { price: fmtRp(s.price), share: fmtRp(s.codeShare) },
                    )}
                  </Typography.Text>
                )}
              </Flex>
            ),
          },
          {
            title: t("pnl.cost", "Cost"),
            key: "cost",
            ...num,
            render: (_, s) => fmtRp(s.cost),
          },
          {
            title: t("pnl.profit", "Profit"),
            key: "profit",
            ...num,
            render: (_, s) => <strong>{fmtPnl(s.profit)}</strong>,
          },
        ]}
      />

      {heading(
        r.inStock.length > 0
          ? t("inboundPnl.inStockTotal", "In stock · {{cost}} at cost", {
              cost: fmtRp(r.inStockCost),
            })
          : t("inboundPnl.inStock", "In stock"),
      )}
      <DataTable
        size="small"
        rowKey="serial"
        paginated={false}
        dataSource={[...r.inStock]}
        locale={{
          emptyText: t(
            "inboundPnl.noneInStock",
            "Nothing from this inbound is left in stock.",
          ),
        }}
        columns={[
          {
            title: t("inboundPnl.serial", "Serial"),
            dataIndex: "serial",
            width: COLUMN.serial,
          },
          { title: t("pnl.product", "Product"), dataIndex: "name" },
          {
            title: t("inboundPnl.status", "Status"),
            key: "status",
            width: COLUMN.status,
            render: (_, u) => <EnumTag map={UNIT_STATUS} value={u.status} />,
          },
          {
            title: t("inboundPnl.costNow", "Cost now"),
            key: "cost",
            ...num,
            render: (_, u) => fmtRp(u.cost),
          },
        ]}
      />

      {r.returned.length > 0 && (
        <>
          {heading(t("inboundPnl.returned", "Returned to supplier"))}
          <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
            {t(
              "inboundPnl.returnedNote",
              "Credited back against the invoice — not a profit or a loss here.",
            )}
          </Typography.Text>
          <DataTable
            size="small"
            rowKey="serial"
            paginated={false}
            dataSource={[...r.returned]}
            columns={[
              {
                title: t("inboundPnl.serial", "Serial"),
                dataIndex: "serial",
                width: COLUMN.serial,
              },
              { title: t("pnl.product", "Product"), dataIndex: "name" },
              {
                title: t("inboundPnl.returnCode", "Return"),
                dataIndex: "code",
                width: COLUMN.code,
              },
              {
                title: t("pnl.date", "Date"),
                key: "date",
                width: COLUMN.date,
                render: (_, u) => (u.date ? fmtDate(u.date) : ""),
              },
              {
                title: t("pnl.cost", "Cost"),
                key: "cost",
                ...num,
                render: (_, u) => fmtRp(u.cost),
              },
              {
                title: t("inboundPnl.credit", "Credit"),
                key: "credit",
                ...num,
                render: (_, u) => fmtRp(u.credit),
              },
            ]}
          />
        </>
      )}

      {r.counted.length > 0 && (
        <>
          {heading(t("inboundPnl.countedHeading", "Counted products"))}
          <Alert
            type="info"
            showIcon
            title={t(
              "inboundPnl.countedNotAttributed",
              "Counted products are not in the realised profit",
            )}
            description={t(
              "inboundPnl.countedNotAttributedHint",
              "Their stock is costed by average across every purchase, and a sale does not record which purchase its pieces came from — so their sales cannot be traced to this inbound. Shown here: what was bought, and what is on hand now across all purchases at the average cost.",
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
                title: t("inboundPnl.bought", "Bought"),
                dataIndex: "qty",
                align: "right",
                width: COLUMN.qty,
              },
              {
                title: t("inboundPnl.costEach", "Cost each"),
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
                title: t("inboundPnl.returnedQty", "Back to supplier"),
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
