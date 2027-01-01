/**
 * The P&L page's *Sales* and *Inbound* tabs — the plain ones (owner ask
 * 2026-12-09, sent with
 * Olsera's "Laporan Laba Rugi" export as the model: *"not complicated, no 6
 * liners per invoice, just the sales … from who and when, what's the cost,
 * what's the revenue, what's the profit … in a table format so they can know
 * what was sold and the profit. The potential profit if not sold yet."*).
 *
 * One table per tab (owner, the same day: *"not on the same page"* — the
 * tabs are Statement, Sales, Inbound, By month):
 * - **Sales** — one row per invoice of the period: date, invoice, customer,
 *   what was sold, revenue, cost, profit. Profit is revenue − cost, as on
 *   Olsera's report (the owner's choice, 2026-12-09): no marketplace fees or
 *   courier taken off — those stay on the Statement. Same figures as Per
 *   invoice's Sale value / COGS / Gross profit (`invoiceProfits`).
 * - **Inbound** — one row per purchase invoice dated in the period: what of
 *   it has sold (revenue, cost, profit, to date) and what has not, with its
 *   *potential profit* — the unsold units at their asking price less their
 *   cost (`InboundProfitRow.potentialProfit`; the owner put the potential
 *   profit on the inbound, 2026-12-09).
 *
 * Each table has a total row and its own Download (.xlsx / .pdf) of every
 * row, with the total.
 */
import { useMemo, useState } from "react";
import { Button, Dropdown, Flex, Input, Table, Typography, theme } from "antd";
import { DownloadOutlined, SearchOutlined } from "@ant-design/icons";
import { useTranslation } from "react-i18next";
import { DataTable } from "./DataTable";
import { PnlTableTheme } from "./PnlStatement";
import { fmtDate, fmtRp } from "../lib/format.js";
import type { InboundProfitRow } from "../lib/inboundProfit.js";
import { itemsText, type InvoiceProfitRow } from "../lib/profitLoss.js";
import {
  exportPdf,
  exportXlsx,
  type TableExportOptions,
} from "../lib/tableExport.js";
import { COLUMN, SPACE, TYPE } from "../theme/tokens";

type Fmt = "xlsx" | "pdf";

const sum = <R,>(rows: readonly R[], f: (r: R) => number): number =>
  rows.reduce((n, r) => n + f(r), 0);

export interface SalesProfitTabProps {
  /** Which tab: the invoices, or the inbounds. */
  readonly show: "sales" | "inbounds";
  readonly sales: readonly InvoiceProfitRow[];
  readonly inbounds: readonly InboundProfitRow[];
  /** Printed under the export's title: shop, period, printed at. */
  readonly headLines: () => string[];
  /** Appended to the file names: the period. */
  readonly stamp: string;
  readonly onOpenSale: (orderId: string) => void;
  readonly onOpenInbound: (poId: string) => void;
}

