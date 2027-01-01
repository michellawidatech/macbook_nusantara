/**
 * Transaction History — every sale, in one searchable list.
 *
 * Cashflow answers "how are we doing"; this answers "what happened, exactly".
 * They read the same two tables and are deliberately not the same screen: the
 * Cashflow page's "Recent movements" card is a glance, capped and unfiltered,
 * while this one is the ledger you open when a customer rings up about a
 * receipt from three weeks ago.
 *
 * Sales ONLY, since 2026-08-24. Expenses moved to Income & Expense, which is
 * now the one ledger carrying every movement of money — sales and purchases
 * posting into it automatically, manual lines on top.
 *
 * ## The columns, as the owner laid them out (2026-09-19)
 *
 * Order number / reference · Unit · Payment status · Received · the actions.
 * Each answers one question about a receipt:
 *
 * - **Order** — the SI code, and under it the marketplace's own order number
 *   when a payment carries one (`SalePayment.ref`), because that is what a
 *   Shopee or Tokopedia income report names a payout by. The date and the
 *   channel ride on a small line beneath, and the channel is its LABEL — the
 *   column used to print the raw `SHOPEE`.
 * - **Unit** — product and serial as pairs, one line each, with the customer
 *   under them as the old Detail column had it.
 * - ~~**Status**~~ — the Returned / Partly returned column left on
 *   2026-09-20 (owner ask). The fact did not: a unit that came back still
 *   carries its own tag on its line in the Unit column, which is the reading
 *   somebody actually needs — WHICH unit, not how many — and `saleReturnStatus`
 *   still writes the whole-sale word into the CSV export.
 * - **Payment status** — Settled, With a marketplace, Partly paid, Owed: which
 *   party still has money outstanding. The old status checked "is anything
 *   owed?" first, so a half-collected bill read exactly like an unpaid one.
 * - **Received** — the SETTLED money, the only money that is the shop's, with
 *   the bill under it. Net of a trade-in the sale BOUGHT (one worth more than
 *   the bill, 2026-10-31): 12,5jt in and a 27jt trade-in out reads
 *   −Rp 14.500.000, in red, because that is what left the drawer.
 *
 * Selection exists for a reason beyond ticking boxes: the selected rows get
 * totalled, and can be exported. Reconciling a bank statement against a shop's
 * books is a subset-summing exercise, and doing it with a calculator beside the
 * screen is how the numbers end up wrong.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { tradeInPurchase } from "../../lib/pos.js";
import { isGross, payoutsOf, tradeInPaid } from "../../lib/tradeIn.js";
import {
  App,
  Avatar,
  Button,
  Card,
  Flex,
  Modal,
  Statistic,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import {
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  FileTextOutlined,
  MessageOutlined,
  PrinterOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import { Link } from "react-router-dom";
import { useLayoutMode } from "../../layouts/useLayoutMode";
import dayjs from "dayjs";
import { PageContainer } from "../../components/PageContainer";
import { ProTable } from "../../components/ProTable";
import { InvoiceModal } from "../../components/Invoice";
import { fmtRp, fmtDate, fmtDateTime, fmtNone } from "../../lib/format.js";
import { customerLabel } from "../../lib/customers.js";
import {
  appendEvent,
  currentStaffName,
  mutate,
  nextId,
  useDb,
} from "../../mock/store.js";
import type { Order } from "../../mock/seed.js";
import { EditTransactionModal } from "./EditTransactionModal";
import { SaleLink } from "../../components/SaleLink";
import {
  ShopeeSettlementImport,
  pendingShopeePayments,
} from "./ShopeeSettlementImport.js";
import { recordPayouts } from "../../lib/payouts.js";
import { movementWrites } from "../../lib/shopeeBalanceMovements.js";
import {
  orderBalance,
  paymentsOf,
  type SaleBalance,
} from "../../lib/salePayments.js";
import {
  awaitingChannelOf,
  isRecordedPayout,
  marketplacePotOf,
} from "../../lib/marketplacePot.js";
import {
  paymentRefOf,
  returnedDebts,
  returnedSerials,
  salePaymentStatus,
  saleReturnStatus,
  type SalePaymentStatus,
  type SaleReturnStatus,
} from "../../lib/saleStatus.js";
import { labelOf, ORDER_SOURCE } from "../../i18n/enumLabels.js";
import { deleteSale, saleDeletionBlock } from "../../lib/saleDeletion.js";
import { useCanApprove } from "../../hooks/useCanApprove.js";
import {
  pendingFor,
  usePendingChangeRequests,
} from "../../hooks/useChangeRequests.js";
import {
  ChangeRequestMenu,
  ChangeRequestedTag,
  RequestDeleteModal,
} from "../../components/ChangeRequestParts";
import {
  saleChangeSummary,
  sendChangeRequest,
} from "../../lib/changeRequests.js";
import { COLUMN, SPACE, TYPE } from "../../theme/tokens";
import { useTranslation } from "react-i18next";
import { channelOf } from "../../lib/channels.js";

/**
 * One product on one sale, and the unit it was.
 *
 * A sale of three things used to render as every product name joined by
 * commas, a `·`, then every serial joined by commas — which left the reader
 * pairing the first name with the first serial by counting along two lists
 * (owner report 2026-08-26). They are pairs in the data, so they are pairs on
 * screen.
 */
interface SaleLine {
  /** Null when no unit in the system carries this serial — see the mapper. */
  readonly product: string | null;
  readonly serial: string;
  /** Brought back by the customer since this sale — `lib/saleStatus.ts`. */
  readonly returned: boolean;
}

