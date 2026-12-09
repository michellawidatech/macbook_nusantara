/**
 * The pieces a Profit & Loss statement is drawn with — shared by the period
 * report (`routes/finance/ProfitLossPage`) and one sale's own statement on
 * its faktur (`SaleProfitLossView`, owner ask 2026-12-08), so the two read
 * alike: the same line names, the same brackets round what is taken off,
 * the same row.
 *
 * Lifted out of ProfitLossPage the same day rather than imported from it:
 * the page opens the faktur (`InvoiceModal`), and the faktur importing the
 * page back would be a cycle.
 */
import { useId, useState, type CSSProperties, type ReactNode } from "react";
import { Button, Typography, theme } from "antd";
import {
  DownOutlined,
  FallOutlined,
  RightOutlined,
  RiseOutlined,
} from "@ant-design/icons";
import { useTranslation } from "react-i18next";
import { labelOf, ORDER_SOURCE } from "../i18n/enumLabels.js";
import { fmtRp } from "../lib/format.js";
import type { SaleMarketplaceMoney } from "../lib/marketplacePot.js";
import type { PnlItem, PnlLine } from "../lib/profitLoss.js";
import { SPACE, TYPE } from "../theme/tokens";

/** What is taken off prints in brackets, as on Olsera's report. */
export const fmtPnl = (n: number): string =>
  n < 0 ? `(${fmtRp(-n)})` : fmtRp(Math.abs(n));

/** One printed row of the statement — on screen and in the export alike. */
export interface PnlRow {
  readonly kind: "heading" | "line" | "total" | "grand";
  readonly key?: string;
  readonly label: string;
  readonly amount?: number;
  readonly items?: readonly PnlItem[];
}

/** A line's name, as literal `t()` calls — the i18n test reads them. */
export function usePnlLineLabel(): (key: string) => string {
  const { t } = useTranslation();
  return (key) => {
    switch (key) {
      case "sales":
        return t("pnl.sales", "Sales");
      case "outsideSales":
        return t("pnl.outsideSales", "Sales recorded outside the app");
      case "charges":
        return t("pnl.charges", "Delivery & extra charges");
      case "discounts":
        return t("pnl.discounts", "Sales discounts");
      case "returns":
        return t("pnl.returns", "Sales returns");
      case "cogsSold":
        return t("pnl.cogsSold", "Cost of units sold");
      case "cogsReturned":
        return t("pnl.cogsReturned", "Cost of units returned to stock");
      case "OPERATIONAL":
        return t("pnl.operational", "Operational");
      case "PAYROLL":
        return t("pnl.payroll", "Payroll");
      case "MARKETING":
        return t("pnl.marketing", "Marketing & advertisement");
      case "RENT":
        return t("pnl.rent", "Rent and facilities");
      case "PROFESSIONAL":
        return t("pnl.professional", "Professional services");
      case "SOFTWARE":
        return t("pnl.software", "Software & technology");
      case "BIAYA_ADMIN":
        return t("pnl.bankFees", "Bank & marketplace fees");
      case "ONGKIR":
        return t("pnl.shipping", "Shipping / ongkir");
      case "interestIn":
        return t("pnl.interestIn", "Interest received");
      case "mismatchIn":
        return t("pnl.mismatchIn", "Balance above the books");
      case "dpForfeited":
        return t("pnl.dpForfeited", "DP hangus (kept DPs)");
      case "interestOut":
        return t("pnl.interestOut", "Interest and bank charges");
      case "mismatchOut":
        return t("pnl.mismatchOut", "Balance short of the books");
      case "compensation":
        return t("pnl.compensation", "Customer compensation");
      case "stockAdjust":
        return t("pnl.stockAdjust", "Stock adjustments");
      case "writeDown":
        return t("pnl.writeDown", "Unit value write-downs");
      // One purchase invoice's P&L (2026-12-08).
      case "inboundBuy":
        return t("inboundPnl.buy", "Units bought");
      case "inboundShipping":
        return t("inboundPnl.shipping", "Shipping & tax share");
      case "inboundRepairs":
        return t("inboundPnl.repairs", "Repairs");
      case "inboundCounted":
        return t("inboundPnl.counted", "Counted products bought");
      case "inboundRevenue":
        return t("inboundPnl.revenue", "Revenue of units sold");
      case "inboundLost":
        return t("inboundPnl.lost", "Units lost");
      default:
        return key;
    }
  };
}