export function SalesProfitTab({
  show,
  sales: allSales,
  inbounds: allInbounds,
  headLines,
  stamp,
  onOpenSale,
  onOpenInbound,
}: SalesProfitTabProps) {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  /**
   * Search (owner ask 2026-12-09): narrows the table, its totals and its
   * Download alike — a sale by invoice, customer or item; an inbound by its
   * code, supplier invoice or supplier.
   */
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const sales = useMemo(
    () =>
      q === ""
        ? allSales
        : allSales.filter((r) =>
            [r.code, r.customer, itemsText(r.items)].some((x) =>
              x.toLowerCase().includes(q),
            ),
          ),
    [allSales, q],
  );
  const inbounds = useMemo(
    () =>
      q === ""
        ? allInbounds
        : allInbounds.filter((r) =>
            [r.code, r.invoice, r.supplier].some((x) =>
              (x ?? "").toLowerCase().includes(q),
            ),
          ),
    [allInbounds, q],
  );

  /** A profit: red, and minus-signed, when it is a loss. */
  const profitCell = (n: number, strong = false) => (
    <span
      style={{
        color: n < 0 ? token.colorError : undefined,
        fontWeight: strong ? 600 : undefined,
      }}
    >
      {fmtRp(n)}
    </span>
  );

  const saleTotals = useMemo(
    () => ({
      revenue: sum(sales, (r) => r.revenue),
      cost: sum(sales, (r) => r.cost),
      profit: sum(sales, (r) => r.profit),
    }),
    [sales],
  );
  const inboundTotals = useMemo(
    () => ({
      bought: sum(inbounds, (r) => r.unitsBought),
      sold: sum(inbounds, (r) => r.unitsSold),
      revenue: sum(inbounds, (r) => r.soldRevenue),
      cost: sum(inbounds, (r) => r.soldCost),
      profit: sum(inbounds, (r) => r.soldProfit),
      unsold: sum(inbounds, (r) => r.unitsInStock),
      potential: sum(inbounds, (r) => r.potentialProfit),
    }),
    [inbounds],
  );

  const write = <R,>(fmt: Fmt, opts: TableExportOptions<R>) =>
    fmt === "xlsx" ? exportXlsx<R>(opts) : exportPdf<R>(opts);

  /** Money in an export: a number in Excel (so it sums), "Rp …" in a PDF. */
  const cash = (fmt: Fmt) => (n: number) => (fmt === "xlsx" ? n : fmtRp(n));

  const exportSales = (fmt: Fmt) => {
    const m = cash(fmt);
    return write<InvoiceProfitRow>(fmt, {
      title: t("pnl.salesTitle", "Sales"),
      sheetName: t("pnl.salesTitle", "Sales"),
      filename: `laba-rugi-penjualan-${stamp}.${fmt}`,
      headLines: headLines(),
      landscape: true,
      rows: [...sales].sort((a, b) => a.at.localeCompare(b.at)),
      columns: [
        {
          key: "at",
          title: t("pnl.date", "Date"),
          width: 12,
          value: (r) => fmtDate(r.at),
        },
        {
          key: "code",
          title: t("pnl.invoiceNo", "Invoice"),
          width: 20,
          value: (r) => r.code,
        },
        {
          key: "customer",
          title: t("pnl.customer", "Customer"),
          width: 24,
          pdfWeight: 1.2,
          value: (r) => r.customer,
        },
        {
          key: "items",
          title: t("pnl.itemsSold", "Items sold"),
          width: 48,
          pdfWeight: 2.4,
          value: (r) => itemsText(r.items),
        },
        {
          key: "revenue",
          title: t("pnl.revenue", "Revenue"),
          numeric: true,
          value: (r) => m(r.revenue),
        },
        {
          key: "cost",
          title: t("pnl.cost", "Cost"),
          numeric: true,
          value: (r) => m(r.cost),
        },
        {
          key: "profit",
          title: t("pnl.profit", "Profit"),
          numeric: true,
          value: (r) => m(r.profit),
        },
      ],
      totals: {
        items: t("pnl.total", "Total"),
        revenue: m(saleTotals.revenue),
        cost: m(saleTotals.cost),
        profit: m(saleTotals.profit),
      },
    });
  };

  const exportInbounds = (fmt: Fmt) => {
    const m = cash(fmt);
    return write<InboundProfitRow>(fmt, {
      title: t("pnl.inboundTitle", "Inbound — sold and not sold yet"),
      sheetName: t("pnl.tabInbounds", "Per inbound"),
      filename: `laba-rugi-inbound-${stamp}.${fmt}`,
      headLines: headLines(),
      landscape: true,
      rows: [...inbounds].sort((a, b) => a.date.localeCompare(b.date)),
      columns: [
        {
          key: "date",
          title: t("pnl.date", "Date"),
          width: 12,
          value: (r) => fmtDate(r.date),
        },
        {
          key: "code",
          title: t("pnl.inbound", "Inbound"),
          width: 20,
          value: (r) => r.code,
        },
        {
          key: "supplier",
          title: t("pnl.supplier", "Supplier"),
          width: 24,
          pdfWeight: 1.4,
          value: (r) => r.supplier,
        },
        {
          key: "bought",
          title: t("pnl.unitsBought", "Bought"),
          numeric: true,
          width: 9,
          value: (r) => r.unitsBought,
        },
        {
          key: "sold",
          title: t("pnl.unitsSoldShort", "Sold"),
          numeric: true,
          width: 9,
          value: (r) => r.unitsSold,
        },
        {
          key: "revenue",
          title: t("pnl.revenue", "Revenue"),
          numeric: true,
          value: (r) => m(r.soldRevenue),
        },
        {
          key: "cost",
          title: t("pnl.cost", "Cost"),
          numeric: true,
          value: (r) => m(r.soldCost),
        },
        {
          key: "profit",
          title: t("pnl.profit", "Profit"),
          numeric: true,
          value: (r) => m(r.soldProfit),
        },
        {
          key: "unsold",
          title: t("pnl.notSoldYet", "Not sold yet"),
          numeric: true,
          width: 11,
          value: (r) => r.unitsInStock,
        },
        {
          key: "potential",
          title: t("pnl.potentialProfit", "Potential profit"),
          numeric: true,
          value: (r) => m(r.potentialProfit),
        },
      ],
      totals: {
        supplier: t("pnl.total", "Total"),
        bought: inboundTotals.bought,
        sold: inboundTotals.sold,
        revenue: m(inboundTotals.revenue),
        cost: m(inboundTotals.cost),
        profit: m(inboundTotals.profit),
        unsold: inboundTotals.unsold,
        potential: m(inboundTotals.potential),
      },
    });
  };

  const heading = (
    title: string,
    note: string,
    disabled: boolean,
    onExport: (fmt: Fmt) => void,
    placeholder: string,
  ) => (
    <Flex justify="space-between" align="flex-end" gap={SPACE.sm} wrap>
      <Flex vertical gap={0}>
        <Typography.Title level={5} style={{ margin: 0 }}>
          {title}
        </Typography.Title>
        <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
          {note}
        </Typography.Text>
      </Flex>
      <Flex gap={SPACE.sm} wrap>
        <Input
          allowClear
          prefix={<SearchOutlined />}
          placeholder={placeholder}
          aria-label={placeholder}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ width: 280 }}
        />
        <Dropdown
          disabled={disabled}
          trigger={["click"]}
          menu={{
            items: [
              { key: "xlsx", label: t("pnl.formatXlsx", "Excel (.xlsx)") },
              { key: "pdf", label: t("pnl.formatPdf", "PDF (.pdf)") },
            ],
            onClick: ({ key }) => onExport(key as Fmt),
          }}
        >
          <Button icon={<DownloadOutlined />} disabled={disabled}>
            {t("pnl.download", "Download")}
          </Button>
        </Dropdown>
      </Flex>
    </Flex>
  );

  const money = (title: string, key: string) => ({
    title,
    key,
    align: "right" as const,
    width: COLUMN.money,
  });

  return (
    <Flex vertical gap={SPACE.lg}>
      {show === "sales" && (
        <Flex vertical gap={SPACE.sm} data-testid="pnl-sales">
          {heading(
            t("pnl.salesTitle", "Sales"),
            t(
              "pnl.salesNote",
              "{{n}} invoices · Revenue {{revenue}} · Cost {{cost}} · Profit {{profit}}",
              {
                n: sales.length,
                revenue: fmtRp(saleTotals.revenue),
                cost: fmtRp(saleTotals.cost),
                profit: fmtRp(saleTotals.profit),
              },
            ),
            sales.length === 0,
            exportSales,
            t("pnl.searchSales", "Search invoice, customer or item"),
          )}
          <PnlTableTheme>
            <DataTable<InvoiceProfitRow>
              size="small"
              lazy
              rowKey="orderId"
              dataSource={sales}
              locale={{
                emptyText: q
                  ? t("pnl.noMatch", "Nothing matches the search.")
                  : t("pnl.noSales", "No sale was recorded in this period."),
              }}
              columns={[
                {
                  title: t("pnl.date", "Date"),
                  key: "at",
                  width: COLUMN.date,
                  render: (_, r) => fmtDate(r.at),
                },
                {
                  title: t("pnl.invoiceNo", "Invoice"),
                  key: "code",
                  width: COLUMN.code,
                  render: (_, r) => (
                    <Button
                      type="link"
                      size="small"
                      style={{ paddingInline: 0 }}
                      onClick={() => onOpenSale(r.orderId)}
                    >
                      {r.code}
                    </Button>
                  ),
                },
                {
                  title: t("pnl.customer", "Customer"),
                  key: "customer",
                  width: 200,
                  ellipsis: true,
                  render: (_, r) => r.customer || "—",
                },
                {
                  title: t("pnl.itemsSold", "Items sold"),
                  key: "items",
                  render: (_, r) => itemsText(r.items) || "—",
                },
                {
                  ...money(t("pnl.revenue", "Revenue"), "revenue"),
                  render: (_, r) => fmtRp(r.revenue),
                },
                {
                  ...money(t("pnl.cost", "Cost"), "cost"),
                  render: (_, r) => fmtRp(r.cost),
                },
                {
                  ...money(t("pnl.profit", "Profit"), "profit"),
                  render: (_, r) => profitCell(r.profit, true),
                },
              ]}
              summary={() =>
                sales.length === 0 ? null : (
                  <Table.Summary fixed="bottom">
                    <Table.Summary.Row style={{ fontWeight: 600 }}>
                      <Table.Summary.Cell index={0} colSpan={4}>
                        {t("pnl.total", "Total")}
                      </Table.Summary.Cell>
                      <Table.Summary.Cell index={4} align="right">
                        {fmtRp(saleTotals.revenue)}
                      </Table.Summary.Cell>
                      <Table.Summary.Cell index={5} align="right">
                        {fmtRp(saleTotals.cost)}
                      </Table.Summary.Cell>
                      <Table.Summary.Cell index={6} align="right">
                        {profitCell(saleTotals.profit, true)}
                      </Table.Summary.Cell>
                    </Table.Summary.Row>
                  </Table.Summary>
                )
              }
            />
          </PnlTableTheme>
        </Flex>
      )}

      {show === "inbounds" && (
        <Flex vertical gap={SPACE.sm} data-testid="pnl-sales-inbounds">
          {heading(
            t("pnl.inboundTitle", "Inbound — sold and not sold yet"),
            t(
              "pnl.inboundNote",
              "Purchases dated in this period, with every sale of their units to date. Potential profit = the units not sold yet at their selling price, less their cost.",
            ),
            inbounds.length === 0,
            exportInbounds,
            t("pnl.searchInbound", "Search an inbound or supplier"),
          )}
          <PnlTableTheme>
            <DataTable<InboundProfitRow>
              size="small"
              lazy
              rowKey="poId"
              dataSource={inbounds}
              locale={{
                emptyText: q
                  ? t("pnl.noMatch", "Nothing matches the search.")
                  : t(
                      "pnl.noInbounds",
                      "No inbound was received in this period.",
                    ),
              }}
              columns={[
                {
                  title: t("pnl.date", "Date"),
                  key: "date",
                  width: COLUMN.date,
                  render: (_, r) => fmtDate(r.date),
                },
                {
                  title: t("pnl.inbound", "Inbound"),
                  key: "code",
                  width: COLUMN.code,
                  render: (_, r) => (
                    <Button
                      type="link"
                      size="small"
                      style={{ paddingInline: 0 }}
                      onClick={() => onOpenInbound(r.poId)}
                    >
                      {r.code}
                    </Button>
                  ),
                },
                {
                  title: t("pnl.supplier", "Supplier"),
                  key: "supplier",
                  ellipsis: true,
                  render: (_, r) => r.supplier || "—",
                },
                {
                  title: t("pnl.unitsSoldOf", "Sold"),
                  key: "sold",
                  align: "right",
                  width: 90,
                  render: (_, r) => `${r.unitsSold} / ${r.unitsBought}`,
                },
                {
                  ...money(t("pnl.revenue", "Revenue"), "revenue"),
                  render: (_, r) => fmtRp(r.soldRevenue),
                },
                {
                  ...money(t("pnl.cost", "Cost"), "cost"),
                  render: (_, r) => fmtRp(r.soldCost),
                },
                {
                  ...money(t("pnl.profit", "Profit"), "profit"),
                  render: (_, r) => profitCell(r.soldProfit, true),
                },
                {
                  title: t("pnl.notSoldYet", "Not sold yet"),
                  key: "unsold",
                  align: "right",
                  width: 110,
                  render: (_, r) => r.unitsInStock,
                },
                {
                  ...money(
                    t("pnl.potentialProfit", "Potential profit"),
                    "potential",
                  ),
                  render: (_, r) =>
                    r.unitsInStock === 0 ? "—" : profitCell(r.potentialProfit),
                },
              ]}
              summary={() =>
                inbounds.length === 0 ? null : (
                  <Table.Summary fixed="bottom">
                    <Table.Summary.Row style={{ fontWeight: 600 }}>
                      <Table.Summary.Cell index={0} colSpan={3}>
                        {t("pnl.total", "Total")}
                      </Table.Summary.Cell>
                      <Table.Summary.Cell index={3} align="right">
                        {`${inboundTotals.sold} / ${inboundTotals.bought}`}
                      </Table.Summary.Cell>
                      <Table.Summary.Cell index={4} align="right">
                        {fmtRp(inboundTotals.revenue)}
                      </Table.Summary.Cell>
                      <Table.Summary.Cell index={5} align="right">
                        {fmtRp(inboundTotals.cost)}
                      </Table.Summary.Cell>
                      <Table.Summary.Cell index={6} align="right">
                        {profitCell(inboundTotals.profit, true)}
                      </Table.Summary.Cell>
                      <Table.Summary.Cell index={7} align="right">
                        {inboundTotals.unsold}
                      </Table.Summary.Cell>
                      <Table.Summary.Cell index={8} align="right">
                        {profitCell(inboundTotals.potential)}
                      </Table.Summary.Cell>
                    </Table.Summary.Row>
                  </Table.Summary>
                )
              }
            />
          </PnlTableTheme>
        </Flex>
      )}
    </Flex>
  );
}
