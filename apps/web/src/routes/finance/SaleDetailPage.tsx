/**
 * One sales invoice on a page of its own (owner ask 2026-12-09: *"for the
 * invoice, we can just click it in the history of transaction, and it will
 * actually open up a new page like inbound, not like a popup when seeing the
 * receipt"*). `/finance/transactions/:orderId`, reached from Transaction
 * History's order number (a real link, so Cmd/Ctrl-click opens a tab).
 *
 * Laid out like `InboundDetailPage`: the back arrow and the sale's code as
 * the title, the actions on the right — *Print invoice* opens the printable
 * faktur (`InvoiceModal`, the receipt icon's popup — printing is unchanged)
 * and *Edit transaction* / *Request edit* is `EditTransactionModal`, an
 * approver's edit or anybody else's request exactly as on the list.
 *
 * Finance accounts (`canViewFinance`, the faktur's own check) get *Invoice |
 * Profit & loss*; the P&L is `SaleProfitLossView` with its KPI row (Sale
 * value · Realised profit · Projected profit · Outstanding). `?view=pnl`
 * opens on it — the inbound P&L's sale links ask for that. Everybody else
 * only ever sees the invoice.
 *
 * The invoice face is the sale on screen, in antd rather than the paper's
 * plain HTML so it reads on a phone: details, items with serials (the
 * returned ones marked), the totals, payments with their state and what is
 * collected and outstanding (`saleCollection`, the P&L's own figures) —
 * with what of Collected is in, or awaiting release from, a marketplace's
 * balance under it (owner 2026-12-09: *"Collected, but give note still in
 * Shopee balance"*) — and the returns. A sale not in this store's data — another store's, or none —
 * is the usual 404.
 */
import { useState, type ReactNode } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Button, Card, Flex, Result, Segmented, Typography } from "antd";
import { EditOutlined, PrinterOutlined } from "@ant-design/icons";
import { useTranslation } from "react-i18next";
import { DataTable } from "../../components/DataTable";
import { InvoiceModal } from "../../components/Invoice";
import { PageContainer } from "../../components/PageContainer";
import {
  PnlTableTheme,
  StatusDot,
  useMarketplaceNotes,
} from "../../components/PnlStatement";
import { SaleProfitLossView } from "../../components/SaleProfitLossView";
import { ChangeRequestedTag } from "../../components/ChangeRequestParts";
import { useCanApprove } from "../../hooks/useCanApprove.js";
import {
  pendingFor,
  usePendingChangeRequests,
} from "../../hooks/useChangeRequests.js";
import { useStaff } from "../../hooks/useStaff.js";
import { labelOf, ORDER_SOURCE } from "../../i18n/enumLabels.js";
import { customerLabel } from "../../lib/customers.js";
import { fmtDate, fmtDateTime, fmtNone, fmtRp } from "../../lib/format.js";
import { saleMarketplaceMoney } from "../../lib/marketplacePot.js";
import { saleCollection } from "../../lib/profitLoss.js";
import { paymentsOf } from "../../lib/salePayments.js";
import { paymentRefOf, returnedSerials } from "../../lib/saleStatus.js";
import { useDb } from "../../mock/store.js";
import { COLUMN, SPACE, TYPE } from "../../theme/tokens";
import { EditTransactionModal } from "./EditTransactionModal";

type Face = "invoice" | "pnl";

interface ItemRow {
  readonly key: string;
  readonly product: string;
  readonly serial?: string;
  readonly qty: number;
  /** Listed price per piece (never below what it was charged). */
  readonly price: number;
  readonly discount: number;
  readonly amount: number;
  readonly returned: boolean;
}

interface PaymentRow {
  readonly key: string;
  readonly at: string;
  readonly method: string;
  readonly state: "SETTLED" | "PENDING" | "DUE" | "REFUND";
  readonly dueAt?: string;
  readonly amount: number;
}

/** One field of the invoice details: a small label over its value. */
function DetailField({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <Flex vertical gap={2} style={{ minWidth: 0 }}>
      <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
        {label}
      </Typography.Text>
      <div style={{ lineHeight: 1.5 }}>{children}</div>
    </Flex>
  );
}