/**
 * One row of a statement. A line may be PICKED (the period report lists its
 * transactions beside the statement) or OPENED (one sale's statement lists
 * what the line was added up from under it): `onPick` makes the row the
 * control; `onToggle` puts a real button in its label cell carrying
 * `aria-expanded`, so the list is reachable by keyboard and named for a
 * screen reader — never hover-only.
 */
export function StatementRow({
  row,
  border,
  selected = false,
  selectedBg,
  onPick,
  expanded,
  onToggle,
  controls,
}: {
  readonly row: PnlRow;
  readonly border: string;
  readonly selected?: boolean;
  readonly selectedBg?: string;
  readonly onPick?: () => void;
  /** With `onToggle`: whether the line's items are showing. */
  readonly expanded?: boolean;
  readonly onToggle?: () => void;
  /** The id of the element `onToggle` shows and hides. */
  readonly controls?: string;
}) {
  const strong = row.kind !== "line";
  const cell = (child: ReactNode, style?: CSSProperties) => (
    <div role="cell" style={style}>
      {child}
    </div>
  );
  const label =
    onToggle === undefined ? (
      row.label
    ) : (
      <Button
        type="text"
        size="small"
        aria-expanded={expanded === true}
        {...(controls === undefined ? {} : { "aria-controls": controls })}
        icon={expanded ? <DownOutlined /> : <RightOutlined />}
        onClick={onToggle}
        style={{
          height: "auto",
          paddingInline: SPACE.xs,
          marginInlineStart: -SPACE.xs,
          fontWeight: "inherit",
          textAlign: "left",
          whiteSpace: "normal",
        }}
      >
        {row.label}
      </Button>
    );
  return (
    <div
      role="row"
      tabIndex={onPick ? 0 : undefined}
      aria-selected={onPick ? selected : undefined}
      onClick={onPick}
      onKeyDown={
        onPick
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onPick();
              }
            }
          : undefined
      }
      style={{
        display: "grid",
        gridTemplateColumns: "1fr 180px",
        gap: SPACE.sm,
        alignItems: "center",
        padding: "6px 8px",
        borderRadius: 6,
        lineHeight: 1.5,
        cursor: onPick ? "pointer" : undefined,
        background: selected ? selectedBg : undefined,
        fontWeight: strong ? 600 : 400,
        marginTop: row.kind === "heading" ? SPACE.sm : 0,
        borderTop:
          row.kind === "total" || row.kind === "grand"
            ? `1px solid ${border}`
            : undefined,
        borderBottom: row.kind === "grand" ? `3px double ${border}` : undefined,
      }}
    >
      {cell(label, { paddingLeft: row.kind === "line" ? SPACE.md : 0 })}
      {cell(row.amount === undefined ? "" : fmtPnl(row.amount), {
        textAlign: "right",
        fontVariantNumeric: "tabular-nums",
      })}
    </div>
  );
}

/**
 * "Profit" or "Loss", with an arrow, in the darker shade of each — said in
 * words and by sign as well as by colour, so it never rests on colour alone.
 * The faktur's P&L and an inbound's P&L headline with it.
 */
export function ProfitLossWord({ profit }: { readonly profit: boolean }) {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  return (
    <span
      style={{
        fontWeight: 600,
        // The darker shade of each: legible on the modal's surface, and the
        // word and the arrow say it without the colour.
        color: profit
          ? token.colorSuccessTextActive
          : token.colorErrorTextActive,
      }}
    >
      {profit ? <RiseOutlined /> : <FallOutlined />}{" "}
      {profit ? t("invoicePnl.profit", "Profit") : t("invoicePnl.loss", "Loss")}
    </span>
  );
}

/**
 * A statement's lines that OPEN to what they were added up from: each line
 * with items is a real button (`aria-expanded`, `aria-controls`), its list
 * under it. `keep` names the lines shown even at zero; the rest are left out
 * when nothing is on them.
 */
export function PnlLineRows({
  lines,
  label,
  border,
  keep = [],
}: {
  readonly lines: readonly PnlLine[];
  readonly label: (key: string) => string;
  readonly border: string;
  readonly keep?: readonly string[];
}) {
  const ids = useId();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  return (
    <>
      {lines
        .filter((l) => l.amount !== 0 || keep.includes(l.key))
        .map((l) => {
          const listId = `${ids}-${l.key}`;
          const expanded = open.has(l.key);
          const canOpen = l.items.length > 0;
          return (
            <div key={l.key}>
              <StatementRow
                row={{
                  kind: "line",
                  key: l.key,
                  label: label(l.key),
                  amount: l.amount,
                  items: l.items,
                }}
                border={border}
                {...(canOpen
                  ? {
                      expanded,
                      onToggle: () => toggle(l.key),
                      controls: listId,
                    }
                  : {})}
              />
              {canOpen && expanded && (
                <PnlItemList id={listId} items={l.items} />
              )}
            </div>
          );
        })}
    </>
  );
}

