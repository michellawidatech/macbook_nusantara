/**
 * The pieces a Profit & Loss statement is drawn with — shared by the period
 * report (`routes/finance/ProfitLossPage`), one sale's own P&L
 * (`SaleProfitLossView`, owner ask 2026-12-08) and one purchase invoice's
 * (`InboundProfitLossView`), so the three read alike: the same line names,
 * the same brackets round what is taken off, the same rows.
 *
 * Lifted out of ProfitLossPage the same day rather than imported from it:
 * the page opens the faktur (`InvoiceModal`), and the faktur importing the
 * page back would be a cycle.
 *
 * ## The quiet finance style (owner 2026-12-09)
 *
 * *"So many AI slop design"* about the P&L screens. The pass that followed
 * set one look for all three, and it lives here so they cannot drift:
 *
 * - **A flat KPI strip** (`PnlKpiRow`), not a card per figure: a small
 *   secondary label over a large tabular figure, one secondary line under
 *   it, the figures parted by hairlines. A profit is plain text; a loss is
 *   in brackets, in the error colour AND says "Loss" — never colour alone.
 * - **Quiet tables** (`PnlTableTheme`): no header band, single-line 13px
 *   secondary headers, tabular figures, a total row with one top rule
 *   (`withTotalRow`).
 * - **Status as a dot and a word** (`StatusDot`), not a filled tag.
 * - **Six lines first** (`PnlSummary`, owner 2026-12-09: *"Revenue, COGS,
 *   GP, Opex, EBIT, Net income — in order. Then the detail can be seen
 *   below these 6 lines."*) — the period report and one sale's P&L open
 *   with the same compact summary, the detail under it.
 * - **Section headings** (`PnlSectionHeading`) carry their counts in
 *   secondary text, and explanations live in a focusable info tip
 *   (`InfoTip`) or one footnote (`PnlFootnote`) at the foot of the view —
 *   not in a stack of grey sentences under the figures.
 */
import type { CSSProperties, ReactNode } from "react";
import { Button, ConfigProvider, Flex, Tooltip, Typography, theme } from "antd";
import type { GlobalToken } from "antd";
import {
  DownOutlined,
  InfoCircleOutlined,
  RightOutlined,
} from "@ant-design/icons";
import { useTranslation } from "react-i18next";
import { labelOf, ORDER_SOURCE } from "../i18n/enumLabels.js";
import { useLayoutMode } from "../layouts/useLayoutMode";
import { fmtRp } from "../lib/format.js";
import type { SaleMarketplaceMoney } from "../lib/marketplacePot.js";
import type {
  PnlItem,
  PnlSummaryKey,
  PnlSummaryLine,
} from "../lib/profitLoss.js";
import { SPACE, TYPE, WEIGHT } from "../theme/tokens";

/** Labels and secondary lines in the P&L views: between `TYPE.sm` and `md`. */
const CAPTION = 13;

/** What is taken off prints in brackets, as on Olsera's report. */
export const fmtPnl = (n: number): string =>
  n < 0 ? `(${fmtRp(-n)})` : fmtRp(Math.abs(n));

/** A share of revenue, bracketed when it is taken off: "62.5%", "(37.5%)". */
export const fmtPnlPct = (x: number): string =>
  x < 0 ? `(${(-x * 100).toFixed(1)}%)` : `${(x * 100).toFixed(1)}%`;

/**
 * One printed row of the statement — on screen and in the export alike. A
 * `subheading` parts a section in two (non-operating income | expenses).
 */
