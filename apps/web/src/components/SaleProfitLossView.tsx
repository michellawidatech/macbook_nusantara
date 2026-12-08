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
 * same `StatementRow`, brackets round what is taken off), with one headline
 * above it: net profit and the margin, said in words as well as by sign —
 * "Profit"/"Loss" — so it never rests on colour alone.
 */
import { useId, useState } from "react";
import { Alert, Flex, Typography, theme } from "antd";
import { FallOutlined, RiseOutlined } from "@ant-design/icons";
import { useTranslation } from "react-i18next";
import { fmtDate } from "../lib/format.js";
import {
  saleProfitLoss,
  type PnlItem,
  type PnlLine,
} from "../lib/profitLoss.js";
import type { MockDb, Order } from "../mock/seed.js";
import { SPACE, TYPE } from "../theme/tokens";
import {
  fmtPnl,
  StatementRow,
  usePnlLineLabel,
  type PnlRow,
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
  const ids = useId();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const r = saleProfitLoss(db, order.id);
  if (r === undefined) return null;

  const toggle = (key: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  // A sale's statement is short: a line with nothing on it is left out,
  // except the two every sale has.
  const shown = (ls: readonly PnlLine[]) =>
    ls.filter(
      (l) => l.amount !== 0 || l.key === "sales" || l.key === "cogsSold",
    );
  const line = (l: PnlLine): PnlRow => ({
    kind: "line",
    key: l.key,
    label: lineLabel(l.key),
    amount: l.amount,
    items: l.items,
  });
  const border = token.colorBorderSecondary;
  const profit = r.netProfit >= 0;
  const margin = `${(r.margin * 100).toFixed(1)}%`;

  const lineRows = (ls: readonly PnlLine[]) =>
    shown(ls).map((l) => {
      const row = line(l);
      const listId = `${ids}-${l.key}`;
      const expanded = open.has(l.key);
      const canOpen = l.items.length > 0;
      return (
        <div key={l.key}>
          <StatementRow
            row={row}
            border={border}
            {...(canOpen
              ? {
                  expanded,
                  onToggle: () => toggle(l.key),
                  controls: listId,
                }
              : {})}
          />
          {canOpen && expanded && <ItemList id={listId} items={l.items} />}
        </div>
      );
    });

  return (
    <Flex
      vertical
      gap={SPACE.md}
      data-testid="sale-pnl"
      style={{ maxWidth: 720, marginInline: "auto", lineHeight: 1.5 }}
    >
      <Flex vertical gap={SPACE.xs} data-testid="sale-pnl-headline">
        <Typography.Text type="secondary">
          {`${t("invoicePnl.title", "Profit & loss of this sale")} · ${
            r.code
          } · ${fmtDate(r.at)}`}
        </Typography.Text>
        <Typography.Text strong style={{ fontSize: TYPE.md }}>
          {t("pnl.netProfit", "Net profit")}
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
          <span
            style={{
              fontWeight: 600,
              // The darker shade of each: legible on the modal's surface,
              // and the word and the arrow say it without the colour.
              color: profit
                ? token.colorSuccessTextActive
                : token.colorErrorTextActive,
            }}
          >
            {profit ? <RiseOutlined /> : <FallOutlined />}{" "}
            {profit
              ? t("invoicePnl.profit", "Profit")
              : t("invoicePnl.loss", "Loss")}
          </span>
          <Typography.Text style={{ fontVariantNumeric: "tabular-nums" }}>
            {t("invoicePnl.margin", "Margin {{pct}}", { pct: margin })}
          </Typography.Text>
        </Flex>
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
                "invoicePnl.costMissingHint",
                "These pieces have no cost recorded, so their cost is counted as Rp 0:",
              )}{" "}
              {r.missingCost.map((i) => i.description).join(", ")}
            </>
          }
        />
      )}
      {r.feesPending && (
        <Alert
          type="info"
          showIcon
          title={t(
            "invoicePnl.feesPending",
            "The marketplace's fees are not in yet",
          )}
          description={t(
            "invoicePnl.feesPendingHint",
            "Its payout has not been uploaded, so what the marketplace keeps is not taken off. Net profit will come down once it is.",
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
                  "This sale was returned — the returns below take it back.",
                )
              : t(
                  "invoicePnl.partlyReturned",
                  "Part of this sale was returned — the returns below take that part back.",
                )
          }
        />
      )}

      <div
        role="table"
        aria-label={t("invoicePnl.title", "Profit & loss of this sale")}
      >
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
          row={{ kind: "heading", label: t("pnl.cogs", "Cost of goods sold") }}
          border={border}
        />
        {lineRows(r.cogs)}
        <StatementRow
          row={{
            kind: "total",
            label: t("pnl.totalCogs", "Total cost of goods sold"),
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
            label: t("invoicePnl.costs", "Costs of this sale"),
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
              "No fee or expense is recorded against this sale.",
            )}
          </Typography.Paragraph>
        ) : (
          lineRows(r.costs)
        )}
        <StatementRow
          row={{
            kind: "total",
            label: t("invoicePnl.totalCosts", "Total costs of this sale"),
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

/** What a line was added up from, under it: each piece or fee and its amount. */
function ItemList({
  id,
  items,
}: {
  readonly id: string;
  readonly items: readonly PnlItem[];
}) {
  return (
    <ul
      id={id}
      style={{
        listStyle: "none",
        margin: 0,
        padding: `0 ${SPACE.sm}px ${SPACE.xs}px`,
        paddingLeft: SPACE.sm + SPACE.md * 2,
        fontSize: TYPE.sm,
        lineHeight: 1.5,
      }}
    >
      {items.map((i, n) => (
        <li
          key={`${i.ref}-${i.description}-${n}`}
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 180px",
            gap: SPACE.sm,
            paddingBlock: 2,
          }}
        >
          <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
            {i.description || i.ref}
          </Typography.Text>
          <span
            style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}
          >
            {fmtPnl(i.amount)}
          </span>
        </li>
      ))}
    </ul>
  );
}