/** What a line was added up from, under it: each piece or fee and its amount. */
export function PnlItemList({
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

/** One figure of a P&L's KPI row (2026-12-09). */
export interface PnlKpi {
  /** Names the tile for a test: `pnl-kpi-<key>`. */
  readonly key: string;
  readonly label: string;
  /** The figure, already formatted (brackets round a loss). */
  readonly value: string;
  /** For a profit: "Profit"/"Loss" in words beside the figure. */
  readonly profit?: boolean;
  /** One short secondary line under the figure. */
  readonly note?: ReactNode;
  /** Further secondary lines under the note — the marketplace's share. */
  readonly more?: readonly string[];
}

/**
 * "Incl. Rp 5.200.000 in Shopee balance", "Rp 1.000.000 awaiting release
 * from Shopee" — what of a sale's Collected a marketplace holds (owner
 * 2026-12-09: *"Collected, but give note still in Shopee balance"*).
 * `short` drops the "Incl." for a table cell. One line per channel and state.
 */
export function useMarketplaceNotes() {
  const { t } = useTranslation();
  return (money: readonly SaleMarketplaceMoney[], short = false): string[] =>
    money.flatMap((m) => {
      const channel = labelOf(ORDER_SOURCE, m.channel, t);
      return [
        ...(m.inBalance > 0
          ? [
              short
                ? t(
                    "pnl.inChannelBalance",
                    "{{amount}} in {{channel}} balance",
                    {
                      amount: fmtRp(m.inBalance),
                      channel,
                    },
                  )
                : t(
                    "pnl.inclChannelBalance",
                    "Incl. {{amount}} in {{channel}} balance",
                    { amount: fmtRp(m.inBalance), channel },
                  ),
            ]
          : []),
        ...(m.awaiting > 0
          ? [
              t(
                "pnl.awaitingRelease",
                "{{amount}} awaiting release from {{channel}}",
                { amount: fmtRp(m.awaiting), channel },
              ),
            ]
          : []),
      ];
    });
}

/**
 * The figures a P&L view opens with (owner ask 2026-12-09: *"what they buy,
 * how much they are making, and how much they have made"*) — three or four
 * compact tiles, label over figure, the figure in tabular numbers and in
 * the text colour; a profit says "Profit" or "Loss" in words (and by sign)
 * beside it, so nothing rests on colour. Wraps to two columns, then one, on
 * a narrow screen.
 */
export function PnlKpiRow({
  items,
  testId,
}: {
  readonly items: readonly PnlKpi[];
  readonly testId?: string;
}) {
  const { token } = theme.useToken();
  return (
    <div
      role="list"
      data-testid={testId}
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
        gap: SPACE.sm,
      }}
    >
      {items.map((k) => (
        <div
          key={k.key}
          role="listitem"
          data-testid={`pnl-kpi-${k.key}`}
          style={{
            border: `1px solid ${token.colorBorderSecondary}`,
            borderRadius: token.borderRadiusLG,
            background: token.colorFillQuaternary,
            padding: `${SPACE.sm}px ${SPACE.md}px`,
            display: "flex",
            flexDirection: "column",
            gap: 2,
            minWidth: 0,
          }}
        >
          <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
            {k.label}
          </Typography.Text>
          <span
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "baseline",
              columnGap: SPACE.sm,
            }}
          >
            <span
              style={{
                fontSize: 20,
                fontWeight: 600,
                lineHeight: 1.3,
                fontVariantNumeric: "tabular-nums",
                color: token.colorText,
                whiteSpace: "nowrap",
              }}
            >
              {k.value}
            </span>
            {k.profit !== undefined && (
              <span style={{ fontSize: TYPE.sm }}>
                <ProfitLossWord profit={k.profit} />
              </span>
            )}
          </span>
          {k.note !== undefined && (
            <Typography.Text
              type="secondary"
              style={{ fontSize: TYPE.sm, fontVariantNumeric: "tabular-nums" }}
            >
              {k.note}
            </Typography.Text>
          )}
          {k.more?.map((line) => (
            <Typography.Text
              key={line}
              type="secondary"
              style={{ fontSize: TYPE.sm, fontVariantNumeric: "tabular-nums" }}
            >
              {line}
            </Typography.Text>
          ))}
        </div>
      ))}
    </div>
  );
}
