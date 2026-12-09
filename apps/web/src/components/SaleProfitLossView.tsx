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
 * Laid out like the Statement on Financial & Report → Profit & Loss (the
 * same `StatementRow`, brackets round what is taken off).
 *
 * ## Made and making (owner ask 2026-12-09)
 *
 * *"The P&L should show, per invoice: what they buy, how much they are
 * making, and how much they have made."* The single net-profit headline
 * became a KPI row (`PnlKpiRow`): **Sale value** (revenue after returns),
 * **Realised profit** (made: net profit less what is still outstanding —
 * `SaleProfitLoss.realisedProfit`), **Projected profit** (making: the net
 * profit once the sale is paid) and **Outstanding**, with "Collected Rp X of
 * Rp Y" under it while the bill is open. Profit figures say Profit/Loss in
 * words and by sign. Copy reworded to standard finance terms the same day.
 *
 * Collected counts money a marketplace holds for the sale; the Realised
 * profit and Outstanding cards say how much of it (owner 2026-12-09:
 * *"Collected, but give note still in Shopee balance"* — `useMarketplaceNotes`).
 */
import { Alert, Flex, Typography, theme } from "antd";
import { useTranslation } from "react-i18next";
import { fmtDate, fmtRp } from "../lib/format.js";
import { saleProfitLoss, type PnlLine } from "../lib/profitLoss.js";
import type { MockDb, Order } from "../mock/seed.js";
import { SPACE, TYPE } from "../theme/tokens";
import {
  fmtPnl,
  PnlKpiRow,
  PnlLineRows,
  StatementRow,
  useMarketplaceNotes,
  usePnlLineLabel,
} from "./PnlStatement";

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

  const border = token.colorBorderSecondary;
  const paid = r.outstanding <= 0;
  const margin = `${(r.margin * 100).toFixed(1)}%`;

  // A sale's statement is short: a line with nothing on it is left out,
  // except the two every sale has. Each line opens to what it was added up
  // from (components/PnlStatement).
  const lineRows = (ls: readonly PnlLine[]) => (
    <PnlLineRows
      lines={ls}
      label={lineLabel}
      border={border}
      keep={["sales", "cogsSold"]}
    />
  );

  return (
    <Flex
      vertical
      gap={SPACE.md}
      data-testid="sale-pnl"
      style={{ maxWidth: 720, marginInline: "auto", lineHeight: 1.5 }}
    >
      <Flex vertical gap={SPACE.sm} data-testid="sale-pnl-headline">
        <Typography.Text type="secondary">
          {`${t("invoicePnl.title", "Sales invoice P&L")} · ${
            r.code
          } · ${fmtDate(r.at)}`}
        </Typography.Text>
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
              value: fmtPnl(r.realisedProfit),
              profit: r.realisedProfit >= 0,
              note: paid
                ? t("invoicePnl.fullyCollected", "Fully collected")
                : t(
                    "invoicePnl.collectedOf",
                    "Collected {{paid}} of {{bill}}",
                    {
                      paid: fmtRp(r.collected),
                      bill: fmtRp(r.bill),
                    },
                  ),
              more: held,
            },
            {
              key: "projected",
              label: t("pnl.projectedProfit", "Projected profit"),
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
                : t(
                    "invoicePnl.collectedOf",
                    "Collected {{paid}} of {{bill}}",
                    {
                      paid: fmtRp(r.collected),
                      bill: fmtRp(r.bill),
                    },
                  ),
              more: held,
            },
          ]}
        />
        {!paid && (
          <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
            {t(
              "invoicePnl.realisedNote",
              "Realised profit reflects payments collected; it equals projected profit once the invoice is paid in full.",
            )}
          </Typography.Text>
        )}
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
        <Alert
          type="info"
          showIcon
          title={t("invoicePnl.feesPending", "Marketplace fees pending")}
          description={t(
            "invoicePnl.feesPendingHint",
            "Net profit will decrease once the payout report is uploaded.",
          )}
        />
      )}
      {r.returned !== "COMPLETED" && (
        <Alert
          type="info"
          showIcon
          title={
            r.returned === "RETURNED"
              ? t(
                  "invoicePnl.returned",
                  "This invoice was fully returned; the return lines reverse it.",
                )
              : t(
                  "invoicePnl.partlyReturned",
                  "This invoice was partly returned; the return lines reverse that portion.",
                )
          }
        />
      )}

      <div role="table" aria-label={t("invoicePnl.title", "Sales invoice P&L")}>
        <StatementRow
          row={{ kind: "heading", label: t("pnl.revenue", "Revenue") }}
          border={border}
        />
        {lineRows(r.revenue)}
        <StatementRow
          row={{
            kind: "total",
            label: t("pnl.totalRevenue", "Total revenue"),
            amount: r.totalRevenue,
          }}
          border={border}
        />
        <StatementRow
          row={{
            kind: "heading",
            label: t("invoicePnl.cogs", "Cost of goods sold"),
          }}
          border={border}
        />
        {lineRows(r.cogs)}
        <StatementRow
          row={{
            kind: "total",
            label: t("invoicePnl.totalCogs", "Total cost of goods sold"),
            amount: r.totalCogs,
          }}
          border={border}
        />
        <StatementRow
          row={{
            kind: "grand",
            label: t("pnl.grossProfit", "Gross profit"),
            amount: r.grossProfit,
          }}
          border={border}
        />
        <StatementRow
          row={{
            kind: "heading",
            label: t("invoicePnl.costs", "Selling costs"),
          }}
          border={border}
        />
        {r.costs.length === 0 ? (
          <Typography.Paragraph
            type="secondary"
            style={{
              margin: 0,
              padding: `${SPACE.xs}px ${SPACE.sm}px`,
              paddingLeft: SPACE.sm + SPACE.md,
            }}
          >
            {t(
              "invoicePnl.noCosts",
              "No selling costs recorded for this invoice.",
            )}
          </Typography.Paragraph>
        ) : (
          lineRows(r.costs)
        )}
        <StatementRow
          row={{
            kind: "total",
            label: t("invoicePnl.totalCosts", "Total selling costs"),
            amount: r.totalCosts,
          }}
          border={border}
        />
        <StatementRow
          row={{
            kind: "grand",
            label: t("pnl.netProfit", "Net profit"),
            amount: r.netProfit,
          }}
          border={border}
        />
      </div>
    </Flex>
  );
}
