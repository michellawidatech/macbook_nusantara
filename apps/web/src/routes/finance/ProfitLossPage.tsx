/**
 * Profit & Loss — Laba Rugi (owner ask 2026-10-23), laid out after Olsera
 * Akunting's report: shop and period on top, then each section's lines, what
 * is taken off in brackets, and a total under each. No account codes (owner,
 * the same day). The arithmetic is `lib/profitLoss.ts`; this file draws it.
 *
 * The tabs (owner, the same day, and since):
 * - **Sales** (owner ask 2026-12-09, the tab the page opens on) — the plain
 *   one, after Olsera's Laba Rugi export: one row per invoice (date, invoice,
 *   customer, items, revenue, cost, profit) and one per inbound with what
 *   sold and the potential profit of what has not. See `SalesProfitTab`.
 * - **Statement** — six lines first (owner 2026-12-09: *"Make sure the PnL
 *   covers these: Revenue, COGS, GP, Opex, EBIT, Net income — in order. Then
 *   the detail can be seen below these 6 lines."*): `PnlSummary`, each with
 *   its share of revenue. Under it, *Details* — the full statement in the
 *   same order, its sections named as the six (Revenue → COGS → Gross profit
 *   → Operating expenses → EBIT → Non-operating income & expenses → Net
 *   income). Click a line and the transactions behind it are listed on the
 *   right; a sale's lines carry its Invoice profit (2026-11-16).
 * - **Profit per unit** — per product, what one piece made on average.
 * - **Per invoice** (2026-12-08) — each sale of the period with its own P&L's
 *   figures (`invoiceProfits` = `saleProfitLoss`); its number opens the faktur
 *   on its *Profit & loss*. A per-invoice tab existed 2026-11-13 and was folded
 *   into the Statement on 2026-11-16 at the owner's request; on 2026-12-08 the
 *   owner asked for it back as its own tab (*"have a tab to see the inbound and
 *   invoice in the PnL page"*). The Statement's Invoice profit column stays.
 * - **Per inbound** (2026-12-08) — each purchase invoice dated in the period
 *   with every sale of its units TO DATE (`inboundProfits`); its number opens
 *   the inbound's P&L (`InboundProfitLossView`).
 * - **Made and making** (owner ask 2026-12-09): Per invoice gained *Realised
 *   profit (collected)* beside the projected (net) profit, with what is
 *   outstanding under it; Per inbound gained *Projected profit* (units in
 *   stock at their asking price) beside the realised. Secondary figures sit
 *   under their primary so the rows still fit 1512px (Per invoice's margin
 *   under its projected profit, Per inbound's date under its code); the
 *   exports carry every figure as its own column. Collected counts money a
 *   marketplace holds, so the realised figure says how much of it is in a
 *   seller balance or awaiting release (owner 2026-12-09: *"Collected, but
 *   give note still in Shopee balance"*), and the export carries it.
 * - **By month** — twelve months of the six summary figures, as a graph and a
 *   table, in the summary's order (2026-12-09). The graph starts with COGS
 *   and Opex switched off: four lines is what it labels legibly, and the
 *   table under it has all six.
 *
 * *Export* asks what to write — the statement (the six lines, then the
 * details), or every transaction behind it — and as .xlsx or .pdf.
 */