export function SaleDetailPage() {
  const { t } = useTranslation();
  const db = useDb();
  const navigate = useNavigate();
  const { orderId } = useParams();
  const [params] = useSearchParams();
  const finance = useStaff()?.canViewFinance === true;
  const canApprove = useCanApprove();
  const pending = usePendingChangeRequests();
  const [face, setFace] = useState<Face>(
    params.get("view") === "pnl" ? "pnl" : "invoice",
  );
  const [printing, setPrinting] = useState(false);
  const [editing, setEditing] = useState(false);
  const marketplaceNotes = useMarketplaceNotes();

  const order = db.orders.find((o) => o.id === orderId);
  if (order === undefined)
    return (
      <PageContainer
        title={t("saleDetail.pageTitle", "Sales invoice")}
        backTo="/finance/transactions"
      >
        <Result
          status="404"
          title={t("saleDetail.notFound", "Sale not found")}
          subTitle={t(
            "saleDetail.notFoundHint",
            "It may have been deleted, or it belongs to another store.",
          )}
          extra={
            <Button
              type="primary"
              onClick={() => navigate("/finance/transactions")}
            >
              {t("saleDetail.backToHistory", "Back to Transaction History")}
            </Button>
          }
        />
      </PageContainer>
    );

  const skuName = (skuId: string) => {
    const k = db.skus.find((x) => x.id === skuId);
    return k ? `${k.name} ${k.variantLabel}`.trim() : skuId;
  };
  const back = returnedSerials(db.orders, db.events).get(order.id);
  const items: ItemRow[] = [
    ...order.serials.map((serial): ItemRow => {
      const unit = db.units.find((u) => u.serial === serial);
      const charged = order.prices[serial] ?? 0;
      const listed = Math.max(charged, order.listPrices?.[serial] ?? charged);
      return {
        key: serial,
        product: unit ? skuName(unit.skuId) : serial,
        serial,
        qty: 1,
        price: listed,
        discount: listed - charged,
        amount: charged,
        returned: back?.has(serial) ?? false,
      };
    }),
    ...(order.lines ?? []).map((l): ItemRow => {
      const listed = Math.max(l.price, l.listPrice ?? l.price);
      return {
        key: l.id,
        product: skuName(l.skuId),
        qty: l.qty,
        price: listed,
        discount: (listed - l.price) * l.qty,
        amount: l.price * l.qty,
        returned: (l.returnedQty ?? 0) >= l.qty,
      };
    }),
  ];
  const goods = items.reduce((n, i) => n + i.amount, 0);
  const charges =
    order.fees && order.fees.length > 0
      ? order.fees.map((f) => ({ key: f.id, label: f.label, amount: f.amount }))
      : order.extra
        ? [
            {
              key: "extra",
              label: order.extraNote ?? "",
              amount: order.extra,
            },
          ]
        : [];
  const returns = (order.adjustments ?? []).filter((a) => a.type === "RETUR");
  const { bill, collected, outstanding } = saleCollection(order);
  const held = marketplaceNotes(saleMarketplaceMoney(db, order));

  const methodName = (code: string) =>
    db.paymentMethods.find((m) => m.code === code)?.label ?? code;
  const payments: PaymentRow[] = [
    ...paymentsOf(order).map((p): PaymentRow => ({
      key: p.id,
      at: p.at,
      method: methodName(p.method),
      state: p.state,
      ...(p.dueAt ? { dueAt: p.dueAt } : {}),
      amount: p.amount,
    })),
    ...(order.refunds ?? []).map((r): PaymentRow => ({
      key: r.id,
      at: r.at,
      method: methodName(r.method),
      state: "REFUND",
      amount: -r.amount,
    })),
  ];
  const stateWord = (p: PaymentRow) =>
    p.state === "SETTLED"
      ? t("saleDetail.settled", "Settled")
      : p.state === "PENDING"
        ? t("saleDetail.pending", "Pending")
        : p.state === "DUE"
          ? p.dueAt
            ? t("saleDetail.dueOn", "Due {{date}}", { date: fmtDate(p.dueAt) })
            : t("saleDetail.due", "Due")
          : t("saleDetail.refunded", "Refunded");
  const signed = (n: number) => (n < 0 ? `−${fmtRp(-n)}` : fmtRp(n));

  const customer =
    order.customerId === null
      ? undefined
      : db.customers.find((c) => c.id === order.customerId);
  const salesperson = db.salesmen.find((s) => s.id === order.salesmanId);
  const ref = paymentRefOf(paymentsOf(order));
  const requests = pendingFor(pending.requests, { orderId: order.id });

  const sumLine = (label: ReactNode, value: string, strong = false) => (
    <Flex
      justify="space-between"
      gap={SPACE.md}
      style={{ paddingBlock: SPACE.xs }}
    >
      <Typography.Text type={strong ? undefined : "secondary"} strong={strong}>
        {label}
      </Typography.Text>
      <Typography.Text
        strong={strong}
        style={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}
      >
        {value}
      </Typography.Text>
    </Flex>
  );

  const invoice = (
    <PnlTableTheme>
      <Flex vertical gap={SPACE.md} data-testid="sale-detail-invoice">
        <Card size="small" title={t("saleDetail.details", "Invoice details")}>
          {/*
           * 2026-12-09 (owner: "pls fix this layout"): label above value on a
           * regular grid — short values (date, reference) stay on one line,
           * the customer's phone sits under the name, and the shipping address
           * takes a full row instead of squeezing the other fields.
           */}
          <div
            data-testid="sale-detail-fields"
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))",
              columnGap: SPACE.lg,
              rowGap: SPACE.md,
            }}
          >
            <DetailField label={t("saleDetail.date", "Date")}>
              <span
                style={{
                  whiteSpace: "nowrap",
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {fmtDateTime(order.ts)}
              </span>
            </DetailField>
            <DetailField label={t("transactions.customer", "Customer")}>
              {customer ? (
                <Flex vertical gap={0}>
                  <span>{customerLabel(customer)}</span>
                  {customer.phone && (
                    <Typography.Text
                      type="secondary"
                      style={{
                        fontSize: TYPE.sm,
                        fontVariantNumeric: "tabular-nums",
                      }}
                    >
                      {customer.phone}
                    </Typography.Text>
                  )}
                </Flex>
              ) : (
                t("piutang.walkIn", "Walk-in")
              )}
            </DetailField>
            <DetailField label={t("saleDetail.salesperson", "Salesperson")}>
              {salesperson?.name ?? fmtNone()}
            </DetailField>
            <DetailField label={t("transactions.channel", "Channel")}>
              {labelOf(ORDER_SOURCE, order.source, t)}
            </DetailField>
            {ref !== undefined && (
              <DetailField
                label={t("transactions.referenceId", "Reference ID")}
              >
                <Typography.Text
                  copyable
                  style={{ fontFamily: "monospace", whiteSpace: "nowrap" }}
                >
                  {ref}
                </Typography.Text>
              </DetailField>
            )}
            {order.shippingAddress && (
              <div style={{ gridColumn: "1 / -1" }}>
                <DetailField label={t("saleDetail.shipTo", "Shipping address")}>
                  <span style={{ maxWidth: 720, display: "inline-block" }}>
                    {order.shippingAddress}
                  </span>
                </DetailField>
              </div>
            )}
          </div>
          {requests.length > 0 && <ChangeRequestedTag requests={requests} />}
        </Card>

        <Card size="small" title={t("saleDetail.items", "Items")}>
          <DataTable<ItemRow>
            size="small"
            rowKey="key"
            paginated={false}
            dataSource={items}
            columns={[
              {
                title: t("pnl.product", "Product"),
                key: "product",
                render: (_, i) => (
                  <Flex vertical gap={0} align="flex-start">
                    <Typography.Text>{i.product}</Typography.Text>
                    {i.serial !== undefined && (
                      <Typography.Text
                        type="secondary"
                        style={{ fontFamily: "monospace", fontSize: TYPE.sm }}
                      >
                        {i.serial}
                      </Typography.Text>
                    )}
                    {i.returned && (
                      <span style={{ fontSize: TYPE.sm }}>
                        <StatusDot tone="purple">
                          {t("transactions.stReturned", "Returned")}
                        </StatusDot>
                      </span>
                    )}
                  </Flex>
                ),
              },
              {
                title: t("saleDetail.qty", "Qty"),
                key: "qty",
                align: "right",
                width: COLUMN.qty,
                render: (_, i) => i.qty,
              },
              {
                title: t("saleDetail.unitPrice", "Unit price"),
                key: "price",
                align: "right",
                width: COLUMN.money,
                render: (_, i) => fmtRp(i.price),
              },
              {
                title: t("saleDetail.discount", "Discount"),
                key: "discount",
                align: "right",
                width: COLUMN.money,
                render: (_, i) => (i.discount > 0 ? fmtRp(i.discount) : "—"),
              },
              {
                title: t("saleDetail.amount", "Amount"),
                key: "amount",
                align: "right",
                width: COLUMN.money,
                render: (_, i) => <strong>{fmtRp(i.amount)}</strong>,
              },
            ]}
          />
          <div style={{ maxWidth: 420, marginInlineStart: "auto" }}>
            {sumLine(t("saleDetail.subtotal", "Subtotal"), fmtRp(goods))}
            {order.discount > 0 &&
              sumLine(
                t("saleDetail.invoiceDiscount", "Invoice discount"),
                `−${fmtRp(order.discount)}`,
              )}
            {charges.map((c) =>
              sumLine(
                c.label || t("saleDetail.charge", "Additional charge"),
                fmtRp(c.amount),
              ),
            )}
            {sumLine(t("saleDetail.total", "Total"), fmtRp(order.total), true)}
            {returns.length > 0 && (
              <>
                {sumLine(
                  t("saleDetail.returns", "Returns"),
                  `−${fmtRp(returns.reduce((n, a) => n + a.amount, 0))}`,
                )}
                {sumLine(
                  t("saleDetail.billAfterReturns", "Total after returns"),
                  fmtRp(bill),
                  true,
                )}
              </>
            )}
          </div>
        </Card>

        <Card size="small" title={t("saleDetail.payments", "Payments")}>
          <DataTable<PaymentRow>
            size="small"
            rowKey="key"
            paginated={false}
            dataSource={payments}
            locale={{
              emptyText: t("saleDetail.noPayments", "No payments recorded."),
            }}
            columns={[
              {
                title: t("saleDetail.date", "Date"),
                key: "at",
                width: COLUMN.date,
                render: (_, p) => fmtDate(p.at),
              },
              {
                title: t("saleDetail.method", "Method"),
                key: "method",
                render: (_, p) => p.method,
              },
              {
                title: t("saleDetail.status", "Status"),
                key: "state",
                width: COLUMN.status,
                render: (_, p) => stateWord(p),
              },
              {
                title: t("saleDetail.amount", "Amount"),
                key: "amount",
                align: "right",
                width: COLUMN.money,
                render: (_, p) => signed(p.amount),
              },
            ]}
          />
          <div style={{ maxWidth: 420, marginInlineStart: "auto" }}>
            {sumLine(t("pnl.collected", "Collected"), fmtRp(collected))}
            {held.map((line) => (
              <Typography.Text
                key={line}
                type="secondary"
                data-testid="sale-detail-marketplace-note"
                style={{
                  display: "block",
                  textAlign: "right",
                  fontSize: TYPE.sm,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {line}
              </Typography.Text>
            ))}
            {sumLine(
              t("invoicePnl.outstanding", "Outstanding"),
              fmtRp(outstanding),
              true,
            )}
          </div>
        </Card>

        {returns.length > 0 && (
          <Card size="small" title={t("saleDetail.returns", "Returns")}>
            {returns.map((a) => (
              <Flex
                key={a.id}
                justify="space-between"
                gap={SPACE.md}
                style={{ paddingBlock: SPACE.xs }}
              >
                <Flex vertical gap={0} style={{ minWidth: 0 }}>
                  <Typography.Text>
                    {[a.code, fmtDate(a.at)].filter(Boolean).join(" · ")}
                  </Typography.Text>
                  {a.reason && (
                    <Typography.Text
                      type="secondary"
                      style={{ fontSize: TYPE.sm }}
                    >
                      {a.reason}
                    </Typography.Text>
                  )}
                </Flex>
                <Typography.Text
                  style={{
                    fontVariantNumeric: "tabular-nums",
                    whiteSpace: "nowrap",
                  }}
                >
                  −{fmtRp(a.amount)}
                </Typography.Text>
              </Flex>
            ))}
          </Card>
        )}
      </Flex>
    </PnlTableTheme>
  );

  return (
    <PageContainer
      title={order.code}
      backTo="/finance/transactions"
      actions={[
        {
          key: "print",
          label: t("saleDetail.printInvoice", "Print invoice"),
          icon: <PrinterOutlined />,
          type: "primary",
          onClick: () => setPrinting(true),
        },
        {
          key: "edit",
          label: canApprove
            ? t("transactions.editSale", "Edit transaction")
            : t("changeReq.requestEdit", "Request edit"),
          icon: <EditOutlined />,
          onClick: () => setEditing(true),
        },
      ]}
    >
      <Flex vertical gap={SPACE.md} data-testid="sale-detail">
        {finance && (
          <Flex align="center" gap={SPACE.md} wrap>
            <Segmented<Face>
              value={face}
              onChange={setFace}
              aria-label={t("invoicePnl.switch", "Invoice or profit & loss")}
              options={[
                {
                  value: "invoice",
                  label: t("invoicePnl.viewFaktur", "Invoice"),
                },
                {
                  value: "pnl",
                  label: t("invoicePnl.viewPnl", "Profit & loss"),
                },
              ]}
            />
            {/* The P&L has no invoice details above it, so who and when go
                here, quietly (2026-12-09) — not as a caption in the view. */}
            {face === "pnl" && (
              <Typography.Text type="secondary" data-testid="sale-pnl-meta">
                {[
                  customer
                    ? customerLabel(customer)
                    : t("piutang.walkIn", "Walk-in"),
                  fmtDate(order.ts),
                ].join(" · ")}
              </Typography.Text>
            )}
          </Flex>
        )}
        {finance && face === "pnl" ? (
          <Card>
            <SaleProfitLossView db={db} order={order} />
          </Card>
        ) : (
          invoice
        )}
      </Flex>

      <InvoiceModal
        db={db}
        order={order}
        open={printing}
        onClose={() => setPrinting(false)}
      />
      <EditTransactionModal
        open={editing}
        order={editing ? order : null}
        onClose={() => setEditing(false)}
        requestMode={!canApprove}
      />
    </PageContainer>
  );
}