export interface PnlRow {
  readonly kind: "heading" | "subheading" | "line" | "total" | "grand";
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

/** A summary line's name (2026-12-09), as literal `t()` calls. */
export function usePnlSummaryLabel(): (key: PnlSummaryKey) => string {
  const { t } = useTranslation();
  return (key) => {
    switch (key) {
      case "revenue":
        return t("pnl.revenue", "Revenue");
      case "cogs":
        return t("pnl.cogs", "Cost of goods sold (COGS)");
      case "grossProfit":
        return t("pnl.grossProfit", "Gross profit");
      case "operating":
        return t("pnl.operating", "Operating expenses");
      case "ebit":
        return t("pnl.operatingProfit", "EBIT");
      case "netIncome":
        return t("pnl.netProfit", "Net income");
    }
  };
}

/**
 * The six-line summary a P&L opens with (owner 2026-12-09): Revenue, COGS,
 * Gross profit, Operating expenses, EBIT, Net income — in that order, from
 * `pnlSummary` / `salePnlSummary`. Each with its amount (what is taken off in
 * brackets) and its share of revenue, right-aligned and tabular; the three
 * results bold over a rule. A result below zero is in brackets, in the error
 * colour AND says "Loss". Net income − EBIT is the non-operating result: not
 * a seventh line, but said in an info tip on Net income (`netInfo`).
 */
export function PnlSummary({
  lines,
  netInfo,
  testId = "pnl-summary",
}: {
  readonly lines: readonly PnlSummaryLine[];
  /** What Net income is made of; the period statement's by default. */
  readonly netInfo?: string;
  readonly testId?: string;
}) {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  const label = usePnlSummaryLabel();
  const noRevenue = (lines.find((l) => l.key === "revenue")?.amount ?? 0) === 0;
  // ONE grid, the rows `display: contents`: the two figure columns are as
  // wide as their widest figure in every row, so they line up, and the
  // names take the rest (a fixed width wrapped "Cost of goods sold (COGS)"
  // in the Statement's column). Padding and rules are therefore the cells'.
  const cell = (style?: CSSProperties): CSSProperties => ({
    padding: "6px 8px",
    lineHeight: 1.5,
    ...style,
  });
  // A figure needs no gutter of its own on the left: the column before it
  // ends in text, never in a figure.
  const figure: CSSProperties = {
    textAlign: "right",
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
    paddingInlineStart: 4,
  };
  const info =
    netInfo ??
    t(
      "pnl.netIncomeInfo",
      "EBIT plus non-operating income less non-operating expenses (see details)",
    );
  const head = cell({
    ...figure,
    paddingBlock: 2,
    fontSize: CAPTION,
    fontWeight: 500,
    color: token.colorTextSecondary,
  });
  return (
    <div
      role="table"
      aria-label={t("pnl.summary", "Summary")}
      data-testid={testId}
      style={{
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) auto auto",
        alignItems: "center",
      }}
    >
      <div role="row" style={{ display: "contents" }}>
        <div
          role="columnheader"
          aria-label={t("pnl.account", "Account")}
          style={head}
        />
        <div role="columnheader" style={head}>
          {t("pnl.amount", "Amount")}
        </div>
        <div role="columnheader" style={head}>
          {t("pnl.ofRevenue", "% of revenue")}
        </div>
      </div>
      {lines.map((l) => {
        const shown = l.deduct ? -l.amount : l.amount;
        const loss = l.subtotal && l.amount < 0;
        const color = loss ? token.colorErrorText : undefined;
        const ruled: CSSProperties = {
          alignSelf: "stretch",
          display: "flex",
          alignItems: "center",
          borderTop: l.subtotal
            ? `1px solid ${token.colorTextQuaternary}`
            : undefined,
        };
        return (
          <div
            key={l.key}
            role="row"
            data-testid="pnl-summary-line"
            data-key={l.key}
            style={{
              display: "contents",
              fontWeight: l.subtotal ? WEIGHT.strong : WEIGHT.regular,
            }}
          >
            <div role="rowheader" style={cell({ ...ruled, gap: SPACE.xs })}>
              <span>{label(l.key)}</span>
              {l.key === "netIncome" && <InfoTip text={info} />}
              {/* Said beside the figure, but in this cell: in the figure's
                  it widened the column and wrapped the names. */}
              {loss && (
                <span
                  style={{
                    marginInlineStart: "auto",
                    paddingInlineStart: SPACE.sm,
                    fontSize: CAPTION,
                    fontWeight: 500,
                    color: token.colorErrorText,
                    whiteSpace: "nowrap",
                  }}
                >
                  {t("invoicePnl.loss", "Loss")}
                </span>
              )}
            </div>
            <div
              role="cell"
              style={cell({
                ...figure,
                ...ruled,
                justifyContent: "flex-end",
                color,
              })}
            >
              {fmtPnl(shown)}
            </div>
            <div
              role="cell"
              style={cell({
                ...figure,
                ...ruled,
                justifyContent: "flex-end",
                minWidth: 72,
                color: color ?? token.colorTextSecondary,
                fontWeight: l.subtotal ? 500 : WEIGHT.regular,
              })}
            >
              {noRevenue ? "—" : fmtPnlPct(l.ofRevenue)}
            </div>
          </div>
        );
      })}
    </div>
  );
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
  const { token } = theme.useToken();
  const sub = row.kind === "subheading";
  const strong = row.kind !== "line" && !sub;
  const heading = row.kind === "heading" || sub;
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
        // A section's name is a quiet label over its lines (2026-12-09); the
        // totals under them carry the weight.
        fontWeight: strong ? WEIGHT.strong : WEIGHT.regular,
        fontSize: heading ? CAPTION : undefined,
        color: heading ? token.colorTextSecondary : undefined,
        marginTop: row.kind === "heading" ? SPACE.sm : 0,
        borderTop:
          row.kind === "total" || row.kind === "grand"
            ? `1px solid ${border}`
            : undefined,
        borderBottom: row.kind === "grand" ? `3px double ${border}` : undefined,
      }}
    >
      {cell(label, {
        paddingLeft: row.kind === "line" ? SPACE.md : sub ? SPACE.sm : 0,
      })}
      {cell(row.amount === undefined ? "" : fmtPnl(row.amount), {
        textAlign: "right",
        fontVariantNumeric: "tabular-nums",
      })}
    </div>
  );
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