/** One sale, flattened once so no column has to look anything up. */
interface SaleRow {
  readonly key: string;
  readonly order: Order;
  readonly at: string;
  readonly code: string;
  /** The marketplace's order number, when a payment carries one. */
  readonly ref?: string;
  /** The channel's label, translated — never the raw `Order.source` code. */
  readonly channel: string;
  readonly customer: string;
  /**
   * Searched, never drawn — so a sale naming nobody has none, rather than a
   * placeholder word that a search for "none" would then match.
   */
  readonly salesperson: string | undefined;
  readonly lines: readonly SaleLine[];
  /**
   * Every product and serial on the sale as one flat string.
   *
   * What search and sort read: "which sale was this serial on" has to match
   * across every product and serial at once. `lines` is the same content
   * shaped for the screen; both are built here in one pass, so they cannot
   * disagree mid-row.
   */
  readonly detail: string;
  readonly status: SaleReturnStatus;
  readonly payStatus: SalePaymentStatus;
  readonly balance: SaleBalance;
  /**
   * What a marketplace kept of this sale's payouts, by channel — an expense
   * on Income & Expense. Received shows what landed, with one plain line per
   * channel saying what was deducted (owner 2026-10-30).
   */
  readonly kept: readonly {
    readonly channel: string;
    readonly amount: number;
  }[];
  /**
   * What went into a marketplace's balance, per channel, before deductions
   * (2026-11-13: a Shopee or Tokopedia payment is the shop's money from the
   * sale, in that balance — `lib/marketplacePot.ts`).
   */
  readonly market: readonly {
    readonly channel: string;
    readonly amount: number;
  }[];
  /**
   * The part of `market` still stored PENDING — the shop's money all the
   * same, which `balance.settled` does not count.
   */
  readonly marketStored: number;
  /** Paid into a marketplace balance, so the status reads "Paid · …". */
  readonly paidToMarket: boolean;
  /**
   * Marketplace payments nobody has recorded a payout for (2026-11-15): not
   * in any balance yet. The status reads "Waiting for Shopee" until the
   * Shopee upload records it.
   */
  readonly waiting: readonly {
    readonly channel: string;
    readonly paymentId: string;
    readonly amount: number;
  }[];
  /** Σ the sale's trade-ins — what the customer was allowed for them. */
  readonly tradeCredit: number;
  /**
   * Money the shop handed the customer for a trade-in worth more than the
   * bill — the payouts of a sale recorded gross (`lib/tradeIn.ts`), or the
   * whole trade-in of a 2026-10-31 sale that bought it outright
   * (`tradeInPurchase`). 0 when the trade-in only paid part of the bill.
   */
  readonly tradeBought: number;
  /** What a gross sale's trade-in paid of the bill — settled, but no money. */
  readonly tradePaid: number;
}

/**
 * What reached the shop: what was settled — a marketplace balance included
 * (2026-11-13) — less what a marketplace kept, less a trade-in the shop paid
 * the customer for. Below zero when the shop paid out more than it took
 * (owner ask 2026-10-31).
 */
const netReceived = (r: SaleRow): number =>
  r.balance.settled +
  r.marketStored -
  r.kept.reduce((n, k) => n + k.amount, 0) -
  r.tradePaid -
  r.tradeBought;

/** A signed amount, the minus in front of the currency: −Rp 14.500.000. */
const fmtSigned = (n: number): string => (n < 0 ? `−${fmtRp(-n)}` : fmtRp(n));

/**
 * Each channel's dot on a phone card (mockup c1, 2026-11-16). Beside the
 * channel's NAME, never instead of it — colour is never the only signal.
 */
const CHANNEL_DOT: Record<string, string> = {
  OFFLINE: "#0f5648",
  INSTAGRAM: "#c13584",
  WHATSAPP: "#16a34a",
  SHOPEE: "#ee4d2d",
  TOKOPEDIA: "#03ac0e",
  TIKTOK: "#111827",
};
const channelColor = (source: string) => CHANNEL_DOT[source] ?? "#8c8c8c";

/**
 * Amber for a sale paid into a marketplace balance, red for money a customer
 * owes. Partly paid is the customer's too, a shade short of Owed. A debt a
 * return cancelled is the purple a returned unit's tag already wears on this
 * screen: nobody has anything left to chase, and it is not money that came in.
 */
const PAY_COLOR: Record<SalePaymentStatus, string> = {
  SETTLED: "default",
  WITH_MARKETPLACE: "gold",
  PARTLY_PAID: "volcano",
  OWED: "red",
  PARTLY_PAID_RETURNED: "purple",
  UNPAID_RETURNED: "purple",
};

/** RFC 4180 enough for a spreadsheet: quote everything, double the quotes. */
function toCsv(
  header: readonly string[],
  body: readonly (readonly (string | number)[])[],
): string {
  const cell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  return [header, ...body].map((r) => r.map(cell).join(",")).join("\r\n");
}