import { DataTable } from "../../components/DataTable";
import { useMemo, useState } from "react";
import {
  Card,
  Col,
  DatePicker,
  Flex,
  Modal,
  Radio,
  Row as AntRow,
  Segmented,
  Tabs,
  Button,
  Typography,
  theme,
} from "antd";
import { DownloadOutlined } from "@ant-design/icons";
import dayjs, { type Dayjs } from "dayjs";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { InboundProfitLossView } from "../../components/InboundProfitLossView";
import { InvoiceModal, type InvoiceView } from "../../components/Invoice";
// The statement's pieces are shared with one sale's own statement on its
// faktur (2026-12-08), so they live in components/PnlStatement.
import {
  fmtPnl,
  fmtPnlPct,
  PnlSectionHeading,
  PnlSummary,
  PnlTableTheme,
  StatementRow,
  usePnlLineLabel,
  usePnlSummaryLabel,
  type PnlRow,
} from "../../components/PnlStatement";
import { PageContainer } from "../../components/PageContainer";
import { SalesProfitTab } from "../../components/SalesProfitTab";
import { MonthlyColumnChart } from "../../components/MonthlyColumnChart";
import { useDb } from "../../mock/store.js";
import { fmtDate, fmtRp } from "../../lib/format.js";
import { inboundProfits } from "../../lib/inboundProfit.js";
import {
  invoiceProfits,
  monthPeriod,
  type MonthFigures,
  monthlyProfitLoss,
  pnlSummary,
  profitLoss,
  type Period,
  type PnlItem,
  type PnlLine,
  type PnlSummaryKey,
  type ProfitLoss,
} from "../../lib/profitLoss.js";
import {
  exportPdf,
  exportXlsx,
  type TableExportOptions,
} from "../../lib/tableExport.js";
import { COLUMN, SPACE, TYPE } from "../../theme/tokens";

/** Millions on the graph's axis: "Rp 12 jt". */
const fmtShort = (n: number): string =>
  Math.abs(n) >= 1_000_000
    ? `Rp ${(n / 1_000_000).toLocaleString("id-ID", { maximumFractionDigits: 1 })} jt`
    : fmtRp(n);

type Mode = "month" | "range";
type Tab = "statement" | "sales" | "inbounds" | "months";

/** By month's figures, in the summary's order (2026-12-09). */
const monthFigures: readonly {
  readonly key: PnlSummaryKey;
  readonly value: (m: MonthFigures) => number;
  readonly deduct: boolean;
}[] = [
  { key: "revenue", value: (m) => m.revenue, deduct: false },
  { key: "cogs", value: (m) => m.cogs, deduct: true },
  { key: "grossProfit", value: (m) => m.grossProfit, deduct: false },
  { key: "operating", value: (m) => m.operating, deduct: true },
  { key: "ebit", value: (m) => m.ebit, deduct: false },
  { key: "netIncome", value: (m) => m.netProfit, deduct: false },
];

/** One printed row of the statement — on screen and in the export alike. */
type Row = PnlRow;