/** One figure of a P&L's KPI strip (2026-12-09). */
export interface PnlKpi {
  /** Names the figure for a test: `pnl-kpi-<key>`. */
  readonly key: string;
  readonly label: string;
  /** The figure, already formatted (brackets round a loss). */
  readonly value: string;
  /**
   * For a profit figure: false makes it a loss — the error colour and the
   * word "Loss" beside the brackets. A profit stays plain text.
   */
  readonly profit?: boolean;
  /** ONE short secondary line under the figure. */
  readonly note?: ReactNode;
  /** What the figure means, behind a focusable info icon by the label. */
  readonly info?: string;
}

/**
 * An info icon that explains the thing beside it. A real button — reachable
 * by Tab, opened by focus as well as hover (and so by a tap), named by the
 * explanation itself for a screen reader — so nothing rests on a hover.
 */
export function InfoTip({ text }: { readonly text: string }) {
  const { token } = theme.useToken();
  return (
    <Tooltip title={text} trigger={["hover", "focus"]}>
      <Button
        type="text"
        size="small"
        aria-label={text}
        icon={<InfoCircleOutlined aria-hidden />}
        style={{
          width: 20,
          minWidth: 20,
          height: 20,
          padding: 0,
          color: token.colorTextSecondary,
        }}
      />
    </Tooltip>
  );
}

/**
 * The figures a P&L view opens with (owner ask 2026-12-09: *"what they buy,
 * how much they are making, and how much they have made"*), as one flat
 * strip: label over figure, the figures parted by hairlines, no card around
 * each. On a phone it becomes a short statement — label left, figure right,
 * a rule between — because four 24px figures do not fit side by side.
 */