export function TransactionsPage() {
  const { t } = useTranslation();
  const db = useDb();
  const { message, modal } = App.useApp();
  const [reprint, setReprint] = useState<Order | null>(null);
  /** Null when the editor is shut; the sale it is about when open. */
  const [editing, setEditing] = useState<Order | null>(null);
  /*
   * Edit and Delete are an approver's (2026-11-13). Anybody else gets a ⋯
   * with Request edit — the same dialog, sending a request — and Request
   * delete, which asks why.
   */
  const canApprove = useCanApprove();
  const pending = usePendingChangeRequests();
  const [askingDelete, setAskingDelete] = useState<Order | null>(null);
  /**
   * The Shopee seller-balance upload (2026-09-21), here since Pending Payment
   * was folded into this page (owner ask 2026-10-22: *"it should just be
   * transaction history + upload the shopee balance"*). A sale still waiting
   * on its payout reads "Paid · Shopee balance" in this list (2026-11-13).
   */
  const [importing, setImporting] = useState(false);
  /** The sale open full screen on a phone (mockup c3, 2026-11-16). */
  const [opened, setOpened] = useState<string | null>(null);
  const { compact } = useLayoutMode();
  /** What the list shows after its search and filters, for the phone's Export. */
  const [shownRows, setShownRows] = useState<readonly SaleRow[] | null>(null);

  /** Why a sale cannot be deleted, in words; undefined when it can. */
  const deleteBlockText = (order: Order) => {
    switch (saleDeletionBlock(db, order)) {
      case "RETURNED":
        return t(
          "transactions.deleteReturned",
          "Something on this sale was returned. Delete the return first.",
        );
      case "TRADE_IN":
        return t(
          "transactions.deleteTradeIn",
          "This sale took a trade-in, which is in stock now.",
        );
      case "UNIT_MOVED":
        return t(
          "transactions.deleteMoved",
          "A unit on this sale has moved on since (reserved, moved or sold again).",
        );
      case "LINKED_MONEY":
        return t(
          "transactions.deleteLinked",
          "An Income & Expense line names this sale.",
        );
      case "DP":
        return t(
          "transactions.deleteDp",
          "A reservation's DP paid part of this sale.",
        );
      case "FROZEN":
        return t(
          "transactions.deleteFrozen",
          "Its payment is on a reconciled day, which is frozen. An owner can reopen the day in Reconciliation.",
        );
      default:
        return undefined;
    }
  };

  /*
   * Delete a sale (owner ask 2026-10-22; asked, "gone completely"). The units
   * go back on the shelf as they were before it, its money stops counting,
   * and it leaves every list. `lib/saleDeletion.ts` is the rule.
   */
  const removeSale = (order: Order) =>
    modal.confirm({
      title: t("transactions.deleteTitle", "Delete {{code}}?", {
        code: order.code,
      }),
      content: t(
        "transactions.deleteBody",
        "The sale and its payments are removed for good, and its {{count}} unit(s) go back on the shelf as they were before it. This cannot be undone.",
        { count: order.serials.length + (order.lines?.length ?? 0) },
      ),
      okText: t("transactions.deleteOk", "Delete transaction"),
      okButtonProps: { danger: true },
      onOk: () => {
        let done = false;
        const staff = currentStaffName();
        mutate((d) => {
          done = deleteSale(d, order.id, {
            staff,
            now: new Date().toISOString(),
            nextMoveId: () => nextId("sm"),
          });
        });
        if (done)
          message.success(
            t("transactions.deleted", "{{code}} deleted.", {
              code: order.code,
            }),
          );
      },
    });

  /*
   * The words for each status, in a switch rather than a lookup table so
   * `test/i18n.test.ts` can review them: it finds copy by reading the source
   * for literal two-argument `t()` calls, and a table indexed by a variable is
   * invisible to it.
   */
  const statusLabel = (s: SaleReturnStatus) =>
    s === "RETURNED"
      ? t("transactions.stReturned", "Returned")
      : s === "PARTLY_RETURNED"
        ? t("transactions.stPartlyReturned", "Partly returned")
        : t("transactions.stCompleted", "Completed");
  /** "Paid · Shopee balance" — a sale paid into a marketplace's balance. */
  const paidToLabel = (r: SaleRow) =>
    t("transactions.stPaidToBalance", "Paid · {{channel}} balance", {
      channel: r.market
        .map((m) => channelOf(m.channel)?.label ?? m.channel)
        .join(" + "),
    });
  /** "Waiting for Shopee" — a payout nobody has recorded yet (2026-11-15). */
  const waitingLabel = (r: SaleRow) =>
    t("transactions.stWaitingFor", "Waiting for {{channel}}", {
      channel: [...new Set(r.waiting.map((w) => w.channel))]
        .map((c) => channelOf(c)?.label ?? c)
        .join(" + "),
    });
  const rowPayLabel = (r: SaleRow) =>
    r.waiting.length > 0 && r.balance.customerOwes <= 0
      ? waitingLabel(r)
      : r.paidToMarket
        ? paidToLabel(r)
        : payLabel(r.payStatus);
  const payLabel = (s: SalePaymentStatus) =>
    s === "SETTLED"
      ? t("transactions.stSettled", "Settled")
      : s === "WITH_MARKETPLACE"
        ? t("transactions.stWithChannel", "Paid · marketplace balance")
        : s === "PARTLY_PAID"
          ? t("transactions.stPartPaid", "Partly paid")
          : s === "UNPAID_RETURNED"
            ? t("transactions.stUnpaidReturned", "Unpaid, returned")
            : s === "PARTLY_PAID_RETURNED"
              ? t("transactions.stPartPaidReturned", "Partly paid, returned")
              : t("transactions.stOwed", "Owed");

  /** The payment state in words, as the list's Payment status column draws it. */
  const payTag = (r: SaleRow) => (
    <Tag
      style={{ marginInlineEnd: 0 }}
      color={
        r.waiting.length > 0 && r.balance.customerOwes <= 0
          ? "orange"
          : r.paidToMarket
            ? "gold"
            : PAY_COLOR[r.payStatus]
      }
    >
      {rowPayLabel(r)}
    </Tag>
  );
  /** A phone's day heading: Today, Yesterday, or the date. */
  const dayLabel = (at: string) => {
    const d = dayjs(at).startOf("day");
    const today = dayjs().startOf("day");
    if (d.isSame(today)) return t("transactions.today", "Today");
    if (d.isSame(today.subtract(1, "day")))
      return t("transactions.yesterday", "Yesterday");
    return fmtDate(at);
  };

  /** The promise date, where the customer owes and made one. */
  const dueLine = (r: SaleRow) => {
    const due =
      r.payStatus === "OWED" || r.payStatus === "PARTLY_PAID"
        ? r.balance.nextDueAt
        : undefined;
    if (due === undefined) return null;
    const late = Date.parse(due) < Date.now();
    return (
      <Typography.Text
        type={late ? "danger" : "secondary"}
        style={{ fontSize: TYPE.sm }}
      >
        {late
          ? t("transactions.overdueSince", "Overdue since {{date}}", {
              date: fmtDate(due),
            })
          : t("transactions.dueOn", "Due {{date}}", { date: fmtDate(due) })}
      </Typography.Text>
    );
  };
  /** The lines under Received: a trade-in, what a marketplace kept, the bill. */
  const receivedNotes = (r: SaleRow) => (
    <>
      {/* A trade-in, said under the figure: bought outright it
                        is why the figure is below zero; off the bill it is
                        why the bill is smaller than the units. */}
      {r.tradeCredit > 0 && (
        <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
          {r.tradeBought > 0
            ? t(
                "transactions.tradeInBought",
                "{{bill}} sale − {{tradeIn}} trade-in",
                {
                  bill: fmtRp(r.balance.total),
                  tradeIn: fmtRp(r.tradeCredit),
                },
              )
            : t("transactions.tradeInOff", "After a {{tradeIn}} trade-in", {
                tradeIn: fmtRp(r.tradeCredit),
              })}
        </Typography.Text>
      )}
      {r.tradeBought > 0 ? null : r.kept.length === 0 && r.market.length > 0 ? (
        <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
          {t("transactions.toBalance", "To the {{channel}} balance", {
            channel: r.market
              .map((m) => channelOf(m.channel)?.label ?? m.channel)
              .join(" + "),
          })}
        </Typography.Text>
      ) : r.kept.length === 0 ? (
        <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
          {t("transactions.ofTotal", "of {{total}}", {
            total: fmtRp(r.balance.total),
          })}
        </Typography.Text>
      ) : (
        r.kept.map((k) => (
          <Typography.Text
            key={k.channel}
            type="secondary"
            style={{ fontSize: TYPE.sm }}
          >
            {t(
              "transactions.deductedBy",
              "Deducted {{amount}} by {{channel}}",
              {
                amount: fmtRp(k.amount),
                channel: channelOf(k.channel)?.label ?? k.channel,
              },
            )}
          </Typography.Text>
        ))
      )}
    </>
  );

  const sales = useMemo<SaleRow[]>(() => {
    const back = returnedSerials(db.orders, db.events);
    // What a return cancelled of each sale's debt — "Unpaid, returned".
    const debts = returnedDebts(db.orders, db.events, db.stockMoves);
    const settlementsOf = new Map<string, (typeof db.settlements)[number][]>();
    for (const st of db.settlements)
      settlementsOf.set(st.orderId, [
        ...(settlementsOf.get(st.orderId) ?? []),
        st,
      ]);
    // Maps rather than a `find` per sale: the B2Soft history is thousands of
    // receipts against thousands of customers.
    const units = new Map(db.units.map((u) => [u.serial, u]));
    const skus = new Map(db.skus.map((k) => [k.id, k]));
    const customers = new Map(db.customers.map((c) => [c.id, c]));
    const salesmen = new Map(db.salesmen.map((s) => [s.id, s]));
    return db.orders
      .map((o) => {
        const customer =
          o.customerId === null ? undefined : customers.get(o.customerId);
        const returned = back.get(o.id);
        const lines: SaleLine[] = [
          ...o.serials.map((serial) => {
            const unit = units.get(serial);
            const sku = unit && skus.get(unit.skuId);
            // Null rather than the serial repeated: a unit whose product the
            // catalogue no longer knows should show its serial once, not twice.
            return {
              product: sku ? `${sku.name} ${sku.variantLabel}` : null,
              serial,
              returned: returned?.has(serial) ?? false,
            };
          }),
          // A counted product (2026-09-19): no serial, so the second line
          // says how many instead.
          ...(o.lines ?? []).map((l) => {
            const sku = skus.get(l.skuId);
            return {
              product: sku ? `${sku.name} ${sku.variantLabel}` : l.skuId,
              serial: `×${l.qty}`,
              returned: (l.returnedQty ?? 0) >= l.qty,
            };
          }),
        ];
        const payments = paymentsOf(o);
        const balance = orderBalance(o);
        const keptBy = new Map<string, number>();
        for (const st of settlementsOf.get(o.id) ?? [])
          keptBy.set(
            st.channel,
            (keptBy.get(st.channel) ?? 0) + st.gross - st.received,
          );
        const ref = paymentRefOf(payments);
        /*
         * A Shopee or Tokopedia part is the shop's money once its payout is
         * recorded (2026-11-15), in that channel's balance — whatever state
         * it is stored in. So the status reads it as paid, and Received
         * counts it. Before that it is waiting on the marketplace.
         */
        const marketBy = new Map<string, number>();
        let marketStored = 0;
        const released = new Set(
          (settlementsOf.get(o.id) ?? [])
            .filter(isRecordedPayout)
            .map((st) => st.paymentId),
        );
        const waiting: {
          channel: string;
          paymentId: string;
          amount: number;
        }[] = [];
        for (const p of payments) {
          if (p.state === "DUE") continue;
          const potFrom = db.settings.marketplacePotFrom;
          const on = awaitingChannelOf(p, potFrom, released.has(p.id));
          if (on !== undefined) {
            waiting.push({ channel: on, paymentId: p.id, amount: p.amount });
            continue;
          }
          const pot = marketplacePotOf(p, potFrom, released.has(p.id));
          if (pot === undefined) continue;
          marketBy.set(pot, (marketBy.get(pot) ?? 0) + p.amount);
          if (p.state === "PENDING") marketStored += p.amount;
        }
        const paidStatus = salePaymentStatus(
          {
            ...balance,
            settled: balance.settled + marketStored,
            pending: balance.pending - marketStored,
          },
          debts.get(o.id),
        );
        return {
          key: o.id,
          order: o,
          at: o.ts,
          code: o.code,
          ...(ref === undefined ? {} : { ref }),
          channel: labelOf(ORDER_SOURCE, o.source, t),
          customer: customer
            ? customerLabel(customer)
            : t("piutang.walkIn", "Walk-in"),
          salesperson:
            o.salesmanId === undefined
              ? undefined
              : salesmen.get(o.salesmanId)?.name,
          lines,
          // Serials go in the searchable detail on purpose: "which sale was
          // this serial on" is the question this shop asks most, and it is
          // the one the unit's own timeline answers slowest.
          detail: lines
            .map((l) => (l.product ? `${l.product} (${l.serial})` : l.serial))
            .join("; "),
          status: saleReturnStatus(o.serials, returned, o.lines),
          payStatus: paidStatus,
          market: [...marketBy].map(([channel, amount]) => ({
            channel,
            amount,
          })),
          marketStored,
          paidToMarket: marketBy.size > 0 && paidStatus === "SETTLED",
          waiting,
          balance,
          kept: [...keptBy]
            .filter(([, amount]) => amount !== 0)
            .map(([channel, amount]) => ({ channel, amount })),
          tradeCredit: (o.tradeIns ?? []).reduce(
            (n, x) => n + Math.max(0, x.value),
            0,
          ),
          tradeBought: isGross(o)
            ? payoutsOf(db, o.id).reduce((n, e) => n + e.amount, 0)
            : tradeInPurchase(o),
          tradePaid: isGross(o) ? tradeInPaid(o) : 0,
        };
      })
      .sort((a, b) => b.at.localeCompare(a.at));
  }, [
    db.orders,
    db.events,
    db.stockMoves,
    db.customers,
    db.units,
    db.skus,
    db.salesmen,
    db.settlements,
    db.expenses,
    db.settings.marketplacePotFrom,
    t,
  ]);

  /*
   * Summed over the PAYMENTS, not over the sale totals (owner ask
   * 2026-09-08).
   *
   * A split bill lands in two of these cards at once — half in the shop's
   * hands and half with Shopee — and the old arithmetic, which put a whole
   * sale in exactly one bucket by its `settled` flag, could not put it in two.
   * It counted the split example as Rp10jt pending when Rp5jt of it was in the
   * till.
   */
  const money = useMemo(
    () => ({ owed: sales.reduce((n, s) => n + s.balance.customerOwes, 0) }),
    [sales],
  );

  const exportCsv = (rows: readonly SaleRow[]) => {
    const returnedWord = t("transactions.stReturned", "Returned");
    const csv = toCsv(
      [
        t("transactions.orderNumber", "Order number"),
        t("transactions.paymentRef", "Payment reference"),
        t("transactions.date", "Date"),
        t("transactions.channel", "Channel"),
        t("transactions.customer", "Customer"),
        t("transactions.units", "Units"),
        t("transactions.status", "Status"),
        t("transactions.paymentStatus", "Payment status"),
        t("transactions.received", "Received"),
        t("transactions.total", "Total"),
      ],
      rows.map((r) => [
        r.code,
        r.ref ?? "",
        // The shop's own clock, sortable as text — an ISO instant in UTC
        // would put an evening sale on the next day's row.
        dayjs(r.at).format("YYYY-MM-DD HH:mm"),
        r.channel,
        r.customer,
        r.lines
          .map((l) =>
            [l.product, l.serial, l.returned ? `(${returnedWord})` : null]
              .filter(Boolean)
              .join(" "),
          )
          .join("; "),
        statusLabel(r.status),
        rowPayLabel(r),
        netReceived(r),
        r.balance.total,
      ]),
    );
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `transactions-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    // Revoked immediately: the click has already handed the blob to the
    // browser's download, and an un-revoked object URL keeps the whole file
    // alive in memory for the life of the tab.
    URL.revokeObjectURL(url);
    message.success(
      t("transactions.exported", "{{count}} row(s) exported.", {
        count: rows.length,
      }),
    );
  };

  return (
    <PageContainer
      title={t("transactions.transactionHistory", "Transaction History")}
      // On a phone the list's two buttons are rows behind More (mockup c1).
      phoneMenu={[
        {
          key: "upload",
          label: t("piutang.uploadShopee", "Upload a Shopee report"),
          icon: <UploadOutlined />,
          onClick: () => setImporting(true),
        },
        {
          key: "export",
          label:
            shownRows === null || shownRows.length === sales.length
              ? t("transactions.exportAll", "Export all")
              : t("transactions.exportShown", "Export {{count}} shown", {
                  count: shownRows.length,
                }),
          icon: <DownloadOutlined />,
          disabled: shownRows !== null && shownRows.length === 0,
          onClick: () => exportCsv(shownRows ?? sales),
        },
      ]}
    >
      <Flex vertical gap={16}>
        <Flex
          gap={compact ? 8 : 16}
          wrap
          className={compact ? "nusantara-stat-grid" : undefined}
        >
          <Card style={{ flex: 1, minWidth: 200 }}>
            <Statistic
              title={t("transactions.transactions", "Transactions")}
              value={sales.length}
            />
          </Card>
          {/* "Paid in cash & bank" and "Paid into Shopee & Tokopedia
              balance" are gone (owner 2026-11-23: "we can only keep one, both
              for shopee, bank, and cash"). They summed every listed sale ever
              paid, never a withdrawal, so they could not agree with Income &
              Expense's Cash, Bank and Shopee balance cards — which are the
              balances, and the only place a balance is shown now. */}
          <Card style={{ flex: 1, minWidth: 200 }}>
            <Statistic
              title={t("transactions.customersOwe", "Customers owe")}
              value={fmtRp(money.owed)}
              styles={{ content: { color: "#cf1322" } }}
            />
          </Card>
        </Flex>

        <Card
          // No frame on a phone (2026-11-16): the sales are cards already.
          {...(compact
            ? {
                styles: { body: { padding: 0 } },
                style: { background: "transparent", boxShadow: "none" },
              }
            : {})}
        >
          <ProTable<SaleRow>
            lazy
            persistKey="transactions"
            rowKey="key"
            dataSource={sales}
            searchPlaceholder={t(
              "transactions.searchOrders",
              "Search an order, reference, serial, product or customer",
            )}
            selectable
            // A card per sale on a phone, under its day (mockup c1).
            onRow={(r) => ({
              onClick: () => {
                if (compact) setOpened(r.key);
              },
            })}
            card={(r) => ({
              title: (
                <Flex vertical gap={2} align="flex-start">
                  <span style={{ fontFamily: "monospace" }}>
                    <SaleLink orderId={r.order.id} code={r.code} />
                  </span>
                  <ChangeRequestedTag
                    requests={pendingFor(pending.requests, {
                      orderId: r.order.id,
                    })}
                  />
                </Flex>
              ),
              tag: payTag(r),
              subtitle: (
                <span>
                  <span
                    aria-hidden
                    style={{
                      display: "inline-block",
                      width: 8,
                      height: 8,
                      borderRadius: 4,
                      marginInlineEnd: 6,
                      background: channelColor(r.order.source),
                    }}
                  />
                  <span>{r.channel}</span> · <span>{r.customer}</span>
                </span>
              ),
              ...(r.ref === undefined
                ? {}
                : {
                    facts: [
                      <span key="ref" style={{ fontFamily: "monospace" }}>
                        {r.ref}
                      </span>,
                    ],
                  }),
              body:
                r.lines.length === 0 ? undefined : (
                  <Flex vertical gap={2}>
                    {r.lines.map((line, i) => (
                      <Flex
                        key={`${i}-${line.serial}`}
                        gap={SPACE.xs}
                        align="baseline"
                        wrap
                      >
                        <Typography.Text>
                          {line.product ?? fmtNone()}
                        </Typography.Text>
                        <Typography.Text
                          type="secondary"
                          style={{ fontFamily: "monospace", fontSize: TYPE.sm }}
                        >
                          {line.serial}
                        </Typography.Text>
                        {line.returned && (
                          <Tag color="purple">
                            {t("transactions.stReturned", "Returned")}
                          </Tag>
                        )}
                      </Flex>
                    ))}
                  </Flex>
                ),
              meta: (
                <Flex vertical gap={0}>
                  <span>{dayjs(r.at).format("HH:mm")}</span>
                  {dueLine(r)}
                </Flex>
              ),
              amount: (
                <Typography.Text
                  strong
                  {...(netReceived(r) < 0 ? { type: "danger" as const } : {})}
                  style={{ fontSize: TYPE.lg }}
                >
                  {fmtSigned(netReceived(r))}
                </Typography.Text>
              ),
              amountNote: (
                <Flex vertical align="flex-end" gap={0}>
                  {receivedNotes(r)}
                </Flex>
              ),
            })}
            cardGroup={(r) => ({
              key: dayjs(r.at).format("YYYY-MM-DD"),
              label: dayLabel(r.at),
            })}
            cardGroupAside={(rows) =>
              t("transactions.dayReceived", "{{amount}} received", {
                amount: fmtSigned(rows.reduce((n, r) => n + netReceived(r), 0)),
              })
            }
            extra={(_, shown) =>
              compact ? (
                <ShownRows rows={shown} onChange={setShownRows} />
              ) : (
                <Flex gap={SPACE.sm} wrap>
                  <Button
                    icon={<UploadOutlined />}
                    onClick={() => setImporting(true)}
                  >
                    {t("piutang.uploadShopee", "Upload a Shopee report")}
                  </Button>
                  {/* What the list shows — its search, filters and sort — not
                    every sale ever made (owner ask 2026-11-13). */}
                  <Button
                    icon={<DownloadOutlined />}
                    disabled={shown.length === 0}
                    onClick={() => exportCsv(shown)}
                  >
                    {shown.length === sales.length
                      ? t("transactions.exportAll", "Export all")
                      : t(
                          "transactions.exportShown",
                          "Export {{count}} shown",
                          {
                            count: shown.length,
                          },
                        )}
                  </Button>
                </Flex>
              )
            }
            bulkActions={(selected, clear) => {
              const received = selected.reduce((n, r) => n + netReceived(r), 0);
              const billed = selected.reduce((n, r) => n + r.balance.total, 0);
              return (
                <>
                  <Typography.Text type="secondary">
                    {t(
                      "transactions.selectedSum",
                      "Received {{received}} of {{total}}",
                      { received: fmtSigned(received), total: fmtRp(billed) },
                    )}
                  </Typography.Text>
                  <Button
                    size="small"
                    icon={<DownloadOutlined />}
                    onClick={() => {
                      exportCsv(selected);
                      clear();
                    }}
                  >
                    {t("transactions.exportSelected", "Export selected")}
                  </Button>
                </>
              );
            }}
            columns={[
              {
                title: t("transactions.orderNumber", "Order number"),
                key: "order",
                // 2026-12-08 (owner, at 100% zoom: "very hard to see"): the
                // number on one line, and the marketplace's reference ID
                // under it instead of a column of its own that mostly said
                // "None" — the room goes to the products.
                width: 176,
                // Newest first, by when it was sold — which is also the order
                // the SI codes run in.
                defaultSortOrder: "descend",
                sortValue: (r) => Date.parse(r.at),
                searchable: true,
                searchValue: (r) =>
                  `${r.code} ${r.salesperson ?? ""} ${r.ref ?? ""}`,
                render: (_, r) => (
                  <Flex vertical gap={2} align="flex-start">
                    {/* 2026-12-09 (owner): the number opens the sale's own
                        page — a real link, so Cmd/Ctrl-click opens a tab.
                        The receipt icon still opens the printable faktur. */}
                    <SaleLink orderId={r.order.id} code={r.code} strong />
                    {r.ref !== undefined && (
                      <Typography.Text
                        type="secondary"
                        style={{ fontFamily: "monospace", fontSize: TYPE.sm }}
                      >
                        {r.ref}
                      </Typography.Text>
                    )}
                    <ChangeRequestedTag
                      requests={pendingFor(pending.requests, {
                        orderId: r.order.id,
                      })}
                    />
                  </Flex>
                ),
              },
              {
                title: t("transactions.date", "Date"),
                key: "at",
                width: 112,
                dateRange: true,
                facetLabel: t("transactions.date", "Date"),
                sortValue: (r) => Date.parse(r.at),
                render: (_, r) => fmtDateTime(r.at),
              },
              {
                title: t("transactions.channel", "Channel"),
                key: "channel",
                width: 112,
                facet: true,
                facetLabel: t("transactions.channel", "Channel"),
                facetValue: (r) => r.channel,
                sortValue: (r) => r.channel,
                render: (_, r) => r.channel,
              },
              {
                title: t("transactions.customer", "Customer"),
                key: "customer",
                width: 136,
                searchable: true,
                searchValue: (r) => r.customer,
                sortValue: (r) => r.customer,
                render: (_, r) => r.customer,
              },
              {
                title: t("transactions.unit", "Unit"),
                key: "unit",
                // The products are the point of the row (2026-12-08): the
                // widest column, wrapping between words, never inside one
                // ("MAGSAF E"), each with its serial under it — the Serial
                // number column is folded in here.
                minWidth: 200,
                searchable: true,
                sortValue: (r) => r.detail,
                searchValue: (r) =>
                  `${r.detail} ${r.lines.map((l) => l.serial).join(" ")}`,
                render: (_, r) =>
                  r.lines.length === 0 ? (
                    <Typography.Text type="secondary">
                      {fmtNone()}
                    </Typography.Text>
                  ) : (
                    <Flex vertical gap={SPACE.xs}>
                      {r.lines.map((line, i) => (
                        <Flex key={`${i}-${line.serial}`} vertical gap={0}>
                          <Flex gap={SPACE.sm} align="baseline" wrap>
                            <Typography.Text
                              style={{
                                wordBreak: "normal",
                                overflowWrap: "normal",
                              }}
                            >
                              {line.product ?? fmtNone()}
                            </Typography.Text>
                            {line.returned && (
                              <Tag color="purple">
                                {t("transactions.stReturned", "Returned")}
                              </Tag>
                            )}
                          </Flex>
                          {line.serial !== "" && (
                            <Typography.Text
                              type="secondary"
                              style={{
                                fontFamily: "monospace",
                                fontSize: TYPE.sm,
                              }}
                            >
                              {line.serial}
                            </Typography.Text>
                          )}
                        </Flex>
                      ))}
                    </Flex>
                  ),
              },
              {
                title: t("transactions.paymentStatus", "Payment status"),
                key: "payStatus",
                width: 128,
                facet: true,
                facetLabel: t("transactions.paymentStatus", "Payment status"),
                facetValue: (r) => rowPayLabel(r),
                sortValue: (r) => rowPayLabel(r),
                render: (_, r) => (
                  <Flex vertical gap={SPACE.xs} align="flex-start">
                    {payTag(r)}
                    {dueLine(r)}
                  </Flex>
                ),
              },
              {
                title: t("transactions.received", "Received"),
                key: "received",
                align: "right",
                width: 168,
                sortValue: (r) => netReceived(r),
                render: (_, r) => (
                  <Flex vertical align="flex-end" gap={0}>
                    <Typography.Text
                      strong
                      {...(netReceived(r) < 0 ? { type: "danger" } : {})}
                    >
                      {fmtSigned(netReceived(r))}
                    </Typography.Text>
                    {receivedNotes(r)}
                  </Flex>
                ),
              },
              {
                // Blank by convention: DataTable drops an untitled column to
                // the foot of the card on a phone, where buttons belong.
                title: "",
                key: "actions",
                // Three icon buttons since 2026-10-22 (Delete joined them).
                width: COLUMN.actions + 32,
                render: (_, r) => (
                  <Flex gap={4}>
                    <Tooltip
                      title={t("transactions.seeReceipt", "Download invoice")}
                    >
                      <Button
                        size="small"
                        aria-label={t(
                          "transactions.seeReceiptAria",
                          "Receipt for {{code}}",
                          { code: r.code },
                        )}
                        icon={<FileTextOutlined />}
                        onClick={() => setReprint(r.order)}
                      />
                    </Tooltip>
                    {!canApprove ? (
                      <ChangeRequestMenu
                        label={r.code}
                        onRequestEdit={() => setEditing(r.order)}
                        onRequestDelete={() => setAskingDelete(r.order)}
                        deleteBlocked={deleteBlockText(r.order)}
                      />
                    ) : (
                      <>
                        <Tooltip
                          title={t("transactions.editSale", "Edit transaction")}
                        >
                          <span>
                            <Button
                              size="small"
                              aria-label={t(
                                "transactions.editSaleAria",
                                "Edit {{code}}",
                                { code: r.code },
                              )}
                              icon={<EditOutlined />}
                              onClick={() => setEditing(r.order)}
                            />
                          </span>
                        </Tooltip>
                        <Tooltip
                          title={
                            deleteBlockText(r.order) ??
                            t("transactions.deleteSale", "Delete transaction")
                          }
                        >
                          <span>
                            <Button
                              size="small"
                              danger
                              disabled={deleteBlockText(r.order) !== undefined}
                              aria-label={t(
                                "transactions.deleteSaleAria",
                                "Delete {{code}}",
                                { code: r.code },
                              )}
                              icon={<DeleteOutlined />}
                              onClick={() => removeSale(r.order)}
                            />
                          </span>
                        </Tooltip>
                      </>
                    )}
                  </Flex>
                ),
              },
            ]}
          />
        </Card>
      </Flex>

      <EditTransactionModal
        open={editing !== null}
        order={editing}
        onClose={() => setEditing(null)}
        requestMode={!canApprove}
      />

      <RequestDeleteModal
        open={askingDelete !== null}
        title={t("transactions.requestDeleteTitle", "Ask to delete {{code}}", {
          code: askingDelete?.code ?? "",
        })}
        description={t(
          "transactions.requestDeleteBody",
          "If an approver agrees, the sale and its payments are removed and its {{count}} unit(s) go back on the shelf as they were before it.",
          {
            count:
              (askingDelete?.serials.length ?? 0) +
              (askingDelete?.lines?.length ?? 0),
          },
        )}
        onClose={() => setAskingDelete(null)}
        onSend={(note) => {
          const order = askingDelete;
          if (order === null) return Promise.resolve();
          const staff = currentStaffName();
          return sendChangeRequest(
            {
              kind: "DELETE",
              target: { orderId: order.id },
              label: order.code,
              note,
              summarise: (c) =>
                saleChangeSummary(t, c.before, c.after, order.id),
            },
            (d) => {
              deleteSale(d, order.id, {
                staff,
                now: new Date().toISOString(),
                nextMoveId: () => nextId("sm"),
              });
            },
          );
        }}
      />

      <ShopeeSettlementImport
        open={importing}
        pending={pendingShopeePayments(db, paymentsOf)}
        // A sale whose deductions are already recorded (2026-11-13: that is
        // all the upload records — no payment is "received" any more).
        settledRefs={db.settlements
          .filter(isRecordedPayout)
          .map(
            (s) =>
              db.orders
                .find((o) => o.id === s.orderId)
                ?.payments?.find((p) => p.id === s.paymentId)?.ref ?? "",
          )
          .filter((r) => r !== "")}
        onClose={() => setImporting(false)}
        onRecord={(drafts, movements) => {
          let done = { written: 0, landed: 0 };
          const staff = currentStaffName();
          mutate((d) => {
            if (drafts.length > 0)
              done = recordPayouts(d, "SHOPEE", drafts, {
                staff,
                at: new Date().toISOString(),
                nextId,
                appendEvent,
              });
            // Ad top-ups out of the Shopee balance and withdrawals to the
            // bank (owner 2026-11-23), in the same save as the payouts.
            const { expenses, incomes } = movementWrites(movements, nextId);
            d.expenses.unshift(...expenses);
            d.incomes.unshift(...incomes);
          });
          if (drafts.length > 0)
            message.success(
              t(
                "piutang.deductionsRecorded",
                "Deductions recorded on {{count}} sale(s) — {{amount}} in the Shopee balance after deductions.",
                { count: done.written, amount: fmtRp(done.landed) },
              ),
            );
          if (movements.length > 0)
            message.success(
              t(
                "piutang.movementsRecorded",
                "{{count}} ad top-up(s) and withdrawal(s) recorded in the Shopee balance.",
                { count: movements.length },
              ),
            );
        }}
      />

      {compact &&
        (() => {
          const r = sales.find((x) => x.key === opened);
          if (!r) return null;
          const customer = db.customers.find(
            (c) => c.id === r.order.customerId,
          );
          const payments = paymentsOf(r.order);
          const methodName = (code: string) =>
            db.paymentMethods.find((m) => m.code === code)?.label ?? code;
          const stateWord = (state: string) =>
            state === "SETTLED"
              ? t("saleDetail.settled", "Settled")
              : state === "PENDING"
                ? t("saleDetail.pending", "Pending")
                : t("saleDetail.due", "Due");
          const line = (
            label: string,
            value: React.ReactNode,
            strong = false,
          ) => (
            <Flex
              justify="space-between"
              gap={SPACE.md}
              style={{ paddingBlock: SPACE.sm }}
            >
              <Typography.Text
                type={strong ? undefined : "secondary"}
                strong={strong}
              >
                {label}
              </Typography.Text>
              <Typography.Text strong>{value}</Typography.Text>
            </Flex>
          );
          const blocked = deleteBlockText(r.order);
          return (
            <Modal
              open
              title={r.code}
              onCancel={() => setOpened(null)}
              destroyOnHidden
              footer={
                <>
                  <Button
                    icon={<EditOutlined aria-hidden />}
                    onClick={() => setEditing(r.order)}
                  >
                    {t("transactions.editSale", "Edit transaction")}
                  </Button>
                  <Button
                    type="primary"
                    icon={<PrinterOutlined aria-hidden />}
                    onClick={() => setReprint(r.order)}
                  >
                    {t("saleDetail.printInvoice", "Print invoice")}
                  </Button>
                </>
              }
            >
              <Flex vertical gap={SPACE.md}>
                <Card size="small">
                  <Flex justify="space-between" align="center">
                    {payTag(r)}
                    <Typography.Text type="secondary">
                      {dayLabel(r.at)}, {dayjs(r.at).format("HH:mm")} ·{" "}
                      {r.channel}
                    </Typography.Text>
                  </Flex>
                  {r.balance.customerOwes > 0 &&
                    line(
                      t("saleDetail.stillOwed", "Still owed"),
                      <Typography.Text type="danger" strong>
                        {fmtRp(r.balance.customerOwes)}
                      </Typography.Text>,
                    )}
                  {r.balance.nextDueAt !== undefined &&
                    line(
                      t("saleDetail.promisedBy", "Promised by"),
                      fmtDate(r.balance.nextDueAt),
                    )}
                  {r.ref !== undefined &&
                    line(t("transactions.referenceId", "Reference ID"), r.ref)}
                </Card>
                <Card
                  size="small"
                  title={t("transactions.customer", "Customer")}
                >
                  <Flex align="center" gap={SPACE.md}>
                    <Avatar style={{ flexShrink: 0 }}>
                      {r.customer.slice(0, 2).toUpperCase()}
                    </Avatar>
                    <Flex vertical style={{ flex: 1, minWidth: 0 }}>
                      <Typography.Text strong>{r.customer}</Typography.Text>
                      {customer?.phone && (
                        <Typography.Text type="secondary">
                          {customer.phone}
                        </Typography.Text>
                      )}
                    </Flex>
                    {customer?.phone && (
                      <Link
                        to={`/chat?phone=${encodeURIComponent(customer.phone)}`}
                      >
                        <Button icon={<MessageOutlined aria-hidden />}>
                          {t("tabs.chat", "Chat")}
                        </Button>
                      </Link>
                    )}
                  </Flex>
                </Card>
                <Card size="small" title={t("saleDetail.units", "Units")}>
                  {r.lines.length === 0 ? (
                    <Typography.Text type="secondary">
                      {fmtNone()}
                    </Typography.Text>
                  ) : (
                    r.lines.map((l, i) => (
                      <Flex
                        key={`${i}-${l.serial}`}
                        justify="space-between"
                        gap={SPACE.sm}
                        style={{ paddingBlock: SPACE.xs }}
                      >
                        <Flex vertical style={{ minWidth: 0 }}>
                          <Typography.Text strong>
                            {l.product ?? fmtNone()}
                          </Typography.Text>
                          <Typography.Text type="secondary" code>
                            {l.serial}
                          </Typography.Text>
                          {l.returned && (
                            <Tag
                              color="purple"
                              style={{ alignSelf: "flex-start" }}
                            >
                              {t("transactions.stReturned", "Returned")}
                            </Tag>
                          )}
                        </Flex>
                        {r.order.prices[l.serial] !== undefined && (
                          <Typography.Text
                            strong
                            style={{ whiteSpace: "nowrap" }}
                          >
                            {fmtRp(r.order.prices[l.serial]!)}
                          </Typography.Text>
                        )}
                      </Flex>
                    ))
                  )}
                </Card>
                <Card size="small">
                  {r.order.discount > 0 &&
                    line(
                      t("saleDetail.discount", "Discount"),
                      fmtRp(r.order.discount),
                    )}
                  {line(
                    t("saleDetail.total", "Total"),
                    fmtRp(r.balance.total),
                    true,
                  )}
                  {line(
                    t("transactions.received", "Received"),
                    fmtSigned(netReceived(r)),
                  )}
                </Card>
                <Card size="small" title={t("saleDetail.payments", "Payments")}>
                  {payments.length === 0 ? (
                    <Typography.Text type="secondary">
                      {fmtNone()}
                    </Typography.Text>
                  ) : (
                    payments.map((p) => (
                      <Flex
                        key={p.id}
                        justify="space-between"
                        gap={SPACE.sm}
                        style={{ paddingBlock: SPACE.xs }}
                      >
                        <Flex vertical>
                          <Typography.Text>
                            {methodName(p.method)}
                          </Typography.Text>
                          <Typography.Text type="secondary">
                            {stateWord(p.state)}
                          </Typography.Text>
                        </Flex>
                        <Typography.Text strong>
                          {fmtRp(p.amount)}
                        </Typography.Text>
                      </Flex>
                    ))
                  )}
                </Card>
                {/* The rare, destructive door, at the foot of the sale
                    rather than beside the two buttons people use. */}
                <Button
                  danger
                  type="text"
                  icon={<DeleteOutlined aria-hidden />}
                  disabled={canApprove && blocked !== undefined}
                  onClick={() => {
                    setOpened(null);
                    if (canApprove) removeSale(r.order);
                    else setAskingDelete(r.order);
                  }}
                  style={{ alignSelf: "flex-start" }}
                >
                  {canApprove
                    ? t("transactions.deleteSale", "Delete transaction")
                    : t("saleDetail.requestDelete", "Request delete")}
                </Button>
                {canApprove && blocked !== undefined && (
                  <Typography.Text
                    type="secondary"
                    style={{ fontSize: TYPE.sm }}
                  >
                    {blocked}
                  </Typography.Text>
                )}
              </Flex>
            </Modal>
          );
        })()}

      <InvoiceModal
        db={db}
        {...(reprint ? { order: reprint } : {})}
        open={reprint !== null}
        onClose={() => setReprint(null)}
      />
    </PageContainer>
  );
}

/**
 * Hands the list's shown rows up to the page, for the phone's Export row in
 * the app bar's More sheet (2026-11-16) — which sits outside the list and so
 * cannot be handed them the way the desktop's button beside the list is.
 * Renders nothing.
 */
function ShownRows<T>({
  rows,
  onChange,
}: {
  readonly rows: readonly T[];
  readonly onChange: (rows: readonly T[]) => void;
}) {
  // The list hands over a fresh array on every render (its columns are
  // rebuilt each time), so only a change of CONTENT is passed up — passing
  // every new array would re-render the page, which rebuilds the array.
  const last = useRef<readonly T[] | null>(null);
  useEffect(() => {
    const prev = last.current;
    if (
      prev !== null &&
      prev.length === rows.length &&
      prev.every((r, i) => r === rows[i])
    )
      return;
    last.current = rows;
    onChange(rows);
  }, [rows, onChange]);
  return null;
}