export function ProfitLossPage() {
  const { t, i18n } = useTranslation();
  const db = useDb();
  const { token } = theme.useToken();
  const [tab, setTab] = useState<Tab>("statement");
  const [mode, setMode] = useState<Mode>("month");
  const [month, setMonth] = useState<Dayjs>(() => dayjs());
  const [range, setRange] = useState<[Dayjs, Dayjs] | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  /** The sale whose faktur is open — a transaction number pressed. */
  const [invoiceOf, setInvoiceOf] = useState<string | null>(null);
  /** Which face it opens on: Per invoice opens a sale on its P&L. */
  const [invoiceFace, setInvoiceFace] = useState<InvoiceView>("faktur");
  /** The purchase invoice whose P&L is open — Per inbound. */
  const [inboundOf, setInboundOf] = useState<string | null>(null);
  const navigate = useNavigate();
  const openInvoice = (orderId: string, face: InvoiceView) => {
    setInvoiceFace(face);
    setInvoiceOf(orderId);
  };

  const period: Period = useMemo(() => {
    if (mode === "range" && range !== null)
      return {
        from: range[0].startOf("day").toDate(),
        until: range[1].add(1, "day").startOf("day").toDate(),
      };
    return monthPeriod(month.toDate());
  }, [mode, month, range]);

  const report = useMemo(() => profitLoss(db, period), [db, period]);
  /** Revenue, COGS, Gross profit, Opex, EBIT, Net income (2026-12-09). */
  const summary = useMemo(() => pnlSummary(report), [report]);
  const summaryLabel = usePnlSummaryLabel();
  /**
   * Each sale's profit, by its number (owner ask 2026-11-16: *"Statement and
   * Profit per invoice should be combined … make the transaction number
   * clickable, add a column to see the profit per invoice"*). The per-invoice
   * tab is gone; the statement's transactions carry the figure instead.
   */
  const invoiceRows = useMemo(() => invoiceProfits(db, period), [db, period]);
  const perInvoice = useMemo(
    () => new Map(invoiceRows.map((r) => [r.code, r])),
    [invoiceRows],
  );
  // Read only while its tab shows: every unit of every invoice of the period.
  const inboundRows = useMemo(
    () => (tab === "inbounds" ? inboundProfits(db, period) : []),
    [db, period, tab],
  );
  const inboundPo =
    inboundOf === null ? undefined : db.pos.find((p) => p.id === inboundOf);
  const invoiceOrder =
    invoiceOf === null ? undefined : db.orders.find((o) => o.id === invoiceOf);
  // Twelve months ending with the one the period ends in.
  const months = useMemo(
    () => monthlyProfitLoss(db, new Date(period.until.getTime() - 1), 12),
    [db, period],
  );

  /** A line's name (shared with the faktur's statement). */
  const lineLabel = usePnlLineLabel();

  // A few dozen rows: cheap to rebuild, and rebuilt with the language.
  const rows = statementRows(report, lineLabel, t);
  const pickedRow = rows.find((r) => r.kind === "line" && r.key === picked);
  /*
   * The picked line's transactions, each invoice's lines together (newest
   * invoice first) so its profit cell can span them, and the span of each
   * row: the first line of an invoice spans all of them, the rest 0.
   */
  const pickedItems = useMemo(() => {
    const items = [...(pickedRow?.items ?? [])];
    const first = new Map<string, number>();
    items.forEach((it, i) => {
      if (!first.has(it.ref)) first.set(it.ref, i);
    });
    return items
      .map((it, i) => ({ it, i }))
      .sort(
        (a, b) =>
          (perInvoice.has(a.it.ref) ? first.get(a.it.ref)! : a.i) -
            (perInvoice.has(b.it.ref) ? first.get(b.it.ref)! : b.i) ||
          a.i - b.i,
      )
      .map(({ it }) => it);
  }, [pickedRow, perInvoice]);
  const pickedSales = pickedItems.some((it) => perInvoice.has(it.ref));
  const invoiceSpans = useMemo(() => {
    const spans: number[] = [];
    for (let i = 0; i < pickedItems.length; i++) {
      const ref = pickedItems[i]!.ref;
      if (!perInvoice.has(ref)) {
        spans.push(1);
        continue;
      }
      if (i > 0 && pickedItems[i - 1]!.ref === ref) {
        spans.push(0);
        continue;
      }
      let n = 1;
      while (pickedItems[i + n]?.ref === ref) n++;
      spans.push(n);
    }
    return spans;
  }, [pickedItems, perInvoice]);

  const periodText =
    mode === "range" && range !== null
      ? `${range[0].format("DD MMM YYYY")} – ${range[1].format("DD MMM YYYY")}`
      : month.format("MMMM YYYY");
  const shopName = db.settings.shopName ?? "";

  const headLines = () => [
    shopName,
    periodText,
    t("utang.exportPrintedAt", "Printed {{when}}", {
      when: new Date().toLocaleString(i18n.language),
    }),
  ];
  const stamp = dayjs(period.from).format("YYYY-MM-DD");

  const doExport = (what: "statement" | "detail", fmt: "xlsx" | "pdf") => {
    const write = <R,>(opts: TableExportOptions<R>) =>
      fmt === "xlsx" ? exportXlsx(opts) : exportPdf(opts);
    if (what === "statement") {
      // The six lines first, then the details — the screen's order
      // (2026-12-09). A summary line carries its share of revenue.
      type Out = Row & { readonly share?: string };
      const out: Out[] = [
        { kind: "heading", label: t("pnl.summary", "Summary") },
        ...summary.map((l): Out => ({
          kind: l.subtotal ? "total" : "line",
          label: summaryLabel(l.key),
          amount: l.deduct ? -l.amount : l.amount,
          share: report.totalRevenue === 0 ? "" : fmtPnlPct(l.ofRevenue),
        })),
        { kind: "heading", label: t("pnl.details", "Details") },
        ...rows,
      ];
      write<Out>({
        title: t("pnl.reportTitle", "Profit & Loss Statement"),
        sheetName: t("pnl.title", "Profit & Loss"),
        filename: `laba-rugi-${stamp}.${fmt}`,
        headLines: headLines(),
        columns: [
          {
            key: "label",
            title: t("pnl.account", "Account"),
            width: 48,
            pdfWeight: 3,
            value: (r) =>
              r.kind === "line"
                ? `    ${r.label}`
                : r.kind === "subheading"
                  ? `  ${r.label}`
                  : r.kind === "heading"
                    ? r.label.toUpperCase()
                    : r.label,
          },
          {
            key: "amount",
            title: t("pnl.amount", "Amount"),
            width: 20,
            pdfWeight: 1.4,
            numeric: true,
            value: (r) => (r.amount === undefined ? "" : fmtPnl(r.amount)),
          },
          {
            key: "share",
            title: t("pnl.ofRevenue", "% of revenue"),
            width: 14,
            pdfWeight: 1,
            numeric: true,
            value: (r) => r.share ?? "",
          },
        ],
        rows: out,
      });
      return;
    }
    // Every transaction behind every line, the line named on each.
    const detail = rows.flatMap((r) =>
      r.kind === "line"
        ? (r.items ?? []).map((i) => ({ line: r.label, ...i }))
        : [],
    );
    write<(typeof detail)[number]>({
      title: t("pnl.detailTitle", "Profit & Loss — transactions"),
      sheetName: t("pnl.detailSheet", "Transactions"),
      filename: `laba-rugi-detail-${stamp}.${fmt}`,
      headLines: headLines(),
      landscape: true,
      columns: [
        {
          key: "line",
          title: t("pnl.account", "Account"),
          width: 30,
          pdfWeight: 1.6,
          value: (r) => r.line,
        },
        {
          key: "date",
          title: t("pnl.date", "Date"),
          width: 14,
          value: (r) => fmtDate(r.date),
        },
        {
          key: "ref",
          title: t("pnl.ref", "Transaction"),
          width: 22,
          pdfWeight: 1.2,
          value: (r) => r.ref,
        },
        {
          key: "description",
          title: t("pnl.description", "Description"),
          width: 44,
          pdfWeight: 2.4,
          value: (r) => r.description,
        },
        {
          key: "amount",
          title: t("pnl.amount", "Amount"),
          width: 18,
          numeric: true,
          value: (r) => fmtPnl(r.amount),
        },
      ],
      rows: detail,
    });
  };

  const periodPicker = (
    <Flex wrap gap={SPACE.sm} align="center">
      <Segmented<Mode>
        value={mode}
        onChange={setMode}
        options={[
          { value: "month", label: t("pnl.byMonth", "Month") },
          { value: "range", label: t("pnl.byRange", "Date range") },
        ]}
      />
      {mode === "month" ? (
        <DatePicker
          picker="month"
          allowClear={false}
          value={month}
          onChange={(v) => v && setMonth(v)}
          format="MMMM YYYY"
          aria-label={t("pnl.month", "Month")}
          style={{ width: 180 }}
        />
      ) : (
        <DatePicker.RangePicker
          value={range}
          onChange={(v) => setRange(v && v[0] && v[1] ? [v[0], v[1]] : null)}
          format="DD MMM YYYY"
        />
      )}
    </Flex>
  );

  const statement = (
    <AntRow gutter={[SPACE.md, SPACE.md]}>
      <Col xs={24} xl={10}>
        <Card>
          <Flex vertical align="center" style={{ marginBottom: SPACE.md }}>
            <Typography.Text strong>{shopName}</Typography.Text>
            <Typography.Title level={4} style={{ margin: 0 }}>
              {t("pnl.reportTitle", "Profit & Loss Statement")}
            </Typography.Title>
            <Typography.Text type="secondary">{periodText}</Typography.Text>
          </Flex>
          <PnlSummary lines={summary} />
          <div data-testid="pnl-details" style={{ marginTop: SPACE.xl }}>
            <PnlSectionHeading>{t("pnl.details", "Details")}</PnlSectionHeading>
            <div role="table" aria-label={t("pnl.title", "Profit & Loss")}>
              {rows.map((r, i) => (
                <StatementRow
                  key={`${r.kind}-${r.key ?? r.label}-${i}`}
                  row={r}
                  border={token.colorBorderSecondary}
                  selected={r.kind === "line" && r.key === picked}
                  selectedBg={token.colorPrimaryBg}
                  onPick={
                    r.kind === "line"
                      ? () => setPicked(r.key ?? null)
                      : undefined
                  }
                />
              ))}
            </div>
          </div>
          {report.sales === 0 && (
            <Typography.Paragraph
              type="secondary"
              style={{ marginTop: SPACE.md, marginBottom: 0 }}
            >
              {t("pnl.noSales", "No sale was recorded in this period.")}
            </Typography.Paragraph>
          )}
        </Card>
      </Col>
      <Col xs={24} xl={14}>
        <Card
          title={
            pickedRow
              ? `${pickedRow.label} · ${fmtPnl(pickedRow.amount ?? 0)}`
              : t("pnl.detailHeading", "Transactions")
          }
          style={{ position: "sticky", top: SPACE.md }}
        >
          {pickedRow === undefined ? (
            <Typography.Text type="secondary">
              {t(
                "pnl.pickLine",
                "Click a line of the statement to see the transactions behind it.",
              )}
            </Typography.Text>
          ) : (
            // A card per line on a phone (2026-11-16): nothing sideways.
            <DataTable<PnlItem>
              size="small"
              rowKey={(r) => `${r.ref}-${r.date}-${r.description}-${r.amount}`}
              dataSource={pickedItems}
              // One scroll, no pages: the invoice's profit cell spans that
              // invoice's lines, and a page break would cut it in two.
              paginated={false}
              scroll={{ y: 560 }}
              locale={{
                emptyText: t("pnl.noItems", "Nothing in this line."),
              }}
              columns={[
                {
                  title: t("pnl.date", "Date"),
                  dataIndex: "date",
                  width: COLUMN.date,
                  render: (v: string) => fmtDate(v),
                },
                {
                  title: t("pnl.ref", "Transaction"),
                  dataIndex: "ref",
                  width: COLUMN.code,
                  render: (ref: string) => {
                    const sale = perInvoice.get(ref);
                    return sale === undefined ? (
                      ref
                    ) : (
                      <Button
                        type="link"
                        size="small"
                        style={{ paddingInline: 0 }}
                        aria-label={t(
                          "pnl.openInvoice",
                          "Open the invoice {{code}}",
                          { code: ref },
                        )}
                        onClick={() => openInvoice(sale.orderId, "faktur")}
                      >
                        {ref}
                      </Button>
                    );
                  },
                },
                {
                  title: t("pnl.description", "Description"),
                  dataIndex: "description",
                },
                {
                  title: t("pnl.amount", "Amount"),
                  dataIndex: "amount",
                  align: "right",
                  width: COLUMN.money,
                  render: (v: number) => fmtPnl(v),
                },
                ...(pickedSales
                  ? [
                      {
                        title: t("pnl.invoiceProfit", "Invoice profit"),
                        key: "invoiceProfit",
                        align: "right" as const,
                        width: COLUMN.money,
                        // Once per invoice: the cell spans that sale's lines.
                        onCell: (_: PnlItem, i?: number) => ({
                          rowSpan: invoiceSpans[i ?? 0] ?? 1,
                        }),
                        render: (_: unknown, r: PnlItem) => {
                          const sale = perInvoice.get(r.ref);
                          if (sale === undefined) return null;
                          return (
                            <Flex vertical align="flex-end" gap={0}>
                              <Typography.Text strong>
                                {fmtPnl(sale.profit)}
                              </Typography.Text>
                              <Typography.Text
                                type="secondary"
                                style={{ fontSize: TYPE.sm }}
                              >
                                {`${(sale.margin * 100).toFixed(1)}%`}
                              </Typography.Text>
                            </Flex>
                          );
                        },
                      },
                    ]
                  : []),
              ]}
            />
          )}
        </Card>
      </Col>
    </AntRow>
  );

  /**
   * By month (owner ask 2026-12-09: *"pls fix this UI"*): the picked month's
   * three headline figures against the month before, then a column per
   * figure per month, then the six-figure table. Months before the first
   * one with anything in it are left out — twelve months of a shop that has
   * three months of data drew nine empty months.
   */
  const firstActive = months.findIndex((m) =>
    monthFigures.some((f) => f.value(m) !== 0),
  );
  const shownMonths =
    firstActive === -1
      ? months.slice(-1)
      : months.slice(Math.min(firstActive, Math.max(0, months.length - 3)));
  const thisMonth = shownMonths[shownMonths.length - 1];
  const prevMonth = shownMonths[shownMonths.length - 2];
  const headline: readonly {
    readonly key: PnlSummaryKey;
    readonly value: (m: MonthFigures) => number;
  }[] = [
    { key: "revenue", value: (m) => m.revenue },
    { key: "grossProfit", value: (m) => m.grossProfit },
    { key: "netIncome", value: (m) => m.netProfit },
  ];

  const monthsTab = (
    <Flex vertical gap={SPACE.md}>
      {thisMonth && (
        <AntRow gutter={[SPACE.md, SPACE.md]} data-testid="pnl-months-kpis">
          {headline.map((h) => {
            const now = h.value(thisMonth);
            const before = prevMonth ? h.value(prevMonth) : undefined;
            const change =
              before === undefined || before === 0
                ? undefined
                : (now - before) / Math.abs(before);
            return (
              <Col key={h.key} xs={24} md={8}>
                <Card size="small">
                  <Typography.Text type="secondary">
                    {summaryLabel(h.key)} ·{" "}
                    {dayjs(thisMonth.month).format("MMMM YYYY")}
                  </Typography.Text>
                  <div
                    style={{
                      fontSize: 28,
                      fontWeight: 600,
                      lineHeight: 1.3,
                      color: now < 0 ? token.colorError : undefined,
                    }}
                  >
                    {fmtRp(now)}
                  </div>
                  <Typography.Text
                    type="secondary"
                    style={{ fontSize: TYPE.sm }}
                  >
                    {change === undefined
                      ? t("pnl.noPrevMonth", "No earlier month to compare")
                      : t("pnl.vsPrevMonth", "{{arrow}} {{pct}} vs {{month}}", {
                          arrow: change >= 0 ? "▲" : "▼",
                          pct: `${Math.abs(change * 100).toFixed(1)}%`,
                          month: dayjs(prevMonth!.month).format("MMM YYYY"),
                        })}
                  </Typography.Text>
                </Card>
              </Col>
            );
          })}
        </AntRow>
      )}
      <Card>
        <MonthlyColumnChart
          categories={shownMonths.map((m) => dayjs(m.month).format("MMM YY"))}
          series={headline.map((h) => ({
            key: h.key,
            label: summaryLabel(h.key),
            values: shownMonths.map(h.value),
          }))}
          details={monthFigures.map((f) => ({
            label: summaryLabel(f.key),
            values: shownMonths.map((m) =>
              f.deduct ? -f.value(m) : f.value(m),
            ),
            strong: !f.deduct && f.key !== "revenue",
          }))}
          format={fmtPnl}
          formatTick={fmtShort}
        />
      </Card>
      <div data-testid="pnl-months-table">
        <PnlTableTheme>
          <DataTable
            size="small"
            rowKey={(m) => m.month.toISOString()}
            paginated={false}
            dataSource={[...shownMonths].reverse()}
            columns={[
              {
                title: t("pnl.month", "Month"),
                key: "month",
                render: (_, m) => dayjs(m.month).format("MMMM YYYY"),
              },
              ...monthFigures.map((f) => ({
                title: summaryLabel(f.key),
                key: f.key,
                align: "right" as const,
                // Costs in brackets, as on the statement; a loss in red.
                render: (_: unknown, m: MonthFigures) => {
                  const v = f.deduct ? -f.value(m) : f.value(m);
                  return (
                    <span
                      style={{
                        color:
                          !f.deduct && v < 0 ? token.colorError : undefined,
                        fontWeight:
                          f.key === "grossProfit" || f.key === "netIncome"
                            ? 600
                            : undefined,
                      }}
                    >
                      {fmtPnl(v)}
                    </span>
                  );
                },
              })),
            ]}
          />
        </PnlTableTheme>
      </div>
    </Flex>
  );

  return (
    <PageContainer
      title={t("pnl.title", "Profit & Loss")}
      actions={[
        {
          key: "export",
          label: t("pnl.export", "Export"),
          icon: <DownloadOutlined />,
          onClick: () => setExporting(true),
        },
      ]}
    >
      <Flex vertical gap={SPACE.md}>
        {periodPicker}
        <Tabs
          activeKey={tab}
          onChange={(k) => setTab(k as Tab)}
          items={[
            {
              key: "statement",
              label: t("pnl.tabStatement", "Statement"),
              children: statement,
            },
            {
              key: "sales",
              label: t("pnl.tabSales", "Sales"),
              children: tab === "sales" && (
                <SalesProfitTab
                  show="sales"
                  sales={invoiceRows}
                  inbounds={[]}
                  headLines={headLines}
                  stamp={stamp}
                  onOpenSale={(id) => openInvoice(id, "pnl")}
                  onOpenInbound={setInboundOf}
                />
              ),
            },
            {
              key: "inbounds",
              label: t("pnl.tabInbound", "Inbound"),
              children: tab === "inbounds" && (
                <SalesProfitTab
                  show="inbounds"
                  sales={[]}
                  inbounds={inboundRows}
                  headLines={headLines}
                  stamp={stamp}
                  onOpenSale={(id) => openInvoice(id, "pnl")}
                  onOpenInbound={setInboundOf}
                />
              ),
            },
            {
              key: "months",
              label: t("pnl.tabMonths", "By month"),
              children: monthsTab,
            },
          ]}
        />
      </Flex>
      <InvoiceModal
        db={db}
        {...(invoiceOrder ? { order: invoiceOrder } : {})}
        open={invoiceOrder !== undefined}
        initialView={invoiceFace}
        onClose={() => setInvoiceOf(null)}
      />
      <Modal
        open={inboundPo !== undefined}
        title={
          inboundPo && (
            // The view's own caption went (2026-12-09); who and when are here.
            <Flex align="baseline" gap={SPACE.sm} wrap>
              <span>{inboundPo.code}</span>
              <Typography.Text
                type="secondary"
                style={{ fontWeight: 400, fontSize: TYPE.md }}
              >
                {[
                  db.suppliers.find((x) => x.id === inboundPo.supplierId)?.name,
                  inboundPo.date ? fmtDate(inboundPo.date) : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Typography.Text>
            </Flex>
          )
        }
        width={1120}
        onCancel={() => setInboundOf(null)}
        footer={[
          <Button key="close" onClick={() => setInboundOf(null)}>
            {t("pnl.close", "Close")}
          </Button>,
          <Button
            key="open"
            type="primary"
            onClick={() => inboundPo && navigate(`/inbound/${inboundPo.id}`)}
          >
            {t("inbound.openInvoice", "Open the invoice")}
          </Button>,
        ]}
      >
        {inboundPo && <InboundProfitLossView db={db} poId={inboundPo.id} />}
      </Modal>
      <ExportDialog
        open={exporting}
        onClose={() => setExporting(false)}
        onExport={(what, fmt) => {
          doExport(what, fmt);
          setExporting(false);
        }}
      />
    </PageContainer>
  );
}

/** What to write, and in which format. */
function ExportDialog({
  open,
  onClose,
  onExport,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onExport: (
    what: "statement" | "detail",
    fmt: "xlsx" | "pdf",
  ) => void;
}) {
  const { t } = useTranslation();
  const [what, setWhat] = useState<"statement" | "detail">("statement");
  const [fmt, setFmt] = useState<"xlsx" | "pdf">("xlsx");
  return (
    <Modal
      open={open}
      title={t("pnl.export", "Export")}
      okText={t("pnl.exportOk", "Download")}
      onOk={() => onExport(what, fmt)}
      onCancel={onClose}
      width={420}
    >
      <Flex vertical gap={SPACE.md}>
        <Radio.Group
          value={what}
          onChange={(e) => setWhat(e.target.value as typeof what)}
        >
          <Flex vertical gap={SPACE.xs}>
            <Radio value="statement">
              {t("pnl.exportStatement", "The statement")}
            </Radio>
            <Radio value="detail">
              {t("pnl.exportDetail", "Every transaction behind it")}
            </Radio>
          </Flex>
        </Radio.Group>
        <Segmented<"xlsx" | "pdf">
          value={fmt}
          onChange={setFmt}
          options={[
            { value: "xlsx", label: t("pnl.formatXlsx", "Excel (.xlsx)") },
            { value: "pdf", label: t("pnl.formatPdf", "PDF (.pdf)") },
          ]}
        />
      </Flex>
    </Modal>
  );
}

/**
 * The details, top to bottom, in Olsera's order — which is the summary's
 * (2026-12-09): Revenue → COGS → Gross profit → Operating expenses → EBIT →
 * Non-operating income & expenses → Net income, each section named as its
 * summary line.
 */
function statementRows(
  r: ProfitLoss,
  label: (key: string) => string,
  t: (key: string, fallback: string) => string,
): Row[] {
  // Each line as it adds into its own section: a cost is a plain figure in a
  // cost section, and only what is taken off (a discount, a return, stock
  // coming back) is bracketed — as on Olsera's report.
  const lines = (ls: readonly PnlLine[]): Row[] =>
    ls.map((l) => ({
      kind: "line",
      key: l.key,
      label: label(l.key),
      amount: l.amount,
      items: l.items,
    }));
  return [
    { kind: "heading", label: t("pnl.revenue", "Revenue") },
    ...lines(r.revenue),
    {
      kind: "total",
      label: t("pnl.totalRevenue", "Total revenue"),
      amount: r.totalRevenue,
    },
    { kind: "heading", label: t("pnl.cogs", "Cost of goods sold (COGS)") },
    ...lines(r.cogs),
    {
      kind: "total",
      label: t("pnl.totalCogs", "Total cost of goods sold"),
      amount: r.totalCogs,
    },
    {
      kind: "grand",
      label: t("pnl.grossProfit", "Gross profit"),
      amount: r.grossProfit,
    },
    { kind: "heading", label: t("pnl.operating", "Operating expenses") },
    ...lines(r.operating),
    {
      kind: "total",
      label: t("pnl.totalOperating", "Total operating expenses"),
      amount: r.totalOperating,
    },
    {
      kind: "grand",
      label: t("pnl.operatingProfit", "EBIT"),
      amount: r.operatingProfit,
    },
    {
      kind: "heading",
      label: t("pnl.nonOperating", "Non-operating income & expenses"),
    },
    {
      kind: "subheading",
      label: t("pnl.otherIncome", "Non-operating income"),
    },
    ...lines(r.otherIncome),
    {
      kind: "subheading",
      label: t("pnl.otherExpense", "Non-operating expenses"),
    },
    ...lines(r.otherExpense),
    {
      kind: "total",
      label: t("pnl.totalOther", "Total non-operating income & expenses"),
      amount: r.totalOther,
    },
    {
      kind: "grand",
      label: t("pnl.netProfit", "Net income"),
      amount: r.netProfit,
    },
  ];
}
