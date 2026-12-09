/**
 * Profit & Loss — Laba Rugi (owner ask 2026-10-23), laid out after Olsera
 * Akunting's report: shop and period on top, then each section's lines, what
 * is taken off in brackets, and a total under each. No account codes (owner,
 * the same day). The arithmetic is `lib/profitLoss.ts`; this file draws it.
 *
 * The tabs (owner, the same day, and since):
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
  Dropdown,
  Modal,
  Radio,
  Row as AntRow,
  Segmented,
  Tabs,
  Button,
  Typography,
  theme,
} from "antd";
import { DownloadOutlined, WarningOutlined } from "@ant-design/icons";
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
  useMarketplaceNotes,
  usePnlLineLabel,
  usePnlSummaryLabel,
  type PnlRow,
} from "../../components/PnlStatement";
import { PageContainer } from "../../components/PageContainer";
import { ProTable } from "../../components/ProTable";
import { TimeSeriesChart } from "../../components/TimeSeriesChart";
import { useDb } from "../../mock/store.js";
import { fmtDate, fmtRp } from "../../lib/format.js";
import {
  inboundProfits,
  type InboundProfitRow,
} from "../../lib/inboundProfit.js";
import {
  invoiceProfits,
  type InvoiceProfitRow,
  monthPeriod,
  type MonthFigures,
  monthlyProfitLoss,
  pnlSummary,
  profitLoss,
  unitProfits,
  type Period,
  type PnlItem,
  type PnlLine,
  type PnlSummaryKey,
  type ProfitLoss,
  type UnitProfitRow,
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
type Tab = "statement" | "units" | "invoices" | "inbounds" | "months";

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;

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
  const marketplaceNotes = useMarketplaceNotes();
  /** What of a sale's Collected a marketplace holds, every channel added. */
  const heldOf = (r: InvoiceProfitRow, k: "inBalance" | "awaiting") =>
    r.marketplace.reduce((n, m) => n + m[k], 0);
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
  const perUnit = useMemo(() => unitProfits(db, period), [db, period]);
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

  const unitsTab = (
    <ProTable<UnitProfitRow>
      lazy
      persistKey="pnl.perUnit"
      rowKey="skuId"
      dataSource={perUnit}
      searchPlaceholder={t("pnl.searchProduct", "Search a product")}
      locale={{
        emptyText: t("pnl.noSales", "No sale was recorded in this period."),
      }}
      columns={[
        {
          title: t("pnl.product", "Product"),
          key: "name",
          dataIndex: "name",
          searchable: true,
          sortValue: (r) => r.name,
        },
        {
          title: t("pnl.sold", "Sold"),
          key: "sold",
          dataIndex: "sold",
          align: "right",
          width: COLUMN.qty,
          sortValue: (r) => r.sold,
        },
        {
          title: t("pnl.revenue", "Revenue"),
          key: "revenue",
          align: "right",
          width: COLUMN.money,
          sortValue: (r) => r.revenue,
          render: (_, r) => fmtRp(r.revenue),
        },
        {
          title: t("pnl.cost", "Cost"),
          key: "cost",
          align: "right",
          width: COLUMN.money,
          sortValue: (r) => r.cost,
          render: (_, r) => fmtRp(r.cost),
        },
        {
          title: t("pnl.profit", "Profit"),
          key: "profit",
          align: "right",
          width: COLUMN.money,
          sortValue: (r) => r.profit,
          render: (_, r) => fmtPnl(r.profit),
        },
        {
          title: t("pnl.perUnit", "Average profit per unit"),
          key: "perUnit",
          align: "right",
          width: COLUMN.money + 40,
          sortValue: (r) => r.perUnit,
          render: (_, r) => <strong>{fmtPnl(r.perUnit)}</strong>,
        },
        {
          title: t("pnl.margin", "Margin"),
          key: "margin",
          align: "right",
          width: COLUMN.qty,
          sortValue: (r) => r.margin,
          render: (_, r) => `${(r.margin * 100).toFixed(1)}%`,
        },
      ]}
    />
  );

  /** A table's rows, written as .xlsx or .pdf — what the list shows. */
  const exportRows = <R,>(
    fmt: "xlsx" | "pdf",
    name: string,
    title: string,
    rows: readonly R[],
    columns: TableExportOptions<R>["columns"],
  ) =>
    (fmt === "xlsx" ? exportXlsx<R> : exportPdf<R>)({
      title,
      sheetName: title,
      filename: `${name}-${stamp}.${fmt}`,
      headLines: headLines(),
      landscape: true,
      columns,
      rows,
    });

  const invoicesTab = (
    <ProTable<InvoiceProfitRow>
      lazy
      persistKey="pnl.perInvoice"
      rowKey="orderId"
      dataSource={invoiceRows}
      searchPlaceholder={t("pnl.searchInvoice", "Search a sale or customer")}
      locale={{
        emptyText: t("pnl.noSales", "No sale was recorded in this period."),
      }}
      extra={(_, shown) => (
        <ExportMenu
          disabled={shown.length === 0}
          onExport={(fmt) =>
            exportRows(
              fmt,
              "laba-rugi-per-faktur",
              t("pnl.tabInvoices", "Per invoice"),
              shown,
              [
                {
                  key: "code",
                  title: t("pnl.ref", "Transaction"),
                  width: 22,
                  value: (r) => r.code,
                },
                {
                  key: "at",
                  title: t("pnl.date", "Date"),
                  width: 14,
                  value: (r) => fmtDate(r.at),
                },
                {
                  key: "customer",
                  title: t("pnl.customer", "Customer"),
                  width: 24,
                  pdfWeight: 1.4,
                  value: (r) => r.customer,
                },
                {
                  key: "revenue",
                  title: t("invoicePnl.saleValue", "Sale value"),
                  numeric: true,
                  value: (r) => fmtRp(r.revenue),
                },
                {
                  key: "cost",
                  title: t("pnl.cogsShort", "COGS"),
                  numeric: true,
                  value: (r) => fmtRp(r.cost),
                },
                {
                  key: "profit",
                  title: t("pnl.grossProfit", "Gross profit"),
                  numeric: true,
                  value: (r) => fmtPnl(r.profit),
                },
                {
                  key: "costs",
                  title: t("invoicePnl.costs", "Selling costs"),
                  numeric: true,
                  value: (r) => fmtRp(r.costs),
                },
                {
                  key: "net",
                  title: t("pnl.projectedProfit", "Projected profit"),
                  numeric: true,
                  value: (r) => fmtPnl(r.netProfit),
                },
                {
                  key: "margin",
                  title: t("pnl.margin", "Margin"),
                  numeric: true,
                  width: 10,
                  value: (r) => pct(r.netMargin),
                },
                {
                  key: "collected",
                  title: t("pnl.collected", "Collected"),
                  numeric: true,
                  value: (r) => fmtRp(r.collected),
                },
                {
                  key: "outstanding",
                  title: t("invoicePnl.outstanding", "Outstanding"),
                  numeric: true,
                  value: (r) => fmtRp(r.outstanding),
                },
                {
                  key: "realised",
                  title: t("pnl.realisedProfit", "Realised profit"),
                  numeric: true,
                  value: (r) => fmtPnl(r.realisedProfit),
                },
                {
                  key: "inBalance",
                  title: t(
                    "pnl.inMarketplaceBalance",
                    "In marketplace balance",
                  ),
                  numeric: true,
                  value: (r) => fmtRp(heldOf(r, "inBalance")),
                },
                ...(shown.some((r) => heldOf(r, "awaiting") > 0)
                  ? [
                      {
                        key: "awaiting",
                        title: t("pnl.awaitingReleaseCol", "Awaiting release"),
                        numeric: true,
                        value: (r: InvoiceProfitRow) =>
                          fmtRp(heldOf(r, "awaiting")),
                      },
                    ]
                  : []),
              ],
            )
          }
        />
      )}
      columns={[
        {
          title: t("pnl.ref", "Transaction"),
          key: "code",
          dataIndex: "code",
          width: COLUMN.code,
          searchable: true,
          sortValue: (r) => r.code,
          render: (_, r) => (
            <Button
              type="link"
              size="small"
              style={{ paddingInline: 0 }}
              aria-label={t("inboundPnl.openSale", "Open the P&L of {{code}}", {
                code: r.code,
              })}
              onClick={() => openInvoice(r.orderId, "pnl")}
            >
              {r.code}
            </Button>
          ),
        },
        {
          title: t("pnl.date", "Date"),
          key: "at",
          width: COLUMN.date,
          defaultSortOrder: "descend",
          sortValue: (r) => Date.parse(r.at),
          render: (_, r) => fmtDate(r.at),
        },
        {
          title: t("pnl.customer", "Customer"),
          key: "customer",
          dataIndex: "customer",
          searchable: true,
          sortValue: (r) => r.customer,
        },
        {
          title: t("invoicePnl.saleValue", "Sale value"),
          key: "revenue",
          align: "right",
          width: COLUMN.money,
          sortValue: (r) => r.revenue,
          render: (_, r) => fmtRp(r.revenue),
        },
        {
          title: t("pnl.cogsShort", "COGS"),
          key: "cost",
          align: "right",
          width: COLUMN.money,
          sortValue: (r) => r.cost,
          render: (_, r) => fmtRp(r.cost),
        },
        {
          title: t("pnl.grossProfit", "Gross profit"),
          key: "profit",
          align: "right",
          width: COLUMN.money,
          sortValue: (r) => r.profit,
          render: (_, r) => fmtPnl(r.profit),
        },
        {
          title: t("invoicePnl.costs", "Selling costs"),
          key: "costs",
          align: "right",
          width: COLUMN.money,
          sortValue: (r) => r.costs,
          render: (_, r) => fmtRp(r.costs),
        },
        {
          title: t("pnl.projectedProfit", "Projected profit"),
          key: "net",
          align: "right",
          width: COLUMN.money + 8,
          sortValue: (r) => r.netProfit,
          render: (_, r) => (
            <Flex vertical gap={0} align="flex-end">
              <strong>{fmtPnl(r.netProfit)}</strong>
              <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
                {t("inboundPnl.marginNote", "margin {{pct}}", {
                  pct: pct(r.netMargin),
                })}
              </Typography.Text>
            </Flex>
          ),
        },
        {
          title: t("pnl.realisedCollected", "Realised profit (collected)"),
          key: "realised",
          align: "right",
          width: COLUMN.money + 8,
          sortValue: (r) => r.realisedProfit,
          render: (_, r) => (
            <Flex vertical gap={0} align="flex-end">
              <strong>{fmtPnl(r.realisedProfit)}</strong>
              <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
                {r.outstanding > 0
                  ? t("pnl.outstandingNote", "{{amount}} outstanding", {
                      amount: fmtRp(r.outstanding),
                    })
                  : t("invoicePnl.paidInFull", "Paid in full")}
              </Typography.Text>
              {marketplaceNotes(r.marketplace, true).map((line) => (
                <Typography.Text
                  key={line}
                  type="secondary"
                  style={{ fontSize: TYPE.sm }}
                >
                  {line}
                </Typography.Text>
              ))}
            </Flex>
          ),
        },
      ]}
    />
  );

  /** "3 units", or "3 units · 10 pcs" when the invoice had counted lines. */
  const boughtText = (r: InboundProfitRow) =>
    r.piecesBought > 0
      ? t("pnl.unitsAndPieces", "{{units}} units · {{pieces}} pcs", {
          units: r.unitsBought,
          pieces: r.piecesBought,
        })
      : String(r.unitsBought);

  const inboundsTab = (
    <Flex vertical gap={SPACE.sm}>
      <Typography.Text type="secondary">
        {t(
          "pnl.inboundRule",
          "Inbounds dated in this period, with all sales of their units to date; projected profit values units in stock at their current selling price.",
        )}
      </Typography.Text>
      <ProTable<InboundProfitRow>
        lazy
        persistKey="pnl.perInbound"
        rowKey="poId"
        dataSource={inboundRows}
        searchPlaceholder={t(
          "pnl.searchInbound",
          "Search an inbound or supplier",
        )}
        locale={{
          emptyText: t(
            "pnl.noInbounds",
            "No inbound was received in this period.",
          ),
        }}
        extra={(_, shown) => (
          <ExportMenu
            disabled={shown.length === 0}
            onExport={(fmt) =>
              exportRows(
                fmt,
                "laba-rugi-per-inbound",
                t("pnl.tabInbounds", "Per inbound"),
                shown,
                [
                  {
                    key: "code",
                    title: t("pnl.inbound", "Inbound"),
                    width: 22,
                    value: (r) => r.code,
                  },
                  {
                    key: "supplier",
                    title: t("pnl.supplier", "Supplier"),
                    width: 22,
                    pdfWeight: 1.4,
                    value: (r) => r.supplier,
                  },
                  {
                    key: "date",
                    title: t("pnl.date", "Date"),
                    width: 14,
                    value: (r) => fmtDate(r.date),
                  },
                  {
                    key: "bought",
                    title: t("inboundPnl.qtyPurchased", "Qty purchased"),
                    numeric: true,
                    width: 12,
                    value: (r) => boughtText(r),
                  },
                  {
                    key: "totalCost",
                    title: t("inboundPnl.purchaseCost", "Purchase cost"),
                    numeric: true,
                    value: (r) => fmtRp(r.totalCost),
                  },
                  {
                    key: "sold",
                    title: t("pnl.unitsSold", "Units sold"),
                    numeric: true,
                    width: 8,
                    value: (r) => r.unitsSold,
                  },
                  {
                    key: "revenue",
                    title: t("pnl.revenue", "Revenue"),
                    numeric: true,
                    value: (r) => fmtRp(r.soldRevenue),
                  },
                  {
                    key: "soldCost",
                    title: t("pnl.cogsShort", "COGS"),
                    numeric: true,
                    value: (r) => fmtRp(r.soldCost),
                  },
                  {
                    key: "losses",
                    title: t("inboundPnl.losses", "Write-downs & write-offs"),
                    numeric: true,
                    value: (r) => fmtRp(r.losses),
                  },
                  {
                    key: "net",
                    title: t("pnl.realisedProfit", "Realised profit"),
                    numeric: true,
                    value: (r) => fmtPnl(r.netProfit),
                  },
                  {
                    key: "margin",
                    title: t("pnl.margin", "Margin"),
                    numeric: true,
                    width: 10,
                    value: (r) => pct(r.margin),
                  },
                  {
                    key: "projected",
                    title: t("pnl.projectedProfit", "Projected profit"),
                    numeric: true,
                    value: (r) => fmtPnl(r.projectedProfit),
                  },
                  {
                    key: "projectedMargin",
                    title: t("pnl.projectedMargin", "Projected margin"),
                    numeric: true,
                    width: 10,
                    value: (r) => pct(r.projectedMargin),
                  },
                  {
                    key: "unpriced",
                    title: t(
                      "pnl.unpricedUnits",
                      "Units without selling price",
                    ),
                    numeric: true,
                    width: 10,
                    value: (r) => r.unpriced,
                  },
                  {
                    key: "held",
                    title: t("pnl.inStock", "In stock"),
                    numeric: true,
                    width: 8,
                    value: (r) => r.unitsInStock,
                  },
                  {
                    key: "heldCost",
                    title: t("pnl.stockCost", "Stock at cost"),
                    numeric: true,
                    value: (r) => fmtRp(r.inStockCost),
                  },
                  {
                    key: "earned",
                    title: t("pnl.capitalRecovered", "Capital recovered"),
                    numeric: true,
                    width: 10,
                    value: (r) => pct(r.earnedBack),
                  },
                ],
              )
            }
          />
        )}
        columns={[
          // 2026-12-09: nine columns at 1512px — the date under the code
          // (its sort is the column's), Projected profit beside Realised.
          {
            title: t("pnl.inbound", "Inbound"),
            key: "code",
            dataIndex: "code",
            width: COLUMN.code,
            searchable: true,
            searchValue: (r) => `${r.code} ${r.invoice}`,
            defaultSortOrder: "descend",
            sortValue: (r) => `${r.date} ${r.code}`,
            render: (_, r) => (
              <Flex vertical gap={0} align="flex-start">
                <Button
                  type="link"
                  size="small"
                  style={{ paddingInline: 0 }}
                  aria-label={t("pnl.openInbound", "Open the P&L of {{code}}", {
                    code: r.code,
                  })}
                  onClick={() => setInboundOf(r.poId)}
                >
                  {r.code}
                </Button>
                <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
                  {fmtDate(r.date)}
                </Typography.Text>
                {r.missingCost > 0 && (
                  <Typography.Text type="warning" style={{ fontSize: TYPE.sm }}>
                    <WarningOutlined />{" "}
                    {t("pnl.inboundCostMissing", "Cost not recorded")}
                  </Typography.Text>
                )}
                {r.hasCounted && (
                  <Typography.Text
                    type="secondary"
                    style={{ fontSize: TYPE.sm }}
                  >
                    {t("pnl.inboundCounted", "Counted products excluded")}
                  </Typography.Text>
                )}
              </Flex>
            ),
          },
          {
            title: t("pnl.supplier", "Supplier"),
            key: "supplier",
            dataIndex: "supplier",
            searchable: true,
            sortValue: (r) => r.supplier,
          },
          {
            title: t("inboundPnl.purchaseCost", "Purchase cost"),
            key: "bought",
            align: "right",
            width: COLUMN.money,
            sortValue: (r) => r.totalCost,
            render: (_, r) => (
              <Flex vertical gap={0} align="flex-end">
                <Typography.Text>{fmtRp(r.totalCost)}</Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
                  {boughtText(r)}
                </Typography.Text>
              </Flex>
            ),
          },
          {
            title: t("pnl.revenue", "Revenue"),
            key: "revenue",
            align: "right",
            width: COLUMN.money,
            sortValue: (r) => r.soldRevenue,
            render: (_, r) => (
              <Flex vertical gap={0} align="flex-end">
                <Typography.Text>{fmtRp(r.soldRevenue)}</Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
                  {t("pnl.unitsSoldNote", "{{n}} sold", { n: r.unitsSold })}
                </Typography.Text>
              </Flex>
            ),
          },
          {
            title: t("pnl.cogsShort", "COGS"),
            key: "soldCost",
            align: "right",
            width: COLUMN.money,
            sortValue: (r) => r.soldCost,
            render: (_, r) => (
              <Flex vertical gap={0} align="flex-end">
                <Typography.Text>{fmtRp(r.soldCost)}</Typography.Text>
                {r.losses !== 0 && (
                  <Typography.Text
                    type="secondary"
                    style={{ fontSize: TYPE.sm }}
                  >
                    {t("inboundPnl.lossesNote", "+ {{amount}} write-downs", {
                      amount: fmtRp(r.losses),
                    })}
                  </Typography.Text>
                )}
              </Flex>
            ),
          },
          {
            title: t("pnl.realisedProfit", "Realised profit"),
            key: "net",
            align: "right",
            width: COLUMN.money + 8,
            sortValue: (r) => r.netProfit,
            render: (_, r) => (
              <Flex vertical gap={0} align="flex-end">
                <strong>{fmtPnl(r.netProfit)}</strong>
                <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
                  {t("inboundPnl.marginNote", "margin {{pct}}", {
                    pct: pct(r.margin),
                  })}
                </Typography.Text>
              </Flex>
            ),
          },
          {
            title: t("pnl.projectedProfit", "Projected profit"),
            key: "projected",
            align: "right",
            width: COLUMN.money + 8,
            sortValue: (r) => r.projectedProfit,
            render: (_, r) => (
              <Flex vertical gap={0} align="flex-end">
                <strong>{fmtPnl(r.projectedProfit)}</strong>
                <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
                  {t("inboundPnl.marginNote", "margin {{pct}}", {
                    pct: pct(r.projectedMargin),
                  })}
                </Typography.Text>
                {r.unpriced > 0 && (
                  <Typography.Text type="warning" style={{ fontSize: TYPE.sm }}>
                    <WarningOutlined />{" "}
                    {t("pnl.unpricedNote", "{{n}} without selling price", {
                      n: r.unpriced,
                    })}
                  </Typography.Text>
                )}
              </Flex>
            ),
          },
          {
            title: t("pnl.inStock", "In stock"),
            key: "held",
            align: "right",
            width: COLUMN.money,
            sortValue: (r) => r.inStockCost,
            render: (_, r) => (
              <Flex vertical gap={0} align="flex-end">
                <Typography.Text>{fmtRp(r.inStockCost)}</Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
                  {r.unitsInStock === 1
                    ? t("inboundPnl.oneUnit", "1 unit")
                    : t("inboundPnl.unitsCount", "{{n}} units", {
                        n: r.unitsInStock,
                      })}
                </Typography.Text>
              </Flex>
            ),
          },
          {
            title: t("pnl.capitalRecovered", "Capital recovered"),
            key: "earned",
            align: "right",
            width: COLUMN.qty,
            sortValue: (r) => r.earnedBack,
            render: (_, r) => pct(r.earnedBack),
          },
        ]}
      />
    </Flex>
  );

  const monthsTab = (
    <Flex vertical gap={SPACE.md}>
      <Card>
        <TimeSeriesChart
          categories={months.map((m) => dayjs(m.month).format("MMM YY"))}
          // The summary's six, in its order (2026-12-09); the two costs
          // start switched off (see the file's head).
          series={monthFigures.map((f) => ({
            key: f.key,
            label: summaryLabel(f.key),
            values: months.map(f.value),
          }))}
          defaultHidden={["cogs", "operating"]}
          format={fmtRp}
          formatTick={fmtShort}
          height={320}
        />
      </Card>
      <div data-testid="pnl-months-table">
        <PnlTableTheme>
          <DataTable
            size="small"
            rowKey={(m) => m.month.toISOString()}
            paginated={false}
            dataSource={[...months].reverse()}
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
                // Costs in brackets, as on the statement.
                render: (_: unknown, m: MonthFigures) =>
                  fmtPnl(f.deduct ? -f.value(m) : f.value(m)),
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
              key: "units",
              label: t("pnl.tabUnits", "Profit per unit"),
              children: unitsTab,
            },
            {
              key: "invoices",
              label: t("pnl.tabInvoices", "Per invoice"),
              children: invoicesTab,
            },
            {
              key: "inbounds",
              label: t("pnl.tabInbounds", "Per inbound"),
              children: inboundsTab,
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

/** A tab's own Export: what its list shows, as .xlsx or .pdf. */
function ExportMenu({
  disabled,
  onExport,
}: {
  readonly disabled: boolean;
  readonly onExport: (fmt: "xlsx" | "pdf") => void;
}) {
  const { t } = useTranslation();
  return (
    <Dropdown
      disabled={disabled}
      trigger={["click"]}
      menu={{
        items: [
          { key: "xlsx", label: t("pnl.formatXlsx", "Excel (.xlsx)") },
          { key: "pdf", label: t("pnl.formatPdf", "PDF (.pdf)") },
        ],
        onClick: ({ key }) => onExport(key as "xlsx" | "pdf"),
      }}
    >
      <Button icon={<DownloadOutlined />} disabled={disabled}>
        {t("pnl.exportShown", "Export what is shown")}
      </Button>
    </Dropdown>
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