export function PnlKpiRow({
  items,
  testId,
}: {
  readonly items: readonly PnlKpi[];
  readonly testId?: string;
}) {
  const { token } = theme.useToken();
  const { t } = useTranslation();
  const { compact } = useLayoutMode();

  const label = (k: PnlKpi) => (
    <Flex align="center" gap={SPACE.xs}>
      <Typography.Text type="secondary" style={{ fontSize: CAPTION }}>
        {k.label}
      </Typography.Text>
      {k.info !== undefined && <InfoTip text={k.info} />}
    </Flex>
  );
  const figure = (k: PnlKpi) => {
    const loss = k.profit === false;
    return (
      <span
        style={{
          display: "inline-flex",
          alignItems: "baseline",
          gap: SPACE.sm,
          flexWrap: "wrap",
          justifyContent: compact ? "flex-end" : undefined,
        }}
      >
        <span
          style={{
            fontSize: compact ? TYPE.xl : 24,
            fontWeight: WEIGHT.strong,
            lineHeight: 1.3,
            fontVariantNumeric: "tabular-nums",
            whiteSpace: "nowrap",
            color: loss ? token.colorErrorText : token.colorText,
          }}
        >
          {k.value}
        </span>
        {loss && (
          <span
            style={{
              fontSize: CAPTION,
              fontWeight: 500,
              color: token.colorErrorText,
            }}
          >
            {t("invoicePnl.loss", "Loss")}
          </span>
        )}
      </span>
    );
  };
  const note = (k: PnlKpi) =>
    k.note === undefined ? null : (
      <Typography.Text
        type="secondary"
        style={{ fontSize: CAPTION, fontVariantNumeric: "tabular-nums" }}
      >
        {k.note}
      </Typography.Text>
    );

  if (compact)
    return (
      <div role="list" data-testid={testId}>
        {items.map((k, i) => (
          <div
            key={k.key}
            role="listitem"
            data-testid={`pnl-kpi-${k.key}`}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 2,
              paddingBlock: SPACE.sm + SPACE.xs,
              borderTop:
                i === 0 ? undefined : `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <Flex justify="space-between" align="center" gap={SPACE.md}>
              {label(k)}
              {figure(k)}
            </Flex>
            {note(k)}
          </div>
        ))}
      </div>
    );

  // The hairline is every figure's left border; the strip is pulled left by
  // one gutter and clipped, so the first figure of each row loses its line
  // and starts flush with the content — whichever figure wraps to start a row.
  return (
    <div style={{ overflow: "hidden" }}>
      <div
        role="list"
        data-testid={testId}
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
          rowGap: SPACE.md,
          marginInlineStart: -(SPACE.lg + 1),
        }}
      >
        {items.map((k) => (
          <div
            key={k.key}
            role="listitem"
            data-testid={`pnl-kpi-${k.key}`}
            style={{
              borderInlineStart: `1px solid ${token.colorBorderSecondary}`,
              paddingInline: SPACE.lg,
              display: "flex",
              flexDirection: "column",
              gap: SPACE.xs,
              minWidth: 0,
            }}
          >
            {label(k)}
            {figure(k)}
            {note(k)}
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * A section's heading inside a P&L view: 16px semibold, its counts in
 * secondary text beside it, and whatever goes on the right of the row (a
 * search box) when there is room.
 */
export function PnlSectionHeading({
  children,
  counts,
  extra,
}: {
  readonly children: ReactNode;
  readonly counts?: ReactNode;
  readonly extra?: ReactNode;
}) {
  return (
    <Flex
      align="center"
      justify="space-between"
      gap={SPACE.md}
      wrap
      style={{ minHeight: 32 }}
    >
      <Flex align="baseline" gap={SPACE.sm} wrap>
        <Typography.Title
          level={5}
          style={{ margin: 0, fontSize: TYPE.lg, fontWeight: WEIGHT.strong }}
        >
          {children}
        </Typography.Title>
        {counts !== undefined && (
          <Typography.Text
            type="secondary"
            style={{ fontSize: CAPTION, fontVariantNumeric: "tabular-nums" }}
          >
            {counts}
          </Typography.Text>
        )}
      </Flex>
      {extra}
    </Flex>
  );
}

/** The one footnote a P&L view ends with. */
export function PnlFootnote({ children }: { readonly children: ReactNode }) {
  return (
    <Typography.Paragraph
      type="secondary"
      style={{ margin: 0, fontSize: CAPTION, lineHeight: 1.5 }}
    >
      {children}
    </Typography.Paragraph>
  );
}

/** How a status reads: Sold is done, In stock is the neutral state. */
export type StatusTone = "success" | "neutral" | "purple" | "error";

/**
 * A status as a small dot and a word (2026-12-09) — quieter than a filled
 * tag, and the word says it without the dot's colour.
 */
export function StatusDot({
  tone,
  children,
}: {
  readonly tone: StatusTone;
  readonly children: ReactNode;
}) {
  const { token } = theme.useToken();
  const color =
    tone === "success"
      ? token.colorSuccess
      : tone === "purple"
        ? token.purple
        : tone === "error"
          ? token.colorError
          : token.colorTextTertiary;
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        whiteSpace: "nowrap",
        lineHeight: 1.5,
      }}
    >
      <span
        aria-hidden
        style={{
          width: 8,
          height: 8,
          borderRadius: "50%",
          background: color,
          flexShrink: 0,
        }}
      />
      {children}
    </span>
  );
}

/**
 * The quiet table style of the P&L views, by a nested theme rather than a
 * stylesheet so every colour is a resolved token: no header band, secondary
 * 500-weight headers on the container colour. `.pnl-table` (global.css)
 * adds the two things a token cannot say — the header's size and that it
 * never wraps — and tabular figures in every cell.
 */
export function PnlTableTheme({ children }: { readonly children: ReactNode }) {
  const { token } = theme.useToken();
  return (
    <ConfigProvider
      theme={{
        components: {
          Table: {
            headerBg: token.colorBgContainer,
            headerColor: token.colorTextSecondary,
            headerSplitColor: "transparent",
            headerSortActiveBg: token.colorBgContainer,
            headerSortHoverBg: token.colorFillQuaternary,
            fixedHeaderSortActiveBg: token.colorBgContainer,
            // A sorted column keeps the plain ground — no grey band.
            bodySortBg: token.colorBgContainer,
            fontWeightStrong: 500,
          },
        },
      }}
    >
      <div className="pnl-table">{children}</div>
    </ConfigProvider>
  );
}

/**
 * A table's columns with its total row drawn as a total: semibold, with a
 * single rule above it (the row above keeps its own hairline).
 */
export function withTotalRow<T, C extends { onCell?: unknown }>(
  columns: readonly C[],
  isTotal: (row: T) => boolean,
  token: GlobalToken,
): C[] {
  const style: CSSProperties = {
    borderTop: `1px solid ${token.colorTextQuaternary}`,
    fontWeight: WEIGHT.strong,
  };
  return columns.map((c) => ({
    ...c,
    onCell: (row: T) => (isTotal(row) ? { style } : {}),
  }));
}
