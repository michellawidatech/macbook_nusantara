/**
 * The till. Sells specific serials, takes the money, and records what was
 * negotiated to get there.
 *
 * A sale can start from nothing or from a reservation. Starting from a
 * reservation is the common case for anything sold over chat: the unit and the
 * customer were agreed days ago, so re-picking them here is re-doing work the
 * shop already did — and re-doing it is where the wrong serial gets sold.
 *
 * ## ONE screen, since 2026-08-27 (owner revision)
 *
 * It was three wizard steps, then two, and is now none: the till is the whole
 * page. The owner's rule is unchanged — *the design should accommodate rapid
 * and lots of new transactions*.
 *
 * ## The 2026-09-01 reshape (owner ask)
 *
 * Three things moved, and they all move in the same direction: the RIGHT pane
 * becomes the sale, and everything that is not the sale goes below it.
 *
 * 1. **The right pane is what is being sold and what it costs.** The basket,
 *    the suggestions that go with it, and the money — nothing else. It is
 *    `position: sticky`, so scrolling a long catalogue on the left no longer
 *    scrolls the total out of sight, and the total panel is pinned to the
 *    BOTTOM of that pane rather than merely being last in it.
 * 2. **A collapsible *Payment detail* section** below the till holds
 *    everything the basket used to carry — discount, trade-in, extra charge,
 *    channel, payment method — plus the customer and attribution fields that
 *    were already down there. One place for "how is this being paid and by
 *    whom", folded shut, because the commonest sale in the shop answers none
 *    of it.
 * 3. **Margin comes off the line and into a dialog.** A live percentage beside
 *    every price was the shop's cost on screen whenever a customer could see
 *    it. The eye button opens the same figures — see `LineDetail`.
 *
 * ## What a negotiated price now records
 *
 * The subtotal is the LIST price and the negotiation is its own line: a
 * *bargain* when a machine goes out under the asking price, an *upsell* when
 * it goes out over. `lib/pos.ts` owns the arithmetic, `Order.listPrices` keeps
 * the snapshot both figures are derived from, and Settings → Salespeople reads
 * the upsell half.
 */
import { ScanButton } from "../../components/ScanButton";
import { GradeTile } from "../../components/GradeTile";
import { useEffect, useMemo, useRef, useState } from "react";
import dayjs from "dayjs";
import { useSearchParams } from "react-router-dom";
import {
  App,
  Alert,
  Button,
  Card,
  Checkbox,
  DatePicker,
  Descriptions,
  Flex,
  Form,
  Input,
  InputNumber,
  Modal,
  Result,
  Select,
  Table,
  Tag,
  theme,
  Tooltip,
  Typography,
} from "antd";
import type { InputRef } from "antd";
import {
  ArrowLeftOutlined,
  ArrowUpOutlined,
  PrinterOutlined,
  PlusOutlined,
  ClockCircleOutlined,
  DeleteOutlined,
  EditOutlined,
  EyeOutlined,
  GiftOutlined,
  ShoppingCartOutlined,
  SwapOutlined,
  UserAddOutlined,
} from "@ant-design/icons";
import { PageContainer } from "../../components/PageContainer";
import { GradeTag } from "../../components/GradeTag";
import { ProTable } from "../../components/ProTable";
import { MoneyInput } from "../../components/MoneyInput";
import {
  RP_SYMBOL,
  groupRupiah,
  moneyFormatter,
  moneyParser,
} from "../../components/money";
import { RequiredAsterisk } from "../../theme/RequiredAsterisk";
import { InvoiceModal } from "../../components/Invoice";
import { fmtRp, fmtDate, fmtDateTime, fmtNone } from "../../lib/format.js";
import {
  BATTERY_GRADE_COLOR,
  batterySettingsFrom,
  readUnitBattery,
} from "../../lib/battery.js";
import {
  bundleProgress,
  describeDiscount,
  fitAllDiscounts,
  unusedBundles,
  type BasketLine,
  type DiscountBlocker,
  type DiscountFit,
} from "../../lib/pricing.js";
import {
  saleTotals,
  shelfCategories,
  shelfRows,
  type TradeInLine,
} from "../../lib/pos.js";
import { describeDiscountText } from "../../lib/discountText.js";
import {
  recommendFor,
  type SignalKey,
  type WhyReason,
} from "../../lib/recommend.js";
import {
  activeHolds,
  heldItems,
  isVisit,
  openVisits,
  productItems,
  reprojectHolds,
  softHolds,
} from "../../lib/reservations.js";
import { dpHeldSerials, dpToApply, recordDpBlock } from "../../lib/dp.js";
import { RecordDpModal } from "../../components/RecordDpModal";
import {
  ADDRESS_FIELDS,
  composeAddress,
  EMPTY_ADDRESS,
  missingAddressParts,
  type AddressParts,
} from "../../lib/address.js";
import {
  useDb,
  mutate,
  nextId,
  currentStaffName,
  docCode,
  appendEvent,
  ensureQcDescription,
  purgeQcPhotos,
} from "../../mock/store.js";
import {
  bookTradeIn,
  newTradeInPayment,
  TRADE_IN_EXPENSE,
  TRADE_IN_METHOD,
  tradeInSplit,
} from "../../lib/tradeIn.js";
import {
  SALE_CHANNELS,
  channelOf,
  type SaleSource,
} from "../../lib/channels.js";
import { gradeText } from "../../lib/condition.js";
import {
  resolveSerialQuery,
  serialMatchesQuery,
  serialNamedBy,
} from "../../lib/serialInput.js";
import { EnumTag } from "../../components/EnumTag";
import { UNIT_STATUS } from "../../i18n/enumLabels.js";
import { averageCost, onHand, takeFrom } from "../../lib/stock.js";
import { priceOf as unitListPrice } from "../../lib/unitPrice.js";
import { isSettled } from "../../lib/salePayments.js";
import {
  customerLabel,
  customerLine,
  customerWithPhone,
  hasContact,
} from "../../lib/customers.js";
import {
  TILL_METHODS,
  canPayInPart,
  isMarketplaceMethod,
  partsForChannel,
  refMissing,
  saleRefNeeded,
  tillMethod,
  tillPayments,
  tillProblems,
  phoneExempt,
  phoneOk,
  tillRows,
  toggleTillMethod,
  type TillMethod,
  type TillPart,
  type TillProblem,
  type TillRow,
} from "../../lib/tillPayments.js";
import { costIndex } from "../../lib/service.js";
import { useScanTarget } from "../../hooks/useScanTarget.js";
import { draftKey, usePersistentState } from "../../hooks/usePersistentState";
import {
  FIELD,
  asBoolean,
  asListOf,
  asOneOf,
  asShape,
  asString,
  hasShape,
} from "../../lib/draftGuards.js";
import { useLayoutMode } from "../../layouts/useLayoutMode.js";
import { TradeInDialog } from "./TradeInDialog.js";
import type { Order, OrderFee } from "../../mock/seed.js";
import { useTranslation } from "react-i18next";
import { COLUMN } from "../../theme/tokens";

interface Line {
  serial?: string;
  /** What this customer is being charged. Undefined means "the list price". */
  price?: number;
}

/**
 * Some pieces of a counted product — an accessory — on the sale
 * (2026-09-19). No serial: which mouse goes out is not a question anybody
 * asks, only how many.
 */
interface QtyLine {
  id: string;
  skuId: string;
  qty: number;
  /** Per piece. Undefined means the variant's asking price. */
  price?: number;
}

/*
 * The sale being built, kept on this device (owner ask 2026-09-21: *"all the
 * things of the user input will be saved locally"*).
 *
 * The in-app tab strip used to keep a half-built sale alive while somebody
 * glanced at Inventory; it is gone, so everything typed here is written to
 * `localStorage` as it is typed and read back when the till opens — after a
 * navigation, a reload, or in a browser tab the till was dragged into. What a
 * finished sale clears is what `submit` resets, exactly as before.
 *
 * Each value is read through a guard (`lib/draftGuards.ts`): a draft written by
 * an older build that no longer fits is dropped, not rendered.
 */
const TILL_DRAFT = (name: string) => draftKey(`till.${name}`);
const isLine = (v: unknown): v is Line =>
  hasShape(v, { serial: FIELD.optString, price: FIELD.optNumber });
const isQtyLine = (v: unknown): v is QtyLine =>
  hasShape(v, {
    id: FIELD.string,
    skuId: FIELD.string,
    qty: FIELD.number,
    price: FIELD.optNumber,
  });
const isTillPart = (v: unknown): v is TillPart =>
  hasShape(v, {
    method: (m) => TILL_METHODS.some((x) => x.key === m),
    split: FIELD.optNumber,
    paid: FIELD.optNumber,
    ref: FIELD.optString,
  });
const isFee = (v: unknown): v is OrderFee =>
  hasShape(v, { id: FIELD.string, label: FIELD.string, amount: FIELD.number });
const isTradeIn = (v: unknown): v is TradeInLine =>
  hasShape(v, {
    id: FIELD.string,
    label: FIELD.string,
    value: FIELD.number,
    serial: FIELD.optString,
    note: FIELD.optString,
    skuId: FIELD.optString,
    grade: FIELD.optString,
    condition: (c) => c === undefined || c === "NEW" || c === "SECOND",
  });
const isText = (v: unknown): v is string => typeof v === "string";
/** An empty basket still shows its one empty line. */
const parseLines = (v: unknown): Line[] | undefined => {
  const lines = asListOf(isLine)(v);
  return lines === undefined || lines.length === 0 ? undefined : lines;
};
const parseAddress = asShape<AddressParts>(
  Object.fromEntries(Object.keys(EMPTY_ADDRESS).map((k) => [k, FIELD.string])),
);
const parseChannel = asOneOf<SaleSource>(SALE_CHANNELS.map((c) => c.value));
const parseStep = asOneOf<"PRODUCTS" | "PAYMENT">(["PRODUCTS", "PAYMENT"]);

/**
 * A reservation's channel maps onto the sale's channel where the two mean the
 * same thing. Anything else (a walk-in under another name, a channel the till
 * does not record sales against) leaves the sale source alone rather than
 * guessing.
 *
 * Keyed on the reservation source's NAME because that list is a Settings
 * table — a new marketplace is a row staff add, not a deploy — so there is no
 * id to match on that would survive them renaming it.
 */
const SOURCE_BY_RESERVATION: Record<string, SaleSource> = {
  Instagram: "INSTAGRAM",
  WhatsApp: "WHATSAPP",
  Shopee: "SHOPEE",
  Tokopedia: "TOKOPEDIA",
  TikTok: "TIKTOK",
  "Walk-in": "OFFLINE",
};

/** What a discount's shape is called on screen. */
const DISCOUNT_KIND: Record<string, string> = {
  PCT: "Percentage",
  NOMINAL: "Amount",
  BUNDLE: "Bundle",
};

/**
 * What an extra charge can be for (owner ask 2026-09-01).
 *
 * The charge used to be a free-text box, and free text is how one shop ends up
 * with "ongkir", "Ongkir", "delivery" and "kirim" as four different things in
 * a report. These are the shop's own categories, offered as a list that can
 * still be typed into — a charge nobody anticipated is a real thing, and
 * refusing it would send the cashier back to putting it in the note.
 *
 * They are the English labels and therefore their own catalogue keys, exactly
 * as `SALE_CHANNELS` is — `t()` runs at the render site below.
 */
const EXTRA_CATEGORIES = [
  "Shipping",
  "Shopping bag",
  "Installation",
  "Extended warranty",
  "Data transfer",
] as const;

/**
 * How much of the pane's height the totals panel may take before the basket
 * above it starts scrolling instead.
 *
 * The whole right column is `position: sticky` and bounded by the viewport, so
 * something has to give when a basket runs to fifteen machines. What gives is
 * the basket — it scrolls inside its own box — because the totals are the one
 * thing on this screen that must never require a scroll to read.
 */
const STICKY_INSET = 24;

/**
 * How many suggestions the basket shows before "See more" (owner ask
 * 2026-09-01).
 *
 * Three, because the panel it sits in is the sale: the basket above it and the
 * total below it are what the cashier is working on, and a suggestion list
 * long enough to push either off the screen has stopped being a suggestion.
 * `lib/recommend.ts` already caps its own output per kind — this is the
 * further trim to what fits beside a customer waiting.
 */
const SUGGESTIONS_SHOWN = 3;

/**
 * One row of the discount picker: what the code is, what it is worth here, and
 * — when it is not usable — what would make it usable.
 *
 * A blocker is rendered from its tagged shape rather than from a sentence the
 * pricing module made up, because that module has no `t()` in scope. See
 * `DiscountBlocker`.
 */
function DiscountRow({
  fit,
  selected,
  onPick,
}: {
  fit: DiscountFit;
  selected: boolean;
  onPick: () => void;
}) {
  const { t } = useTranslation();
  const {
    token: {
      colorBorderSecondary,
      colorPrimary,
      colorPrimaryBg,
      colorTextDisabled,
      borderRadius,
    },
  } = theme.useToken();
  const d = fit.discount;

  const say = (b: DiscountBlocker): string => {
    switch (b.kind) {
      case "INACTIVE":
        return t(
          "pos.blockInactive",
          "Switched off. Turn it back on under Discounts.",
        );
      case "NOT_STARTED":
        return t("pos.blockNotStarted", "Does not start until {{date}}.", {
          date: fmtDate(b.date),
        });
      case "ENDED":
        return t("pos.blockEnded", "Ended on {{date}}.", {
          date: fmtDate(b.date),
        });
      case "USED_UP":
        return t(
          "pos.blockUsedUp",
          "All {{limit}} uses have been claimed. Raise the limit under Discounts.",
          { limit: b.limit },
        );
      case "EMPTY_BASKET":
        return t(
          "pos.blockEmptyBasket",
          "Add a unit to the sale first — a discount needs something to come off.",
        );
      case "OUT_OF_SCOPE":
        return t(
          "pos.blockOutOfScope",
          "Nothing on this sale is from “{{scope}}”. Add one and it applies.",
          { scope: b.scope },
        );
      case "BUNDLE_SHORT":
        return t(
          "pos.blockBundleShort",
          "Add {{need}} more unit(s) from “{{scope}}” to complete the bundle.",
          { need: b.need, scope: b.scope },
        );
      case "NO_SAVING":
        return t(
          "pos.blockNoSaving",
          "It applies, but it comes to nothing on this basket.",
        );
    }
  };

  return (
    <button
      type="button"
      // A real button, not a clickable div: an ineligible code has to be
      // reachable by a screen reader and skipped by the Tab key in the same
      // breath, and `disabled` is the one attribute that does both.
      disabled={!fit.eligible}
      aria-pressed={selected}
      onClick={onPick}
      style={{
        display: "block",
        width: "100%",
        textAlign: "start",
        padding: "8px 12px",
        borderRadius,
        border: `1px solid ${selected ? colorPrimary : colorBorderSecondary}`,
        background: selected ? colorPrimaryBg : "transparent",
        cursor: fit.eligible ? "pointer" : "not-allowed",
        // Greyed, not hidden. The row still has to be readable — the sentence
        // under it is the whole point of showing it.
        opacity: fit.eligible ? 1 : 0.55,
        font: "inherit",
        color: "inherit",
      }}
    >
      <Flex justify="space-between" align="flex-start" gap={12} wrap>
        <Flex vertical gap={2} style={{ minWidth: 0 }}>
          <Flex gap={8} align="center" wrap>
            <strong>{d.code}</strong>
            <Tag>{t(DISCOUNT_KIND[d.type] ?? d.type)}</Tag>
            <Typography.Text type="secondary">
              {describeDiscountText(describeDiscount(d), t)}
            </Typography.Text>
          </Flex>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {d.name} · {d.scope || t("pos.allProducts", "All products")}
          </Typography.Text>
          {fit.blockers.map((b) => (
            <Typography.Text
              key={b.kind}
              style={{ fontSize: 12, color: colorTextDisabled }}
            >
              {say(b)}
            </Typography.Text>
          ))}
        </Flex>
        {fit.eligible && (
          <Typography.Text type="success" strong>
            −{fmtRp(fit.saving)}
          </Typography.Text>
        )}
      </Flex>
    </button>
  );
}

export function StockOutPage() {
  const { t } = useTranslation();
  const db = useDb();
  const { message } = App.useApp();
  const { compact } = useLayoutMode();
  const [params, setParams] = useSearchParams();
  const [lines, setLines] = usePersistentState<Line[]>(
    TILL_DRAFT("lines"),
    [{}],
    parseLines,
  );
  const [qtyLines, setQtyLines] = usePersistentState<QtyLine[]>(
    TILL_DRAFT("qtyLines"),
    [],
    asListOf(isQtyLine),
  );
  const [customerId, setCustomerId] = usePersistentState<string | undefined>(
    TILL_DRAFT("customer"),
    undefined,
    asString,
  );
  /**
   * The discount, as a code and nothing else (owner revision 2026-09-01).
   *
   * The picker used to also offer a free percentage and a free amount, and
   * both are gone at the owner's ask. They were a second way of doing what a
   * discount code does, with none of what a code carries — no name on the
   * receipt, no window, no usage limit, nothing for the discount report to
   * group by. A price agreed at the counter is now a *bargain* on the line it
   * was agreed on, which is what it always actually was.
   */
  const [discountId, setDiscountId] = usePersistentState<string | undefined>(
    TILL_DRAFT("discount"),
    undefined,
    asString,
  );
  const [source, setSource] = usePersistentState<SaleSource>(
    TILL_DRAFT("channel"),
    "OFFLINE",
    parseChannel,
  );
  const [referralId, setReferralId] = usePersistentState<string | undefined>(
    TILL_DRAFT("referral"),
    undefined,
    asString,
  );
  const [shipped, setShipped] = usePersistentState<boolean>(
    TILL_DRAFT("shipped"),
    false,
    asBoolean,
  );
  /**
   * The shipping address, held in parts and composed on submit.
   *
   * `lib/address.ts` explains why: the order stores one line, but asking for
   * one line is how half of them arrived without a postcode.
   */
  const [address, setAddress] = usePersistentState<AddressParts>(
    TILL_DRAFT("address"),
    EMPTY_ADDRESS,
    parseAddress,
  );
  /**
   * A saved address of the chosen customer, when one was picked from the
   * dropdown (owner ask 2026-09-01). Held as the composed line rather than
   * parsed back into parts: `composeAddress` is one-way, and guessing which
   * comma was the kecamatan is exactly the mess the parts form exists to end.
   */
  const [savedAddressId, setSavedAddressId] = usePersistentState<
    string | undefined
  >(TILL_DRAFT("savedAddress"), undefined, asString);
  /**
   * How the customer is paying: the chips picked, in the order they were
   * picked, with what was typed for each (owner revision 2026-09-19 — see
   * `lib/tillPayments.ts`). Transfer, Cash, Shopee, Tokopedia; several at
   * once is a split, and a lowered "actual paid" is a part payment.
   *
   * Every payment is still written with a `PaymentMethod` CODE, never a label
   * (2026-09-09): the cash-and-bank balance sorts a movement by that field.
   */
  const [payParts, setPayParts] = usePersistentState<readonly TillPart[]>(
    TILL_DRAFT("payParts"),
    [{ method: "TUNAI" }],
    asListOf(isTillPart),
  );
  /**
   * The SALE's own marketplace order number — only asked when its channel is a
   * marketplace and no part is paid through one (`saleRefNeeded`). A Shopee or
   * Tokopedia part carries its own, in its row (owner revision 2026-09-21).
   */
  const [payRef, setPayRef] = usePersistentState<string>(
    TILL_DRAFT("payRef"),
    "",
    asString,
  );
  /**
   * Where the money a trade-in worth more than the bill went (owner ask
   * 2026-10-31: *"0671705342 BCA // ABDUL BASID"*) — written on the sale's
   * payment, and read by the Trade-in purchase row on Income & Expense.
   */
  const [payoutTo, setPayoutTo] = usePersistentState<string>(
    TILL_DRAFT("payoutTo"),
    "",
    asString,
  );
  /** The payout transfer's reference number (owner 2026-10-31). */
  const [payoutRef, setPayoutRef] = usePersistentState<string>(
    TILL_DRAFT("payoutRef"),
    "",
    asString,
  );
  /** When the customer promised to pay what they still owe, if they said. */
  const [payDueAt, setPayDueAt] = usePersistentState<string | undefined>(
    TILL_DRAFT("payDueAt"),
    undefined,
    asString,
  );
  /**
   * Set once *Pay & finish* has found the payment incomplete, so the boxes
   * that need an answer say so in red — not before, or a box would be red
   * from the moment the page opened.
   */
  const [payChecked, setPayChecked] = useState(false);
  const [salesmanId, setSalesmanId] = usePersistentState<string | undefined>(
    TILL_DRAFT("salesperson"),
    undefined,
    asString,
  );
  /**
   * Which of the till's two steps is on screen (owner revision 2026-09-01).
   *
   * It was a collapsible *Payment detail* accordion under the catalogue, and
   * the owner's verdict was that the collapsing was the problem rather than
   * the placement: *"instead of drop down of payment detail I think after the
   * 1st page we can just redirect to the payment detail"*. Six sections that
   * each have to be opened is six decisions about what to look at before any
   * of them can be answered.
   *
   * So it is two steps, and the RIGHT pane is on both. `PRODUCTS` is the
   * catalogue and the basket; `PAYMENT` swaps the catalogue for every
   * remaining field, all of them open, with the same sale still visible beside
   * them. Not a wizard — the sale can be finished from either step, and *Go
   * back to products* is one click.
   */
  const [step, setStep] = usePersistentState<"PRODUCTS" | "PAYMENT">(
    TILL_DRAFT("step"),
    "PRODUCTS",
    parseStep,
  );
  /** Scroll target, so moving between steps starts at the top. */
  const detailsRef = useRef<HTMLDivElement>(null);
  const goToPayment = () => {
    setStep("PAYMENT");
    /*
     * After the section has rendered — a ref cannot be scrolled to before the
     * node exists.
     *
     * Feature-checked, not just null-checked. `scrollIntoView` is absent in
     * jsdom and in a couple of older mobile browsers, and this is decoration:
     * the step has already changed by the time it runs, so throwing here would
     * cost the user nothing except an error in the console. The test suite
     * caught exactly that.
     */
    requestAnimationFrame(() => {
      const node = detailsRef.current;
      if (typeof node?.scrollIntoView === "function") {
        node.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
  };
  const [shelfQuery, setShelfQuery] = usePersistentState<string>(
    TILL_DRAFT("search"),
    "",
    asString,
  );
  /** The catalogue's category chip. Undefined is "Semua". */
  const [category, setCategory] = usePersistentState<string | undefined>(
    TILL_DRAFT("category"),
    undefined,
    asString,
  );
  /**
   * Which catalogue row's serials are being chosen between — a variant in one
   * grade, by `ShelfRow.key`.
   *
   * The chooser opens whenever there is a CHOICE (owner answer 2026-08-27) —
   * battery, shelf and the QC note are worth reading before a particular
   * second-hand laptop goes out of the door. When one machine is all that is
   * left of a row there is nothing to choose, so tapping the row puts that
   * machine straight in the basket (owner revision 2026-08-27) — see
   * `pickFromRow`.
   */
  const [pickingRow, setPickingRow] = useState<string>();
  /** The chooser's serial search (owner ask 2026-10-08). */
  const [chooserQuery, setChooserQuery] = useState("");
  /**
   * Its box, focused when the dialog opens and again after each pick.
   * `autoFocus` loses: the Modal's focus trap moves the caret to its first
   * button as it opens, so the box takes it back a tick later. Not on
   * `afterOpenChange`, which waits for the open animation — a frame that a
   * background tab never draws.
   */
  const chooserSearch = useRef<InputRef>(null);
  useEffect(() => {
    if (pickingRow === undefined) return;
    const id = window.setTimeout(() => chooserSearch.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [pickingRow]);
  /**
   * The charges the shop is adding on top (owner ask 2026-09-01: *"additional
   * fee could be more than 1"*).
   *
   * A list, because shipping and a shopping bag are two different things on
   * one receipt. Each row carries its own category and amount; `saleTotals`
   * sums them and `Order.fees` stores the breakdown.
   */
  const [fees, setFees] = usePersistentState<OrderFee[]>(
    TILL_DRAFT("fees"),
    [],
    asListOf(isFee),
  );
  const addFee = () =>
    setFees((prev) => [...prev, { id: nextId("fee"), label: "", amount: 0 }]);
  const setFee = (id: string, patch: Partial<OrderFee>) =>
    setFees((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  const dropFee = (id: string) =>
    setFees((prev) => prev.filter((f) => f.id !== id));
  /** Fees worth charging for: named or not, they have to be worth something. */
  const liveFees = fees.filter((f) => f.amount > 0);
  /** How many suggestions are shown before "See more". */
  const [showAllSuggestions, setShowAllSuggestions] = useState(false);
  /** Machines taken in against the bill. See `TradeInDialog`. */
  const [tradeIns, setTradeIns] = usePersistentState<TradeInLine[]>(
    TILL_DRAFT("tradeIns"),
    [],
    asListOf(isTradeIn),
  );
  const [tradeOpen, setTradeOpen] = useState(false);
  /** The trade-in line being corrected, when the dialog is editing one. */
  const [tradeEditing, setTradeEditing] = useState<TradeInLine | null>(null);
  const [discountOpen, setDiscountOpen] = useState(false);
  /** The basket line whose price breakdown is open — the eye button. */
  const [inspecting, setInspecting] = useState<number | null>(null);
  /**
   * Whether the "record this sale?" dialog is open (owner ask 2026-09-01).
   *
   * This replaces the two-press dance a below-cost line used to require —
   * press once for a warning toast, press again to mean it. That worked and
   * was easy to miss: the warning was a toast, and the second press looked
   * exactly like the first. The dialog states the same fact where it cannot
   * be scrolled past, and a sale is a thing worth confirming whether or not
   * anything is under cost.
   */
  const [confirming, setConfirming] = useState(false);
  /**
   * The sale that was just written, held so the page can say so.
   *
   * Separate from `invoiceFor` because they answer different questions: this
   * is "it is recorded, here is its number", and that is "here is the paper".
   * One is always shown and the other is offered.
   */
  const [recorded, setRecorded] = useState<Order | null>(null);
  const batterySettings = batterySettingsFrom(db.settings);
  /**
   * The sale that was just recorded, held only so its invoice can be offered.
   * Cleared when the modal closes — the order itself lives in the store, and
   * keeping a second copy around after the print would be two sources of truth
   * for one receipt.
   */
  const [invoiceFor, setInvoiceFor] = useState<Order | null>(null);
  const [newCustomerOpen, setNewCustomerOpen] = useState(false);
  const [reservationPickerOpen, setReservationPickerOpen] = useState(false);
  /** The reservation a DP is being recorded on, from the picker (2026-10-27). */
  const [dpFor, setDpFor] = useState<string | null>(null);
  /**
   * The catalogue as a dialog, on a phone (owner ask 2026-09-01).
   *
   * Never opened on a desktop, where the catalogue is a column. `compact` is
   * what decides which of the two the page renders — see `mobileLayout`.
   */
  const [catalogueOpen, setCatalogueOpen] = useState(false);
  /** Reservations this sale is fulfilling, so submitting can close them. */
  const [fromReservations, setFromReservations] = usePersistentState<string[]>(
    TILL_DRAFT("reservations"),
    [],
    asListOf(isText),
  );
  const [ncForm] = Form.useForm<{ name: string; phone: string }>();

  /**
   * What this till can sell. A unit a paid DP holds is off sale for anyone
   * else (owner, 2026-10-27) — it stays only for the sale loaded FROM its
   * own reservation. A hold without a DP never reaches DIRESERVASI.
   */
  const sellable = useMemo(() => {
    const dpHeld = dpHeldSerials(db);
    return db.units.filter((u) => {
      if (u.status !== "TERSEDIA" && u.status !== "DIRESERVASI") return false;
      const holder = dpHeld.get(u.serial);
      return holder === undefined || fromReservations.includes(holder);
    });
  }, [db, fromReservations]);
  // Holds with a unit still waiting, then the bot's open visits (2026-10-27):
  // a visit holds nothing, but the customer standing at the counter is the
  // one the bot booked, and picking it loads them into the sale.
  const activeReservations = useMemo(
    () => [
      ...activeHolds(db),
      ...openVisits(db),
      // A DP whose hold ran out (2026-10-27): nothing is held, but the
      // customer may still come and the DP still counts toward their sale.
      ...db.reservations.filter(
        (r) =>
          r.status === "ACTIVE" &&
          dpToApply(r) !== undefined &&
          heldItems(db, r).length === 0,
      ),
    ],
    [db],
  );

  const skuOf = (serial?: string) =>
    db.skus.find(
      (s) => s.id === db.units.find((u) => u.serial === serial)?.skuId,
    );
  const customer = db.customers.find((c) => c.id === customerId);
  // A customer the server refused (owner report 2026-12-01: a number already
  // saved) is taken back off the screen by the store, but the till — and the
  // draft it keeps on this device — still named it, so every sale after it
  // was refused too (`Order_customerId_fkey`). The pages render only once the
  // store is loaded, so an id that is not in it is gone for good.
  useEffect(() => {
    if (customerId !== undefined && customer === undefined) {
      setCustomerId(undefined);
      setSavedAddressId(undefined);
    }
  }, [customerId, customer, setCustomerId, setSavedAddressId]);
  /** A reserved product's name (2026-11-13: a reservation can name one). */
  const productLine = (skuId: string | undefined) => {
    const sku = db.skus.find((s) => s.id === skuId);
    return sku ? `${sku.name} ${sku.variantLabel}`.trim() : fmtNone();
  };

  /**
   * Fill the form from one or more reservations: the units become the lines,
   * the customer becomes the sale's customer, and the reservation's channel
   * becomes the sale's channel where the two agree. Prices are left to autofill
   * from the unit, exactly as a hand-picked line does.
   *
   * Prefill only ever *fills blanks*. If the operator already picked a customer
   * it is not overwritten — a prefill that clobbers a deliberate choice is
   * worse than no prefill.
   */
  const applyReservations = (ids: string[], only?: readonly string[]) => {
    const picked = db.reservations.filter((r) => ids.includes(r.id));
    if (!picked.length) return;
    // A visit brings the customer and the channel, and no unit: nothing was
    // held, so what they buy is picked off the shelf like any other sale. So
    // does a DP whose hold ran out (2026-10-27): the units went back on sale,
    // but the customer came after all and the DP still counts toward it.
    const wantedSerials = only ? new Set(only) : null;
    const stillWanted = picked.flatMap((r) =>
      heldItems(db, r).filter(
        (i) => !wantedSerials || wantedSerials.has(i.serial),
      ),
    );
    if (
      picked.every(isVisit) ||
      (stillWanted.length === 0 && picked.some((r) => dpToApply(r)))
    ) {
      const visit = picked.find((r) => dpToApply(r)) ?? picked[0]!;
      setCustomerId((prev) => prev ?? visit.customerId);
      const channel = db.reservationSources.find(
        (s) => s.id === visit.sourceId,
      )?.name;
      const mapped = channel ? SOURCE_BY_RESERVATION[channel] : undefined;
      if (mapped && source === "OFFLINE") pickChannel(mapped);
      setFromReservations((prev) => [...new Set([...prev, visit.id])]);
      setReservationPickerOpen(false);
      const who = db.customers.find((c) => c.id === visit.customerId);
      const dp = dpToApply(visit);
      const wantedProducts = productItems(visit).map((i) =>
        productLine(i.skuId),
      );
      message.success(
        wantedProducts.length > 0
          ? t(
              "pos.loadedProducts",
              "Loaded {{name}} from {{code}} — reserved {{products}}{{dp}}. Pick the unit off the shelf.",
              {
                name: who ? customerLabel(who) : fmtNone(),
                code: visit.code,
                products: wantedProducts.join(", "),
                dp: dp
                  ? t("pos.loadedProductsDp", ", DP {{amount}}", {
                      amount: fmtRp(dp.amount),
                    })
                  : "",
              },
            )
          : dp
            ? t(
                "pos.loadedDp",
                "Loaded {{name}} and the DP of {{amount}} from {{code}} — pick the unit(s) off the shelf.",
                {
                  name: who ? customerLabel(who) : fmtNone(),
                  amount: fmtRp(dp.amount),
                  code: visit.code,
                },
              )
            : t(
                "pos.loadedFromVisit",
                "Loaded {{name}} from the visit {{code}}.",
                {
                  name: who ? customerLabel(who) : fmtNone(),
                  code: visit.code,
                },
              ),
      );
      return;
    }
    // A hold can be collected in pieces (owner decision 2026-08-26), so the
    // caller may name which machines are being taken. Naming none takes
    // everything still on hold, which is what "sell this reservation" means.
    const wanted = only ? new Set(only) : null;
    const serials = picked.flatMap((r) =>
      heldItems(db, r)
        .filter((i) => !wanted || wanted.has(i.serial))
        .map((i) => i.serial),
    );
    if (serials.length === 0) {
      message.info(
        t(
          "pos.nothingLeftOnHold",
          "Nothing on that reservation is still being held.",
        ),
      );
      return;
    }
    setLines((prev) => {
      const kept = prev.filter((l) => l.serial && !serials.includes(l.serial));
      return [...kept, ...serials.map((serial) => ({ serial }))];
    });
    setCustomerId((prev) => prev ?? picked[0]!.customerId);
    const channel = db.reservationSources.find(
      (s) => s.id === picked[0]!.sourceId,
    )?.name;
    const mapped = channel ? SOURCE_BY_RESERVATION[channel] : undefined;
    // Only over the default: a channel somebody picked is their answer.
    if (mapped && source === "OFFLINE") pickChannel(mapped);
    setFromReservations((prev) => [
      ...new Set([...prev, ...picked.map((r) => r.id)]),
    ]);
    setReservationPickerOpen(false);
    message.success(
      t("pos.loadedFromHold", "Loaded {{count}} unit(s) from {{code}}.", {
        count: serials.length,
        code: picked.map((r) => r.code).join(", "),
      }),
    );
  };

  /*
   * Arriving with a unit to sell (`?serial=`, Inventory's "sell"). It joins
   * the basket kept on this device rather than replacing it, and the param is
   * cleared once taken, so a refresh does not put back a line somebody has
   * since removed.
   */
  const serialParam = params.get("serial");
  useEffect(() => {
    if (!serialParam) return;
    setLines((prev) =>
      prev.some((l) => l.serial === serialParam)
        ? prev
        : [...prev.filter((l) => l.serial), { serial: serialParam }],
    );
    const next = new URLSearchParams(params);
    next.delete("serial");
    setParams(next, { replace: true });
  }, [serialParam]);

  /*
   * A basket kept on this device can outlive its units: another till may have
   * sold one, or a hold may have been released, since the line was added. Such
   * a line comes off the sale, and the person is told which — before they are
   * halfway through taking the money for it.
   */
  useEffect(() => {
    const gone = lines
      .map((l) => l.serial)
      .filter(
        (serial): serial is string =>
          serial !== undefined && !sellable.some((u) => u.serial === serial),
      );
    if (gone.length === 0) return;
    setLines((prev) => {
      const kept = prev.filter(
        (l) => l.serial === undefined || !gone.includes(l.serial),
      );
      return kept.length > 0 ? kept : [{}];
    });
    message.warning(
      t(
        "pos.draftUnitGone",
        "{{serials}} is no longer for sale and was taken off this sale.",
        { serials: gone.join(", ") },
      ),
    );
  }, [sellable]);

  // Arriving from the Reservations page's "sell this now" button. The param is
  // cleared once consumed so a refresh does not re-apply it over later edits.
  const reservationParam = params.get("reservation");
  // Which machines out of that hold. Absent means all of them — see
  // `applyReservations`. The Reservations page sends this when the operator
  // ticked some but not all of a batch.
  const reservationSerials = params.get("serials");
  useEffect(() => {
    if (!reservationParam) return;
    applyReservations(
      [reservationParam],
      reservationSerials ? reservationSerials.split(",") : undefined,
    );
    const next = new URLSearchParams(params);
    next.delete("reservation");
    next.delete("serials");
    setParams(next, { replace: true });
    // Runs once per distinct incoming id; `applyReservations` reads fresh state
    // through the setter callbacks above rather than closing over it.
  }, [reservationParam]);

  /**
   * What this serial is LISTED at — the price of the MACHINE, since
   * 2026-09-08.
   *
   * Per serial again (owner revision), falling back to the variant's asking
   * price for a machine nobody has priced. It matters most here: two 2017 Airs
   * of one variant can differ by Rp1.500.000, and a till quoting the catalogue
   * figure for both would report every sale of the good one as a bargain and
   * every sale of the tired one as an upsell.
   *
   * The per-line override is a different thing entirely and is what makes a
   * bargain: this is what the shop asks for THIS machine, and the override is
   * what it settled for once, on this sale, with this customer.
   */
  const listedPriceOf = (serial?: string) => {
    const unit = serial ? db.units.find((u) => u.serial === serial) : undefined;
    const sku = skuOf(serial);
    if (!sku) return undefined;
    return unit ? unitListPrice(unit, sku.price) : sku.price;
  };
  const priceOf = listedPriceOf;

  /** A counted product's asking price per piece — the variant's. */
  const countedListPrice = (skuId: string) =>
    db.skus.find((s) => s.id === skuId)?.price ?? 0;
  /** What one piece of a counted product costs the shop — the moving average. */
  const countedCost = (skuId: string) => averageCost(db, skuId);
  /** Pieces of a counted product the shop holds, everywhere. */
  const countedOnHand = (skuId: string) => onHand(db.stockMoves, skuId);

  /**
   * The basket, resolved to the prices that will actually be charged.
   *
   * Bundle discounts need to know WHICH units are being bought, not merely what
   * they add up to, so the basket — not the subtotal — is what the pricing
   * rules are handed.
   */
  const basket: BasketLine[] = useMemo(
    () => [
      ...lines
        .filter((l) => l.serial)
        .map((l) => ({
          serial: l.serial!,
          price: l.price ?? priceOf(l.serial) ?? 0,
        })),
      // One entry per PIECE of a counted product: a bundle counts pieces.
      ...qtyLines.flatMap((q) =>
        Array.from({ length: q.qty }, () => ({
          skuId: q.skuId,
          price: q.price ?? countedListPrice(q.skuId),
        })),
      ),
    ],
    // `db.skus` as well as `db.units`: an un-overridden line is priced through
    // `priceOf` → `skuOf` → `db.skus`, so a variant repriced on the Products
    // page while this sale is open must reach the basket. Without it the
    // basket, the discount fits, the suggestions and the totals all go on
    // quoting the old asking price. `totals` below already lists both.
    [lines, qtyLines, db.units, db.skus],
  );
  const rule = db.discounts.find((x) => x.id === discountId);

  /**
   * Every discount the shop has, scored against this basket.
   *
   * All of them, eligible or not (owner decision 2026-08-26) — see
   * `fitAllDiscounts`. The picker below renders this list directly, so what is
   * on screen and what the till would actually charge come from one
   * calculation rather than two that can disagree.
   */
  const fits = useMemo(() => fitAllDiscounts(db, basket), [db, basket]);
  const chosenFit = fits.find((f) => f.discount.id === discountId);
  // The FIT's saving, not `discountAmount`'s: the fit is zero when the code is
  // blocked, and it can be blocked for reasons the arithmetic never looks at —
  // an expired date, a used-up limit. A basket still holding a selection whose
  // window closed while the sale was open must charge full price rather than
  // honour it silently.
  const discountValue = chosenFit?.saving ?? 0;

  /**
   * The whole sale's arithmetic, in `lib/pos.ts` rather than here.
   *
   * The list prices go in alongside the charged ones since 2026-09-01, which
   * is what lets the subtotal stay the shop's own price list while the total
   * follows what was actually agreed.
   */
  /**
   * What each machine has cost the shop, indexed once per store change. The
   * totals, the below-cost check and the price detail all ask, and the check
   * runs on every render. See `costIndex` in lib/service.ts.
   */
  const costOf = useMemo(
    () => costIndex(db),
    [db.pos, db.units, db.events, db.services],
  );
  /** The unit lines alone, for the arithmetic that is per unit. */
  const unitBasket = basket.filter((l) => l.serial);
  const totals = useMemo(
    () =>
      saleTotals({
        prices: [
          ...unitBasket.map((l) => l.price),
          ...qtyLines.map(
            (q) => (q.price ?? countedListPrice(q.skuId)) * q.qty,
          ),
        ],
        listPrices: [
          ...unitBasket.map((l) => priceOf(l.serial) ?? l.price),
          ...qtyLines.map((q) => countedListPrice(q.skuId) * q.qty),
        ],
        // What each machine ACTUALLY cost the shop: what it was bought for,
        // its share of its invoice's shipping and tax (owner ask 2026-09-15 —
        // *"divided across all units evenly for the COGS and margin
        // calculation"*), and every repair charged against it (2026-09-08). A
        // margin that leaves either out flatters every machine that came by
        // courier or went to the bench.
        costs: [
          ...unitBasket.map((l) => {
            const u = db.units.find((x) => x.serial === l.serial);
            return u ? costOf(u).total : 0;
          }),
          ...qtyLines.map((q) => countedCost(q.skuId) * q.qty),
        ],
        discount: discountValue,
        extra: liveFees,
        tradeIns,
      }),
    [
      basket,
      qtyLines,
      db.units,
      db.skus,
      db.stockMoves,
      costOf,
      discountValue,
      liveFees,
      tradeIns,
    ],
  );
  const total = totals.total;

  /**
   * A reservation's DP this sale takes (owner, 2026-10-27): it came in on its
   * own day, so it counts toward the bill automatically and the chips below
   * ask only for the rest. It goes on the order as the SAME payment
   * (`SalePayment.reservationId`), never a copy — see lib/dp.ts.
   */
  const dpPaid = useMemo(
    () =>
      fromReservations.flatMap((id) => {
        const r = db.reservations.find((x) => x.id === id);
        const dp = r ? dpToApply(r) : undefined;
        return dp && r ? [{ payment: dp, code: r.code }] : [];
      }),
    [fromReservations, db.reservations],
  );
  const dpTotal = dpPaid.reduce((n, d) => n + d.payment.amount, 0);
  /**
   * Every trade-in recorded the same way (owner 2026-10-31, `lib/tradeIn.ts`):
   * the sale is its whole bill, the trade-in pays as much of it as it covers,
   * the customer hands over the rest — and a trade-in worth more leaves the
   * shop paying the customer the difference (`payout`), in cash or by
   * transfer.
   */
  /** The part of the bill not already covered by a DP. */
  const billLeft = Math.max(0, totals.order.total - dpTotal);
  const split = tradeInSplit({ billLeft, credit: totals.tradeCredit });
  const tradeOver = split.payout > 0;
  /** What the shop hands the customer: the trade-in less what they owed. */
  const payout = split.payout;
  /** How the payout leaves the shop — cash or a transfer, nothing else. */
  const payoutMethod: TillMethod =
    payParts[0] !== undefined && canPayInPart(payParts[0].method)
      ? payParts[0].method
      : "TUNAI";
  /** What the sale is recorded at — `Order.total`: the whole bill. */
  const recordedTotal = totals.order.total;
  /** What is still to collect at the counter, after any DP and trade-in. */
  const collect = split.collect;
  /**
   * Units on this sale reserved for SOMEBODY ELSE who paid no DP (2026-10-27)
   * — on sale all along, so sellable; the confirmation names them, and
   * recording the sale takes each off its hold and leaves a task to tell
   * that customer.
   */
  const softHeld = useMemo(() => softHolds(db), [db]);
  /** Who a softly reserved unit is reserved for, as the tags say it. */
  const reservedFor = (serial: string): string => {
    const r = softHeld.get(serial);
    const c = db.customers.find((x) => x.id === r?.customerId);
    return c ? customerLabel(c) : (r?.code ?? fmtNone());
  };
  const soldOver = lines.flatMap((l) => {
    const r = l.serial ? softHeld.get(l.serial) : undefined;
    return r && l.serial && !fromReservations.includes(r.id)
      ? [{ serial: l.serial, reservation: r }]
      : [];
  });

  /**
   * The payment chips with their arithmetic done — each part's split, what
   * was paid on it and what is still owed (`lib/tillPayments.ts`).
   *
   * Against `total`, what is left to COLLECT after a trade-in. The payments
   * are money, and a traded-in unit is not: they used to be written against
   * the bill before the trade-in, so a Rp10jt sale with a Rp2jt trade-in put
   * Rp10jt of cash in a drawer that had received eight.
   */
  const payRows = tillRows(collect, payParts);
  /** Change one payment row — what was typed against one chip. */
  const setPart = (i: number, patch: Partial<TillPart>) =>
    setPayParts((parts) =>
      parts.map((p, j) => (j === i ? { ...p, ...patch } : p)),
    );
  /** The sale's own number is asked only when no part can carry one. */
  const saleRefShown = saleRefNeeded(source, payParts);
  const saleRef = saleRefShown ? payRef : "";
  const payProblems = tillProblems({
    total: collect,
    source,
    parts: payParts,
    ref: saleRef,
    // A debt needs somebody to collect it from (owner ask 2026-09-24).
    debtor: customer ?? null,
    phone: customer?.phone ?? null,
  });
  /**
   * What the customer card still owes an answer to: a phone number (every sale
   * outside the marketplaces) or a debtor. One sentence, the stricter first.
   */
  const customerProblem = payProblems.find(
    (p) => p === "NO_PHONE" || p === "NO_DEBTOR",
  );
  /** …and the customer box goes red once *Pay & finish* has asked. */
  const customerMissing = payChecked && customerProblem !== undefined;
  /**
   * A picked customer with no usable number, off the marketplaces: the card
   * takes it there, at the counter, rather than sending staff to Customers.
   */
  const phoneWanted =
    customer !== undefined && !phoneExempt(source) && !phoneOk(customer.phone);
  /** What is typed into that box, and why it was refused. Per customer. */
  const [phoneEntry, setPhoneEntry] = useState<{
    id?: string;
    value: string;
    error?: string;
  }>({ value: "" });
  const phoneBox =
    phoneEntry.id === customer?.id
      ? phoneEntry
      : { value: "", error: undefined };
  const savePhone = () => {
    if (!customer) return;
    const value = phoneBox.value.trim();
    // One number, one customer: PostgreSQL refuses the second.
    const other = customerWithPhone(db.customers, value, customer.id);
    const error = !phoneOk(value)
      ? t("till.phoneShort", "Type the whole number — at least 9 digits.")
      : other
        ? t(
            "customers.phoneTaken",
            "This number is already saved as {{name}}.",
            {
              name: customerLabel(other),
            },
          )
        : undefined;
    if (error) {
      setPhoneEntry({ id: customer.id, value: phoneBox.value, error });
      return;
    }
    mutate((d) => {
      const c = d.customers.find((x) => x.id === customer.id);
      if (c) c.phone = value;
    });
  };
  /** A method, spelled for a person. Shopee and Tokopedia are names. */
  const methodLabel = (m: TillMethod): string =>
    m === "TRANSFER"
      ? t("pos.methodTransfer", "Transfer")
      : m === "TUNAI"
        ? t("pos.methodCash", "Cash")
        : m === "SHOPEE"
          ? "Shopee"
          : "Tokopedia";
  /** Why the payment cannot be recorded yet, in a sentence. */
  const payProblemText = (p: TillProblem): string => {
    switch (p) {
      case "NO_METHOD":
        return t("pos.payNeedsMethod", "Pick how the customer is paying.");
      case "SPLIT_OVER":
        return t(
          "pos.paySplitOver",
          "The split amounts come to {{over}} more than the total.",
          { over: fmtRp(payRows.splitOver) },
        );
      case "PAID_OVER":
        return t(
          "pos.payPaidOver",
          "Actual paid cannot be more than its split amount.",
        );
      case "NO_REF":
        return t(
          "pos.payNeedsRefs",
          "Type the marketplace's order number for every Shopee or Tokopedia payment.",
        );
      case "NO_PHONE":
        return t(
          "till.noPhone",
          "Add the customer's phone number — every sale outside Shopee, Tokopedia and TikTok needs one.",
        );
      case "NO_DEBTOR":
        return t(
          "pos.payNeedsDebtor",
          "{{amount}} is still owed — add the customer's name or phone number (either is enough).",
          { amount: fmtRp(payRows.owed) },
        );
    }
  };
  /**
   * A channel, and the chip it implies: a Shopee sale is paid through Shopee
   * and a Tokopedia sale through Tokopedia (`partsForChannel`).
   */
  const pickChannel = (next: SaleSource) => {
    setPayParts((parts) => partsForChannel(next, source, parts));
    setSource(next);
  };

  /** The catalogue, and the chips above it. */
  const catalogue = useMemo(
    () =>
      shelfRows(db, {
        query: shelfQuery,
        category,
        taken: lines.map((l) => l.serial).filter(Boolean) as string[],
        takenQty: Object.fromEntries(qtyLines.map((q) => [q.skuId, q.qty])),
      }),
    [db, shelfQuery, category, lines, qtyLines],
  );
  /** Chips come from ALL sellable stock, so they do not vanish as you filter. */
  const categories = useMemo(() => shelfCategories(shelfRows(db)), [db]);

  /** How the chosen bundle is landing, so the form can narrate it. */
  const chosenBundle =
    rule?.type === "BUNDLE" ? bundleProgress(db, rule, basket) : null;
  /** Live bundles this basket already earns but has not claimed. */
  const missedBundles = useMemo(
    () => unusedBundles(db, basket, discountId),
    [db.discounts, basket, discountId],
  );
  const suggestions = useMemo(() => recommendFor(db, basket), [db, basket]);
  /**
   * A recommendation's reason, said in the operator's own language.
   *
   * `lib/recommend.ts` hands back a tagged `WhyReason` rather than a sentence,
   * for the reason `DiscountBlocker` does: a lib has no `t()` in scope, and a
   * sentence built there is both untranslatable and invisible to
   * `test/i18n.test.ts`, which finds missing Indonesian by reading `t()` call
   * sites. So the four phrasings live here, where the sweep can see them.
   */
  const whyText = (why: WhyReason): string => {
    switch (why.kind) {
      case "STEP_UP":
        return t(
          "pos.whyStepUp",
          "{{step}} more than the {{name}} {{variant}} on this sale.",
          {
            step: fmtRp(why.step),
            name: why.fromName,
            variant: why.fromVariant,
          },
        );
      case "MODEL_RULE":
        return t(
          "pos.whyModelRule",
          "{{pct}}% of past sales of what is in this basket also took one of these.",
          { pct: Math.round(why.confidence * 100) },
        );
      case "CATEGORY_RULE":
        return t(
          "pos.whyCategoryRule",
          "Bought alongside {{category}} on {{count}} past sale(s).",
          { category: why.category, count: why.support },
        );
      case "NO_HISTORY":
        return t(
          "pos.whyNoHistory",
          "Goes alongside the {{products}} on this sale — no past receipt has carried both yet.",
          { products: why.withProducts },
        );
    }
  };
  const shownSuggestions = showAllSuggestions
    ? suggestions
    : suggestions.slice(0, SUGGESTIONS_SHOWN);

  /** Lines priced under what the shop paid — flagged, never silently allowed. */
  const belowCost = [
    ...lines.filter((l) => {
      if (!l.serial) return false;
      const unit = db.units.find((u) => u.serial === l.serial);
      const asking = l.price ?? priceOf(l.serial) ?? 0;
      return unit !== undefined && asking > 0 && asking < costOf(unit).total;
    }),
    ...qtyLines.filter((q) => {
      const asking = q.price ?? countedListPrice(q.skuId);
      return asking > 0 && asking < countedCost(q.skuId);
    }),
  ];

  const submit = () => {
    const chosen = lines.filter((l) => l.serial);
    const counted = qtyLines.filter((q) => q.qty > 0);
    if (chosen.length === 0 && counted.length === 0)
      return void message.warning(
        t("pos.pickAtLeastOne", "Pick at least one unit from inventory."),
      );
    // A counted product can only go out if the shelf holds it — another
    // till may have sold the last one since this basket was built.
    const short = counted.find((q) => countedOnHand(q.skuId) < q.qty);
    if (short) {
      return void message.error(
        t("pos.countedShort", "Only {{count}} {{product}} left in stock.", {
          count: countedOnHand(short.skuId),
          product: countedName(short.skuId),
        }),
      );
    }
    // A loss-making line is sometimes deliberate — clearing dead stock,
    // honouring a promise — so it is named in the confirmation dialog rather
    // than refused here. What it will not do is go through unnoticed.
    // The salesperson stopped being required on 2026-08-27, and it was the
    // owner's call about which fields a fast sale may skip. It cost a hole in
    // the per-staff figures either way: staff faced with a blocking dialog on
    // a queue picked whichever name was first in the list, which is a worse
    // hole than an empty one because it looks like data.
    //
    // The channel is still required, and is in the payment-detail section with
    // a default of "In store" — which is what nine sales in ten are.

    // Names the fields rather than saying "add the address": the form is six
    // boxes, and "incomplete" without saying which one is a hunt.
    if (shipped) {
      const missing = missingAddressParts(address);
      if (missing.length > 0) {
        goToPayment();
        return void message.warning(
          t(
            "pos.addressStillNeeds",
            "The shipping address still needs: {{fields}}.",
            { fields: missing.join(", ") },
          ),
        );
      }
    }

    /*
     * Every charge, with a name.
     *
     * A fee typed as an amount and left unlabelled is still a real charge —
     * refusing it would lose money the shop is owed — so it is given the
     * generic word rather than dropped. The category list is what usually
     * fills this in.
     */
    const namedFees: OrderFee[] = liveFees.map((f) => ({
      ...f,
      label: f.label.trim() || t("pos.extra", "Extra"),
    }));

    // The order is built BEFORE the mutation rather than inside it, because the
    // invoice needs the very row that was written. Reaching back into the store
    // for "the newest order" would be a guess that a second till could break.
    const code = docCode("SI");
    const prices: Record<string, number> = {};
    const listPrices: Record<string, number> = {};
    for (const l of chosen) {
      const listed = priceOf(l.serial) ?? 0;
      prices[l.serial!] = l.price ?? listed;
      // Snapshotted, because `Sku.price` is what the shop asks TODAY and a
      // repriced variant would otherwise rewrite history. See `Order.listPrices`.
      listPrices[l.serial!] = listed;
    }
    // What the chips say, as the payment list every finance screen reads.
    const parts = [
      // The DP first: it was paid first, and it is the reservation's own row.
      ...dpPaid.map((d) => d.payment),
      // What the trade-in paid of the bill: not money, not in the balance.
      ...(split.paid > 0
        ? [
            {
              ...newTradeInPayment(nextId("pay"), new Date().toISOString()),
              amount: split.paid,
            },
          ]
        : []),
      ...tillPayments({
        total: collect,
        parts: payParts,
        at: new Date().toISOString(),
        ...(payDueAt ? { dueAt: payDueAt } : {}),
        ...(saleRef.trim() ? { ref: saleRef } : {}),
        newId: () => nextId("pay"),
      }),
    ];
    const order: Order = {
      id: nextId("o"),
      code,
      ts: new Date().toISOString(),
      customerId: customerId ?? null,
      serials: chosen.map((l) => l.serial!),
      prices,
      listPrices,
      ...(counted.length === 0
        ? {}
        : {
            lines: counted.map((q) => ({
              id: q.id,
              skuId: q.skuId,
              qty: q.qty,
              price: q.price ?? countedListPrice(q.skuId),
              listPrice: countedListPrice(q.skuId),
            })),
          }),
      discount: discountValue,
      discountId,
      source,
      salesmanId,
      referralSourceId: referralId,
      // Composed here, from the parts the form collected — see lib/address.ts.
      shippingAddress: shipped ? composeAddress(address) : undefined,
      // The headline method: the first one picked. Each part carries its
      // own on `payments`; a marketplace is the MARKETPLACE code.
      payMethod:
        collect === 0 && !tradeOver && split.paid > 0
          ? TRADE_IN_METHOD
          : tillMethod(
              tradeOver ? payoutMethod : (payParts[0]?.method ?? "TUNAI"),
            ).code,
      /*
       * The bill in parts, and `settled` as a projection over them (owner ask
       * 2026-09-08). A trade-in that covers the whole bill leaves nothing to
       * pay, which is settled rather than forever "unpaid".
       */
      payments: parts,
      settled: recordedTotal === 0 || isSettled(recordedTotal, parts),
      extra: totals.extra || undefined,
      /*
       * `extra` above is the TOTAL and this is its label; `fees` below is the
       * breakdown. Both, because prisma has the first pair and the second is
       * mock-only — see `Order.fees` — and because the invoice has always
       * printed one line.
       *
       * The label names the charge rather than storing an unlabelled number:
       * an `extra` with no note is a figure on an invoice nobody can account
       * for a month later. With several fees it says so and the breakdown
       * carries the detail.
       */
      extraNote:
        totals.extra > 0
          ? namedFees.length === 1
            ? namedFees[0]!.label
            : namedFees.length > 1
              ? t("pos.severalCharges", "{{count}} charges", {
                  count: namedFees.length,
                })
              : shipped
                ? t("Shipping")
                : t("pos.extra", "Extra")
          : undefined,
      fees: namedFees.length > 0 ? namedFees.map((f) => ({ ...f })) : undefined,
      // The QC taken in the dialog goes onto the unit below; the order's
      // `TradeIn` row has no column for it.
      tradeIns:
        tradeIns.length > 0
          ? tradeIns.map(({ qc: _qc, ...x }) => ({ ...x }))
          : undefined,
      total: recordedTotal,
      reservationId: fromReservations[0],
      ...(tradeIns.length > 0 ? { tradeInGross: true } : {}),
    };

    let closed = 0;
    mutate((d) => {
      /*
       * The counted lines leave the shelf on the stock ledger (2026-09-19):
       * one TERJUAL per location a line is taken from — this till's own first
       * — each carrying the moving average as it stood before the sale, which
       * is this line's cost for good.
       */
      const at = new Date().toISOString();
      for (const q of counted) {
        const cost = averageCost(d, q.skuId);
        const from = takeFrom(d.stockMoves, q.skuId, q.qty, d.myWarehouseId);
        for (const part of from ?? []) {
          d.stockMoves.push({
            id: nextId("sm"),
            skuId: q.skuId,
            locationId: part.locationId,
            qty: -part.qty,
            cost,
            type: "TERJUAL",
            at,
            refCode: code,
            orderId: order.id,
            orderLineId: q.id,
            staff: currentStaffName(),
          });
        }
      }
      for (const l of chosen) {
        const unit = d.units.find((u) => u.serial === l.serial)!;
        const price = prices[l.serial!]!;
        // Measured against the variant's asking price. The ledger note is the
        // same promise as before: this sale went out at a different number and
        // here is what it was, on the serial that left the shop.
        const asking = unitListPrice(
          unit,
          d.skus.find((k) => k.id === unit.skuId)?.price ?? 0,
        );
        if (asking !== undefined && price !== asking) {
          /*
           * Translated at the moment it is WRITTEN, and that is the trade.
           *
           * A `UnitEvent` is append-only, so whatever goes in this column is
           * what the timeline shows for the life of the serial — a sentence
           * built here in whatever language the till happened to be in is
           * frozen in it. The right fix is a structured note the reader
           * phrases (the shape `packages/db/src/units.ts` uses for its
           * `TimelineContext`), but `UnitEvent.note` is a single free-text
           * column and CLAUDE.md forbids inventing schema for it.
           *
           * So: the operator's own language, chosen once, by the person who
           * was actually standing there. It at least reads correctly to the
           * shop that recorded it, which the English never did.
           */
          appendEvent(d, l.serial!, {
            type: "DICATAT",
            // Names the sale, so deleting it or swapping this unit off it
            // takes the note too (owner report 2026-11-05).
            refCode: code,
            note:
              price < asking
                ? t(
                    "pos.ledgerBargain",
                    "Bargain on {{code}}: {{from}} → {{to}} (this transaction only)",
                    { code, from: fmtRp(asking), to: fmtRp(price) },
                  )
                : t(
                    "pos.ledgerUpsell",
                    "Upsell on {{code}}: {{from}} → {{to}} (this transaction only)",
                    { code, from: fmtRp(asking), to: fmtRp(price) },
                  ),
          });
        }
        // Nothing is written onto the hold here, and that is the point of the
        // 2026-08-26 reshape: the item's state IS the unit's status, so
        // `TERJUAL` below is what marks it collected. What still has to happen
        // is the HEADER projection, and it happens once, after the loop, in
        // this same mutation — see `reprojectHolds`.
        if (
          d.reservations.some((r) =>
            r.items.some(
              (i) => i.serial === l.serial && unit.status === "DIRESERVASI",
            ),
          )
        ) {
          closed += 1;
        }
        appendEvent(d, l.serial!, {
          type: "TERJUAL",
          toStatus: "TERJUAL",
          refCode: code,
        });
      }
      if (rule) {
        const r = d.discounts.find((x) => x.id === rule.id);
        if (r) r.used += 1;
      }
      // The DP this sale took (2026-10-27): the reservation's own payment is
      // the sale's now too — before the projection, so a hold whose DP is on
      // a sale can close as collected.
      for (const dp of dpPaid) {
        const r = d.reservations.find((x) => x.id === dp.payment.reservationId);
        if (r?.dp) r.dp.orderId = order.id;
      }
      // Sold over a hold nobody paid for (2026-10-27): the unit leaves that
      // hold, the hold says so in its note, and the server leaves a colleague
      // the task of telling the customer.
      for (const { serial, reservation } of soldOver) {
        const r = d.reservations.find((x) => x.id === reservation.id);
        if (!r) continue;
        r.items = r.items.filter((i) => i.serial !== serial);
        const line = t(
          "pos.soldOverNote",
          "{{serial}} was sold to another buyer on {{code}}.",
          { serial, code },
        );
        r.note = r.note.trim() ? `${r.note.trim()}\n${line}` : line;
        if (r.items.length === 0) r.status = "CANCELLED";
      }
      // Header projections, in the same transaction as the sale that moved the
      // units. A hold whose last machine has just gone reads DONE; one with
      // machines left stays ACTIVE, which is what partial collection is.
      reprojectHolds(
        d,
        chosen.map((l) => l.serial!),
      );
      // A visit this sale came out of is done: the customer came and bought
      // (2026-10-27). A visit holds no unit, so nothing above closes it.
      for (const id of fromReservations) {
        const visit = d.reservations.find((r) => r.id === id);
        if (visit && isVisit(visit) && visit.status === "ACTIVE")
          visit.status = "DONE";
      }
      // CLAUDE.md's one sanctioned hard delete: the QC photographs of a
      // machine go, row and file, the moment it is sold. The `UnitEvent`
      // ledger above still records the sale, so the timeline is intact —
      // only the images go. `purgeQcPhotos` carries the reasoning.
      purgeQcPhotos(
        d,
        chosen.map((l) => l.serial!),
      );

      /*
       * A traded machine the shop is KEEPING becomes stock, here, in the same
       * mutation as the sale that bought it.
       *
       * "Tukar tambah / beli unit pelanggan" is two things wearing one button,
       * and the serial is what tells them apart. With one, the shop has bought
       * a machine and it enters at QC with the allowance as its cost —
       * identical in every respect to a machine off a purchase order, because
       * that is what it is. Without one, the trade-in is only a number off the
       * bill: an old phone knocked off the price and taken away by whoever
       * wanted it, with nothing for the shop to track.
       *
       * QC, not TERSEDIA. A machine bought across a counter in the middle of a
       * sale is exactly the one that should not reach the shelf before
       * somebody opens it — even when the dialog has already asked for a
       * grade, because a grade taken at a busy counter is a grade worth
       * confirming at the bench.
       */
      for (const x of tradeIns) {
        bookTradeIn(d, x, {
          code,
          orderId: order.id,
          at,
          staff: currentStaffName(),
          nextId,
          appendEvent,
          ensureQcDescription,
          receivedNote: t(
            "pos.ledgerTradeIn",
            "Trade-in on {{code}}: {{label}}",
            { code, label: x.label },
          ),
          qcNote: t("pos.ledgerTradeInQc", "QC at the till on {{code}}", {
            code,
          }),
        });
      }
      /*
       * The money handed back for a trade-in worth more than the bill — a
       * real expense, reconciled against the bank like any other, carrying
       * who it went to and the transfer's reference (owner 2026-10-31).
       */
      if (tradeOver) {
        d.expenses.unshift({
          id: nextId("e"),
          kind: TRADE_IN_EXPENSE,
          amount: payout,
          date: dayjs(at).format("YYYY-MM-DD"),
          method: tillMethod(payoutMethod).code,
          orderId: order.id,
          ...(payoutTo.trim() ? { note: payoutTo.trim() } : {}),
          ...(payoutRef.trim() ? { ref: payoutRef.trim() } : {}),
          createdAt: at,
        });
      }

      /*
       * A new address the customer has not used before is remembered
       * (owner ask 2026-09-01).
       *
       * On the customer, not on the order — the order already stores the line
       * it shipped to. This is what makes the dropdown useful on the SECOND
       * order, and it is why re-typing six fields for a repeat customer stops
       * happening. Deduped on the composed line, so shipping to the same place
       * twice does not grow the list.
       */
      if (shipped && customerId) {
        const line = composeAddress(address);
        const c = d.customers.find((x) => x.id === customerId);
        if (c && line !== "") {
          const held = c.addresses ?? [];
          if (!held.some((a) => a.line === line)) {
            c.addresses = [...held, { id: nextId("ca"), line }];
          }
        }
      }

      d.orders.unshift(order);
    });
    message.success(
      [
        t("pos.saleRecorded", "Sale recorded."),
        closed > 0 &&
          t("pos.holdsCollected", "{{count}} held unit(s) collected.", {
            count: closed,
          }),
        parts.some((p) => p.channel !== undefined) &&
          t(
            "pos.marketplaceBalanceToast",
            "Its marketplace part is in that marketplace's balance until a withdrawal is recorded.",
          ),
      ]
        .filter(Boolean)
        .join(" "),
    );
    // Say it landed, and offer the paper from there. Printing straight away is
    // a dialog nobody asked for — plenty of sales want no receipt at all — and
    // a toast alone is a confirmation that scrolls past while somebody is
    // counting change.
    setRecorded(order);
    setLines([{}]);
    setQtyLines([]);
    setCustomerId(undefined);
    setDiscountId(undefined);
    setShipped(false);
    setAddress(EMPTY_ADDRESS);
    setSavedAddressId(undefined);
    setFees([]);
    setShowAllSuggestions(false);
    setTradeIns([]);
    setStep("PRODUCTS");
    setFromReservations([]);
    // The channel, the payment method and the salesperson are deliberately NOT
    // reset. They are the same answer for a whole shift — a counter selling
    // ten units in an afternoon sells all ten offline, in cash, under one
    // name — and a till that forgets them between sales asks the same three
    // questions ten times. A SPLIT is not a shift's answer, though: the next
    // sale starts on the first method alone, with nothing typed.
    setPayParts((parts) => [{ method: parts[0]?.method ?? "TUNAI" }]);
    setPayRef("");
    setPayoutTo("");
    setPayoutRef("");
    setPayDueAt(undefined);
    setPayChecked(false);
  };

  /** Put a unit on the sale as a new line. */
  const addSuggestion = (serial: string) => {
    setLines((prev) => [...prev.filter((l) => l.serial), { serial }]);
    message.success(
      t("pos.addedToSale", "{{serial}} added to the sale.", { serial }),
    );
  };

  /**
   * A catalogue row was tapped: choose, or take the only one.
   *
   * The chooser exists for the choice (owner answer 2026-08-27) — but when a
   * variant has exactly one machine left there is no choice to make, and a
   * dialog offering one option is a tap the queue pays for nothing (owner
   * revision 2026-08-27). The single machine goes straight in the basket.
   */
  /**
   * One more piece of a counted product — its line grows, or it gets one.
   * Never past what the shelf holds.
   */
  const addCounted = (skuId: string) => {
    const already = qtyLines.find((q) => q.skuId === skuId)?.qty ?? 0;
    if (already + 1 > countedOnHand(skuId)) {
      message.warning(
        t("pos.countedShort", "Only {{count}} {{product}} left in stock.", {
          count: countedOnHand(skuId),
          product: countedName(skuId),
        }),
      );
      return;
    }
    setQtyLines((prev) =>
      prev.some((q) => q.skuId === skuId)
        ? prev.map((q) => (q.skuId === skuId ? { ...q, qty: q.qty + 1 } : q))
        : [...prev, { id: nextId("ol"), skuId, qty: 1 }],
    );
  };

  /** A counted product, as the basket names it. */
  const countedName = (skuId: string) => {
    const sku = db.skus.find((s) => s.id === skuId);
    return sku ? `${sku.name} ${sku.variantLabel}` : skuId;
  };

  const pickFromRow = (row: (typeof catalogue)[number]) => {
    if (row.counted) {
      addCounted(row.sku.id);
      return;
    }
    const taken = new Set(lines.map((l) => l.serial));
    const left = row.units.filter((u) => !taken.has(u.serial));
    if (left.length === 1) {
      addSuggestion(left[0]!.serial);
      return;
    }
    setChooserQuery("");
    setPickingRow(row.key);
  };

  /**
   * Scan straight onto the sale.
   *
   * The three ways a scan can fail here are genuinely different things, and a
   * counter with a customer waiting needs to be told which one it is: a serial
   * nobody has ever seen, a real unit that is not for sale, and a unit already
   * on this sale. None of them is a dialog — the next scan has to work.
   */
  const scanOntoSale = (raw: string) => {
    /*
     * Resolved rather than merely upper-cased: the machine in the customer's
     * hands carries the shop's own label AND Apple's, and until 2026-08-31 a
     * scan of the second one answered "not a unit we know" about a laptop on
     * the counter. The answer is still always a stored serial — see
     * `resolveSerialQuery`, which finds one or hands the input straight back.
     *
     * Through `resolveSerialQuery` since 2026-09-08, which also puts the
     * marker back on a bare read. The till's box is typed into constantly —
     * a customer reads their serial down the phone — and the number they read
     * off the case has no marker on it.
     */
    const serial = resolveSerialQuery(
      raw,
      db.units.map((u) => u.serial),
      db.suppliers.map((x) => x.code).filter((c): c is string => !!c),
    );
    if (!serial) return;

    if (lines.some((l) => l.serial === serial)) {
      message.warning(
        t("pos.alreadyOnSale", "{{serial}} is already on this sale.", {
          serial,
        }),
      );
      return;
    }
    const unit = db.units.find((u) => u.serial === serial);
    if (unit === undefined) {
      message.error(
        t("pos.notAUnit", "{{serial}} is not a unit we know.", { serial }),
      );
      return;
    }
    if (!sellable.some((u) => u.serial === serial)) {
      message.warning(
        t("pos.cannotBeSold", "{{serial}} is {{status}} — it cannot be sold.", {
          serial,
          status: unit.status,
        }),
      );
      return;
    }
    addSuggestion(serial);
  };

  useScanTarget(scanOntoSale);

  /** Every serial the shop holds — what a typed one is looked up in. */
  const allSerials = useMemo(() => db.units.map((u) => u.serial), [db.units]);

  /**
   * The search box, which is also a serial box (owner ask 2026-09-21): *"when
   * we type in serial number, we should automatically add the unit instead of
   * showing the unit name and choosing it manually."*
   *
   * The moment the text names one unit outright — whole, and not the head of
   * a longer serial the shop also holds (`serialNamedBy`) — a sellable unit
   * goes into the basket and the box empties for the next one. Anything else
   * is a search, exactly as before. Read-only, so nothing is validated: a
   * serial the shop holds is found however it is typed (`resolveSerialQuery`).
   */
  const typeIntoShelf = (value: string) => {
    const serial = serialNamedBy(value, allSerials);
    if (
      serial !== null &&
      sellable.some((u) => u.serial === serial) &&
      !lines.some((l) => l.serial === serial)
    ) {
      addSuggestion(serial);
      setShelfQuery("");
      return;
    }
    setShelfQuery(value);
  };

  /**
   * Enter in the search box: a serial the shop holds goes on the sale now —
   * or is told why not, as a scan would be. A product search is left alone.
   */
  const enterShelf = (value: string) => {
    const serial = resolveSerialQuery(value, allSerials);
    if (!db.units.some((u) => u.serial === serial)) return;
    if (
      sellable.some((u) => u.serial === serial) &&
      !lines.some((l) => l.serial === serial)
    ) {
      addSuggestion(serial);
      setShelfQuery("");
      return;
    }
    scanOntoSale(serial);
  };

  /** A unit the box names that cannot go on this sale, and why not. */
  const namedButNotSellable = (() => {
    const serial = serialNamedBy(shelfQuery, allSerials);
    if (serial === null) return null;
    const unit = db.units.find((u) => u.serial === serial);
    if (!unit) return null;
    if (lines.some((l) => l.serial === serial)) return { unit, onSale: true };
    return sellable.some((u) => u.serial === serial)
      ? null
      : { unit, onSale: false };
  })();

  /**
   * The catalogue — one row per variant and grade, with what is left of it.
   *
   * It listed every sellable SERIAL until 2026-08-27, one row each, and that
   * was honest and useless: a customer points at a machine and says "the Air,
   * the silver one", and the screen answered with forty rows of C02XY… that
   * all looked the same. A till lists models. WHICH machine goes out is a
   * separate question, asked whenever there is a choice — `pickingRow` opens
   * the chooser where a serial's grade and battery are worth reading. A row
   * down to its last machine skips it (owner revision 2026-08-27); see
   * `pickFromRow`.
   *
   * A row with nothing left stays visible, at zero. Rows that vanish as they
   * are clicked move the next one under the cursor, and "we had one of those"
   * is a question the counter asks out loud.
   */
  const cataloguePanel = (
    <Card
      // In the phone's dialog the Modal supplies the title and the frame, so
      // the Card is only here to keep ONE definition of the catalogue. Its
      // chrome would otherwise be a second heading inside the first.
      {...(compact
        ? { variant: "borderless" as const, styles: { body: { padding: 0 } } }
        : {
            title: t("pos.stockCatalogue", "Stock catalogue"),
            style: {
              flex: "1 1 520px",
              minWidth: 320,
              display: "flex",
              flexDirection: "column",
            },
            styles: { body: { flex: 1, minHeight: 0 } },
          })}
      extra={
        compact ? undefined : (
          <Tooltip
            title={
              activeReservations.length
                ? t(
                    "pos.loadFromHold",
                    "Load a unit and customer from a reservation",
                  )
                : t("pos.nothingOnHold", "Nothing is on hold right now")
            }
          >
            <span>
              <Button
                type="primary"
                icon={<ClockCircleOutlined />}
                disabled={activeReservations.length === 0}
                onClick={() => setReservationPickerOpen(true)}
              >
                {t("pos.fromReservations", "Reservations ({{count}})", {
                  count: activeReservations.length,
                })}
              </Button>
            </span>
          </Tooltip>
        )
      }
    >
      <Flex gap={8} style={{ marginBottom: namedButNotSellable ? 4 : 12 }}>
        <Input.Search
          allowClear
          value={shelfQuery}
          onChange={(e) => typeIntoShelf(e.target.value)}
          onSearch={enterShelf}
          placeholder={
            compact
              ? t("pos.searchShort", "Search product or serial")
              : t(
                  "pos.searchOrScan",
                  "Search a product or variant — or type or scan a serial, which goes straight into the basket",
                )
          }
          aria-label={t("pos.searchShelf", "Search the stock")}
          style={{ flex: 1, minWidth: 0 }}
        />
        {/* Phone only (mockup e1): a read goes onto the sale exactly as a
            handheld's scan does. */}
        <ScanButton onScan={scanOntoSale} />
      </Flex>
      {namedButNotSellable && (
        <Flex gap={6} align="center" wrap style={{ marginBottom: 12 }}>
          {namedButNotSellable.onSale ? (
            <Typography.Text type="warning" style={{ fontSize: 12 }}>
              {t("pos.alreadyOnSale", "{{serial}} is already on this sale.", {
                serial: namedButNotSellable.unit.serial,
              })}
            </Typography.Text>
          ) : (
            <>
              <Typography.Text type="warning" style={{ fontSize: 12 }}>
                {t(
                  "pos.namedNotSellable",
                  "{{serial}} cannot be sold — it is",
                  { serial: namedButNotSellable.unit.serial },
                )}
              </Typography.Text>
              <EnumTag
                map={UNIT_STATUS}
                value={namedButNotSellable.unit.status}
              />
            </>
          )}
        </Flex>
      )}

      {/*
       * Category chips. Built from ALL sellable stock rather than from the
       * filtered rows, so the chip you are standing on does not disappear as
       * the search narrows and leave you with no way back to "Semua".
       */}
      <Flex gap={8} wrap style={{ marginBottom: 12 }}>
        <Button
          size="small"
          shape="round"
          type={category === undefined ? "primary" : "default"}
          onClick={() => setCategory(undefined)}
        >
          {t("pos.allCategories", "All")}
        </Button>
        {categories.map((c) => (
          <Button
            key={c}
            size="small"
            shape="round"
            type={category === c ? "primary" : "default"}
            onClick={() => setCategory(category === c ? undefined : c)}
          >
            {c}
          </Button>
        ))}
      </Flex>

      {catalogue.length === 0 ? (
        <Typography.Text type="secondary">
          {t("pos.nothingMatchesThat", "Nothing matches that.")}
        </Typography.Text>
      ) : (
        <Flex vertical>
          {catalogue.map((row) => {
            const out = row.remaining === 0;
            const product = `${row.sku.name} ${row.sku.variantLabel}`;
            const grade = gradeText(row.grade, t("grade.new", "New"));
            return (
              <Flex
                key={row.key}
                align="center"
                gap={12}
                className="pos-shelf-row"
                // A row, not a button, because it holds several things worth
                // reading — but the whole of it is the target. A cashier
                // aiming at a 60px "Add" button with a customer waiting is a
                // cashier who misses it.
                role="button"
                tabIndex={out ? -1 : 0}
                aria-disabled={out || undefined}
                // The grade is in the name: two rows of one variant differ by
                // nothing else.
                aria-label={
                  grade === null
                    ? t("pos.pickFrom", "Choose a {{product}}", { product })
                    : t(
                        "pos.pickFromGrade",
                        "Choose a {{product}}, grade {{grade}}",
                        { product, grade },
                      )
                }
                style={{
                  padding: "10px 8px",
                  cursor: out ? "not-allowed" : "pointer",
                  opacity: out ? 0.45 : 1,
                }}
                onClick={() => !out && pickFromRow(row)}
                onKeyDown={(e) => {
                  if (out) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    pickFromRow(row);
                  }
                }}
              >
                {/*
                 * The grade first, beside the name (owner ask 2026-10-08): a
                 * row is one variant in one grade, so the grade is half of
                 * what the row IS. A slot of one width on every row, filled
                 * or not, so the names line up down the list — a counted
                 * product has no grade and still starts where the others do.
                 * `plain`: a tooltip on a chip inside a row that is itself
                 * one big button would fire on the way past.
                 */}
                {compact ? (
                  // The grade tile on a phone (mockup e1).
                  <GradeTile
                    small
                    grade={row.grade}
                    counted={row.units.length === 0}
                  />
                ) : (
                  <span className="pos-shelf-grade">
                    {row.grade && <GradeTag grade={row.grade} plain />}
                  </span>
                )}
                <Flex vertical style={{ flex: 1, minWidth: 0 }}>
                  <Typography.Text strong ellipsis>
                    {row.sku.name}
                  </Typography.Text>
                  <Typography.Text
                    type="secondary"
                    style={{ fontSize: 12 }}
                    ellipsis
                  >
                    {row.sku.variantLabel}
                  </Typography.Text>
                </Flex>

                <Typography.Text
                  type={out ? "danger" : "warning"}
                  style={{ fontSize: 12, whiteSpace: "nowrap" }}
                >
                  {out
                    ? t("pos.noneLeft", "None left")
                    : t("pos.remaining", "{{count}} left", {
                        count: row.remaining,
                      })}
                </Typography.Text>

                {/* A RANGE since 2026-09-08: the price is per serial, so two
                    machines of one grade can still ask two numbers — a tired
                    battery. `single` collapses it where they agree. */}
                <Typography.Text strong style={{ whiteSpace: "nowrap" }}>
                  {row.price.count === 0
                    ? fmtRp(row.sku.price)
                    : row.price.single
                      ? fmtRp(row.price.min)
                      : `${fmtRp(row.price.min)} – ${fmtRp(row.price.max)}`}
                </Typography.Text>
              </Flex>
            );
          })}
        </Flex>
      )}
    </Card>
  );

  /**
   * One line of the basket: what it is, which machine, and what it is being
   * charged.
   *
   * The margin used to live here as a live percentage beside the price box.
   * It is behind the eye button since 2026-09-01 (owner ask): the number it
   * shows is what the shop PAID, and a customer leaning over the counter to
   * agree a price could read it.
   */
  const cartLine = (l: Line, i: number) => {
    const sku = skuOf(l.serial);
    const listed = priceOf(l.serial) ?? 0;
    const charged = l.price ?? listed;
    const negotiated = charged !== listed && listed > 0;
    return (
      <Flex vertical gap={6} key={l.serial ?? `blank-${i}`}>
        <Flex justify="space-between" align="flex-start" gap={8}>
          <Flex vertical style={{ minWidth: 0 }}>
            <Typography.Text strong ellipsis>
              {sku ? sku.name : t("pos.pickAUnit", "No unit picked")}
            </Typography.Text>
            {/* Product name and variant, then the serial — the owner's order,
                and the order somebody reads a receipt in: what it is, then
                which one. */}
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {sku?.variantLabel ?? fmtNone()}
            </Typography.Text>
            <Typography.Text
              type="secondary"
              style={{ fontSize: 12, fontFamily: "monospace" }}
            >
              {l.serial ?? fmtNone()}
            </Typography.Text>
            {/* Reserved for somebody else, unpaid (2026-10-27). */}
            {soldOver.some((x) => x.serial === l.serial) && (
              <Typography.Text type="warning" style={{ fontSize: 12 }}>
                {t("pos.reservedNotPaid", "Reserved for {{name}}, not paid", {
                  name: reservedFor(l.serial!),
                })}
              </Typography.Text>
            )}
          </Flex>
          <Flex gap={0}>
            <Tooltip
              title={t(
                "pos.inspectLine",
                "List price, what this is being sold for, and the margin",
              )}
            >
              <Button
                type="text"
                size="small"
                aria-label={t(
                  "pos.inspectAria",
                  "Price detail for {{serial}}",
                  {
                    serial: l.serial ?? "",
                  },
                )}
                icon={<EyeOutlined />}
                disabled={!l.serial}
                onClick={() => setInspecting(i)}
              />
            </Tooltip>
            <Tooltip title={t("pos.removeThisLine", "Remove this line")}>
              <Button
                type="text"
                danger
                size="small"
                aria-label={t("pos.removeLineAria", "Remove {{serial}}", {
                  serial: l.serial ?? t("pos.emptyLine", "empty line"),
                })}
                icon={<DeleteOutlined />}
                onClick={() => setLines(lines.filter((_, j) => j !== i))}
              />
            </Tooltip>
          </Flex>
        </Flex>
        <Flex gap={8} align="center">
          <MoneyInput
            style={{ flex: 1 }}
            value={l.price ?? priceOf(l.serial)}
            disabled={!l.serial}
            aria-label={t("pos.linePrice", "Price for {{serial}}", {
              serial: l.serial ?? "",
            })}
            onChange={(v) =>
              setLines(
                lines.map((x, j) =>
                  j === i ? { ...x, price: v ?? undefined } : x,
                ),
              )
            }
          />
          {/*
           * Says only that the price has MOVED and in which direction, never
           * by how much against cost. The amount is in the dialog, which is
           * the whole point of the change: the cashier needs to see at a
           * glance that this line is not the list price, and needs to open
           * something deliberate to see what the shop paid.
           */}
          {negotiated && (
            <Tag
              color={charged < listed ? "orange" : "green"}
              style={{ marginInlineEnd: 0 }}
            >
              {charged < listed
                ? t("pos.bargained", "Bargain")
                : t("pos.upsold", "Upsell")}
            </Tag>
          )}
        </Flex>
      </Flex>
    );
  };

  /**
   * A counted product on the sale: how many, and what each goes for. No
   * serial and no eye button — a mouse's cost is the moving average, the
   * same for every piece, and the margin dialog is about a unit.
   */
  const qtyCartLine = (q: QtyLine) => {
    const sku = db.skus.find((s) => s.id === q.skuId);
    const listed = countedListPrice(q.skuId);
    const charged = q.price ?? listed;
    const negotiated = charged !== listed && listed > 0;
    const setLine = (patch: Partial<QtyLine>) =>
      setQtyLines((prev) =>
        prev.map((x) => (x.id === q.id ? { ...x, ...patch } : x)),
      );
    return (
      <Flex vertical gap={6} key={q.id}>
        <Flex justify="space-between" align="flex-start" gap={8}>
          <Flex vertical style={{ minWidth: 0 }}>
            <Typography.Text strong ellipsis>
              {sku?.name ?? q.skuId}
            </Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {sku?.variantLabel ?? fmtNone()}
            </Typography.Text>
          </Flex>
          <Tooltip title={t("pos.removeThisLine", "Remove this line")}>
            <Button
              type="text"
              danger
              size="small"
              aria-label={t("pos.removeLineAria", "Remove {{serial}}", {
                serial: countedName(q.skuId),
              })}
              icon={<DeleteOutlined />}
              onClick={() =>
                setQtyLines((prev) => prev.filter((x) => x.id !== q.id))
              }
            />
          </Tooltip>
        </Flex>
        <Flex gap={8} align="center">
          <InputNumber
            min={1}
            max={Math.max(1, countedOnHand(q.skuId))}
            precision={0}
            style={{ width: 88 }}
            value={q.qty}
            aria-label={t("pos.lineQty", "How many {{product}}", {
              product: countedName(q.skuId),
            })}
            onChange={(v) =>
              setLine({
                qty: Math.max(
                  1,
                  Math.min(countedOnHand(q.skuId), Math.floor(v ?? 1)),
                ),
              })
            }
          />
          <MoneyInput
            style={{ flex: 1 }}
            value={charged}
            aria-label={t(
              "pos.linePiecePrice",
              "Price per piece of {{product}}",
              {
                product: countedName(q.skuId),
              },
            )}
            onChange={(v) => setLine({ price: v ?? undefined })}
          />
          {negotiated && (
            <Tag
              color={charged < listed ? "orange" : "green"}
              style={{ marginInlineEnd: 0 }}
            >
              {charged < listed
                ? t("pos.bargained", "Bargain")
                : t("pos.upsold", "Upsell")}
            </Tag>
          )}
        </Flex>
      </Flex>
    );
  };

  /**
   * Suggestions, under the basket in the right pane (owner ask 2026-09-01).
   *
   * They used to sit in the optional details section, which is folded shut on
   * the sale they are for: a cashier who never opened it never saw them. Here
   * they are directly under the thing they are about, at the moment the
   * customer is still standing there.
   *
   * Narrow, so the table is two columns and the reasoning is stacked inside
   * the first rather than spread across four. `lib/recommend.ts` is where the
   * ranking is decided; this only draws it.
   */
  const suggestionCard = suggestions.length > 0 && (
    <Card
      size="small"
      title={t("pos.worthOffering", "Worth offering with this sale")}
      extra={
        // Only when there is more to see. A "See more" that reveals nothing is
        // a control that teaches people not to press it.
        suggestions.length > SUGGESTIONS_SHOWN && (
          <Button
            type="link"
            size="small"
            style={{ paddingInline: 0 }}
            onClick={() => setShowAllSuggestions((v) => !v)}
          >
            {showAllSuggestions
              ? t("pos.seeFewer", "See fewer")
              : t("pos.seeMore", "See {{count}} more", {
                  count: suggestions.length - SUGGESTIONS_SHOWN,
                })}
          </Button>
        )
      }
    >
      <Table
        rowKey={(r) => r.serial ?? `sku:${r.skuId ?? ""}`}
        dataSource={shownSuggestions}
        pagination={false}
        size="small"
        showHeader={false}
        columns={[
          {
            key: "unit",
            render: (_, r) => (
              <Flex vertical gap={2}>
                <Flex gap={6} align="center" wrap>
                  {r.kind === "UPGRADE" ? (
                    <Tag color="geekblue" icon={<ArrowUpOutlined />}>
                      {t("pos.upgrade", "Upgrade")}
                    </Tag>
                  ) : (
                    <Tag color="purple" icon={<GiftOutlined />}>
                      {t("pos.addOn", "Add-on")}
                    </Tag>
                  )}
                  <Typography.Text strong>
                    {r.title} {r.variant}
                  </Typography.Text>
                </Flex>
                <Typography.Text
                  type="secondary"
                  style={{ fontSize: 12, fontFamily: "monospace" }}
                >
                  {r.serial}
                </Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {whyText(r.why)}
                </Typography.Text>
                {r.bundle && (
                  <Typography.Text type="success" style={{ fontSize: 12 }}>
                    {t(
                      "pos.suggestCompletesBundle",
                      "Adding this completes {{code}} — {{name}}.",
                      { code: r.bundle.code, name: r.bundle.name },
                    )}
                  </Typography.Text>
                )}
              </Flex>
            ),
          },
          {
            key: "add",
            width: 120,
            align: "right" as const,
            render: (_, r) => (
              <Flex vertical gap={4} align="flex-end">
                <Typography.Text strong style={{ whiteSpace: "nowrap" }}>
                  {fmtRp(r.price)}
                </Typography.Text>
                <Button
                  size="small"
                  type="primary"
                  onClick={() =>
                    r.skuId ? addCounted(r.skuId) : addSuggestion(r.serial!)
                  }
                >
                  {t("pos.addToSale", "Add")}
                </Button>
              </Flex>
            ),
          },
        ]}
      />
    </Card>
  );

  /**
   * The total, on its own dark surface, pinned to the bottom of the pane.
   *
   * Not decoration: this is the number the cashier reads out loud and the
   * customer checks, and it has to be the one thing the eye lands on. The
   * colour comes from the theme token so it is the same green in both modes.
   */
  const totalPanel = (
    <Card
      className="pos-total"
      styles={{ body: { padding: 20 } }}
      // Capped on a phone, where this is anchored to the bottom of the screen:
      // a long breakdown — bargain, discount, extra, trade-in — would
      // otherwise take half the viewport and leave no basket above it.
      style={{
        flex: "0 0 auto",
        ...(compact ? { maxHeight: "50vh", overflow: "auto" } : {}),
      }}
    >
      <Flex vertical gap={8}>
        <Flex justify="space-between">
          <span>{t("pos.subtotal", "Subtotal")}</span>
          <span>{fmtRp(totals.subtotal)}</span>
        </Flex>
        {/*
         * The negotiation, as its own line (owner ask 2026-09-01). The
         * subtotal above is the shop's price list, so a haggled sale can now
         * show what was given away instead of quietly showing a smaller
         * subtotal — which is what the customer is owed a sight of, and what
         * the salesperson's report is made of.
         */}
        {totals.bargain > 0 && (
          <Flex justify="space-between">
            <span>{t("pos.bargain", "Bargain")}</span>
            <span>−{fmtRp(totals.bargain)}</span>
          </Flex>
        )}
        {totals.upsell > 0 && (
          <Flex justify="space-between">
            <span>{t("pos.upsell", "Sold above list")}</span>
            <span>+{fmtRp(totals.upsell)}</span>
          </Flex>
        )}
        {totals.discount > 0 && (
          <Flex justify="space-between">
            <span>{t("pos.discount", "Discount")}</span>
            <span>−{fmtRp(totals.discount)}</span>
          </Flex>
        )}
        {/* One line per charge, not one line for all of them: "Extra
            Rp 165.000" against shipping plus a bag is exactly the receipt line
            nobody can account for later. */}
        {liveFees.map((f) => (
          <Flex key={f.id} justify="space-between">
            <span>{f.label.trim() || t("pos.extra", "Extra")}</span>
            <span>{fmtRp(f.amount)}</span>
          </Flex>
        ))}
        {totals.tradeCredit > 0 && (
          <Flex justify="space-between">
            <span>{t("pos.tradeCredit", "Trade-in")}</span>
            <span>−{fmtRp(totals.tradeCredit)}</span>
          </Flex>
        )}
        <Flex justify="space-between" align="baseline">
          <Typography.Text style={{ fontSize: 16 }}>
            {t("pos.total", "Total")}
          </Typography.Text>
          <Typography.Text strong style={{ fontSize: 26 }}>
            {fmtRp(totals.total)}
          </Typography.Text>
        </Flex>
        {tradeOver && (
          <Flex justify="space-between">
            <strong>{t("pos.payCustomer", "Pay the customer")}</strong>
            <strong>{fmtRp(payout)}</strong>
          </Flex>
        )}
        {/* The DP the reservation already took (2026-10-27): counted toward
            the bill, so the payment below asks only for what is left. */}
        {dpPaid.map((d) => (
          <Flex key={d.payment.id} justify="space-between">
            <span>
              {t("pos.dpAlreadyPaid", "DP already paid ({{code}})", {
                code: d.code,
              })}
            </span>
            <span>−{fmtRp(d.payment.amount)}</span>
          </Flex>
        ))}
        {dpTotal > 0 && (
          <Flex justify="space-between">
            <strong>{t("pos.leftToPay", "Left to pay")}</strong>
            <strong>{fmtRp(collect)}</strong>
          </Flex>
        )}
        {belowCost.length > 0 && (
          <Typography.Text type="danger" style={{ fontSize: 12 }}>
            {t(
              "pos.linesBelowCost",
              "{{count}} line(s) priced below what the shop paid.",
              { count: belowCost.length },
            )}
          </Typography.Text>
        )}

        {/*
         * One button on step one, two on step two (owner revision
         * 2026-09-01).
         *
         * *Pay & finish* used to sit here on BOTH steps, so a sale could be
         * recorded from the catalogue without the payment page ever being
         * seen. The owner removed it: step one now ends in *Continue* and
         * nothing else, which makes the two steps a sequence rather than two
         * places the same thing can be done. It also means the channel and
         * the payment method — the two answers every sale needs — are on a
         * page the cashier has actually looked at.
         */}
        {/*
         * `wrap` + a flex basis rather than `block` on each button. `block` is
         * `width: 100%`, and two of those in one row each asked for the whole
         * card: the pair overflowed the panel and *Pay & finish* was clipped
         * by its right edge. A basis lets them share the row where it fits and
         * stack where it does not, which is the same pair of buttons the CSS
         * beside them is written for.
         */}
        <Flex gap={8} wrap style={{ marginTop: 8 }}>
          {step === "PRODUCTS" ? (
            /*
             * White text when there is nothing to sell (owner ask
             * 2026-09-01). antd greys a disabled button's label against a grey
             * fill, and on this dark green panel that read as a smudge rather
             * than as a button waiting for a product. `.pos-pay-btn` gives it
             * a translucent white ground and a white label.
             */
            <Button
              block
              size="large"
              type="primary"
              className="pos-pay-btn"
              disabled={basket.length === 0}
              onClick={goToPayment}
            >
              {t("pos.continue", "Continue")}
            </Button>
          ) : (
            <>
              <Button
                size="large"
                className="pos-detail-btn"
                style={{ flex: "1 1 180px" }}
                icon={<ArrowLeftOutlined />}
                onClick={() => setStep("PRODUCTS")}
              >
                {t("pos.backToProducts", "Go back to products")}
              </Button>
              <Button
                size="large"
                type="primary"
                className="pos-pay-btn"
                style={{ flex: "1 1 180px" }}
                disabled={basket.length === 0}
                danger={belowCost.length > 0}
                onClick={() => {
                  // Asked here, not in the dialog: the boxes that need an
                  // answer are on this page, and they turn red to say which.
                  if (payProblems.length > 0) {
                    setPayChecked(true);
                    message.warning(payProblemText(payProblems[0]!));
                    // The customer's box is on its own card, below the
                    // payment's; scroll to the one the first problem is on.
                    const card = document.getElementById(
                      payProblems[0] === customerProblem
                        ? "till-customer"
                        : "till-payment",
                    );
                    if (typeof card?.scrollIntoView === "function") {
                      card.scrollIntoView({
                        behavior: "smooth",
                        block: "start",
                      });
                    }
                    return;
                  }
                  setConfirming(true);
                }}
              >
                {t("pos.payAndFinish", "Pay & finish")}
              </Button>
            </>
          )}
        </Flex>
      </Flex>
    </Card>
  );

  /**
   * The right pane: what is being sold, what else to offer, and what it costs.
   *
   * Sticky (owner ask 2026-09-01) — scrolling the catalogue on the left no
   * longer scrolls the money away. The pane is bounded by the viewport and the
   * basket scrolls INSIDE it, so the totals stay pinned to the bottom however
   * long the basket gets. On a phone the two panes stack and stickiness is
   * meaningless, so it is switched off there.
   */
  /**
   * The sale itself — what is in it, and what else to offer.
   *
   * Split out from the pane around it so the phone can reuse it: on a desktop
   * it is the scrolling half of the right column, and on a phone it IS the
   * page. Everything in here is the same either way, which is the point of
   * their being one definition.
   */
  const cartBody = (
    <>
      {/*
       * The two ways to put a machine on the sale, on a phone (owner ask
       * 2026-09-01).
       *
       * There is no room for a catalogue column beside the basket on a 375px
       * screen, and stacking it above meant scrolling past forty products to
       * reach the sale. So the catalogue becomes a full-screen dialog behind a
       * button and the basket gets the page — which is also the honest shape:
       * on a phone, adding a product IS a separate task rather than a panel
       * you glance at.
       */}
      {compact && step === "PRODUCTS" && (
        <Flex gap={8}>
          <Button
            block
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => setCatalogueOpen(true)}
          >
            {t("pos.addProduct", "Add product")}
          </Button>
          <Button
            block
            type="primary"
            icon={<ClockCircleOutlined />}
            disabled={activeReservations.length === 0}
            onClick={() => setReservationPickerOpen(true)}
          >
            {t("pos.fromReservations", "Reservations ({{count}})", {
              count: activeReservations.length,
            })}
          </Button>
        </Flex>
      )}
      {fromReservations.length > 0 && (
        <Alert
          type="info"
          showIcon
          title={t(
            "pos.closesHolds",
            "This sale closes {{count}} reservation(s).",
            { count: fromReservations.length },
          )}
          description={t(
            "pos.recordingItMarksThoseUnits",
            "Recording it marks those units as bought and releases the hold.",
          )}
          closable
          onClose={() => setFromReservations([])}
        />
      )}

      {missedBundles.map(({ discount, progress }) => (
        <Alert
          key={discount.id}
          type="success"
          showIcon
          icon={<GiftOutlined />}
          title={t("pos.qualifiesFor", "This basket qualifies for {{code}}", {
            code: discount.code,
          })}
          description={t(
            "pos.bundleWorth",
            "{{count}} bundle(s) of {{per}}, worth {{saving}} off. Not applied yet.",
            {
              count: progress.complete,
              per: progress.perBundle,
              saving: fmtRp(progress.saving),
            },
          )}
          action={
            <Button
              size="small"
              type="primary"
              onClick={() => setDiscountId(discount.id)}
            >
              {t("pos.applyIt", "Apply it")}
            </Button>
          }
        />
      ))}

      <Card
        title={
          <Flex align="center" gap={8}>
            <ShoppingCartOutlined />
            <span>{t("pos.basket", "Basket")}</span>
          </Flex>
        }
        extra={
          <Typography.Text type="secondary">
            {t("pos.itemCount", "{{count}} item(s)", {
              count: basket.length,
            })}
          </Typography.Text>
        }
        styles={{ body: { paddingBottom: 12 } }}
      >
        {basket.length === 0 ? (
          <Typography.Text type="secondary">
            {t(
              "pos.basketEmpty",
              "Nothing in the basket. Pick a product on the left, or scan a serial.",
            )}
          </Typography.Text>
        ) : (
          <Flex vertical gap={16}>
            {lines.map((l, i) => (l.serial ? cartLine(l, i) : null))}
            {qtyLines.map(qtyCartLine)}
          </Flex>
        )}
      </Card>

      {suggestionCard}
    </>
  );

  /**
   * The right pane on a desktop: the sale, and the money pinned under it.
   *
   * Sticky (owner ask 2026-09-01) — scrolling the catalogue on the left no
   * longer scrolls the money away. The pane is bounded by the viewport and the
   * basket scrolls INSIDE it, so the totals stay pinned to the bottom however
   * long the basket gets.
   */
  const cartPanel = (
    <Flex
      vertical
      gap={12}
      style={{
        // `0 0 auto` with a clamped basis rather than `0 1 460px`: with the
        // row no longer wrapping, a shrinkable basis let the sale panel be
        // squeezed towards nothing on a narrow window instead of the catalogue
        // giving way. The clamp keeps it readable at 360 and lets it take 460
        // when there is room.
        flex: "0 0 auto",
        width: "clamp(320px, 34%, 460px)",
        alignSelf: "flex-start",
        position: "sticky",
        top: 0,
        maxHeight: `calc(100vh - ${STICKY_INSET * 2}px)`,
      }}
    >
      {/* The scrolling half. `minHeight: 0` is what lets it actually shrink —
          a flex child refuses to go below its content without it, and the
          totals below would be pushed off the bottom of the pane. */}
      <Flex
        vertical
        gap={12}
        style={{ flex: 1, minHeight: 0, overflow: "auto" }}
      >
        {cartBody}
      </Flex>

      {totalPanel}
    </Flex>
  );

  /**
   * Everything that is not the basket, in one folded section
   * (owner ask 2026-09-01).
   *
   * Five groups, and the grouping is by the question being answered rather
   * than by which control it happens to use: what comes off the bill, what
   * goes on it, how it is being paid, who is buying, and who gets the credit.
   *
   * Required here: the channel (it has a default), and outside the
   * marketplaces a customer with a phone number.
   */
  /**
   * Everything that is not the basket — step two, all of it on one screen
   * (owner revision 2026-09-01).
   *
   * Five sections, grouped by the question being answered rather than by which
   * control it happens to use: what comes off the bill, what goes on it, how
   * it is being paid, who is buying, and who gets the credit.
   *
   * It was a `Collapse` and every section was shut. The owner's verdict was
   * that the collapsing was the problem: *"all of the collapsed information is
   * no longer collapsed but in 1 screen"*. Six decisions about what to look at
   * before any of them can be answered is five more than a person filling in a
   * form should have to make — and the sections are short enough that the
   * whole of step two fits a scroll.
   *
   * Required here: the channel (it has a default), and outside the
   * marketplaces a customer with a phone number.
   */
  const paymentDetail = (
    <Flex
      vertical
      gap={16}
      ref={detailsRef}
      /*
       * The same flex sizing the catalogue has, which is the owner's *"make
       * the next page ... to be at the left panel (like the previous product
       * page, currently it is full screen)"*.
       *
       * It was `width: 100%`, and that is exactly what made it full screen: a
       * flex item at 100% of the row leaves nothing for the panel beside it,
       * so the basket wrapped underneath and step two lost the sale it is
       * about. `1 1 520px` makes it a column that shares the row and gives way
       * first, `minWidth: 0` lets it actually shrink, and the panel beside it
       * keeps its own width.
       */
      /*
       * On a phone this sits in a COLUMN, where `flex-basis` is a height —
       * `1 1 520px` there would give the form a 520px minimum height and let
       * it grow, which is a statement about the wrong axis entirely. Full
       * width and natural height is what the owner asked for: *"all the
       * section should be full span in mobile"*.
       */
      style={compact ? { width: "100%" } : { flex: "1 1 520px", minWidth: 0 }}
    >
      <Typography.Text type="secondary">
        {t(
          "pos.paymentDetailHint",
          "None of this is required — the sale can be finished from the panel beside it.",
        )}
      </Typography.Text>
      <Card
        key="money"
        title={t("pos.moneyOffTheBill", "Discount & trade-in")}
        extra={
          <Typography.Text type="secondary">
            {totals.discount + totals.tradeCredit > 0
              ? t("pos.comingOff", "−{{amount}}", {
                  amount: fmtRp(totals.discount + totals.tradeCredit),
                })
              : t("pos.nothingOff", "Nothing off")}
          </Typography.Text>
        }
      >
        <Flex vertical gap={16}>
          <Flex vertical gap={8}>
            <Flex justify="space-between" align="center" gap={8}>
              <Typography.Text strong>
                {t("pos.storeDiscount", "Store discount")}
              </Typography.Text>
              <Typography.Text strong>
                −{fmtRp(totals.discount)}
              </Typography.Text>
            </Flex>
            <Button block onClick={() => setDiscountOpen(true)}>
              {rule ? rule.code : t("pos.addDiscount", "Pick a discount code")}
            </Button>
            {rule && (
              <Button
                type="link"
                size="small"
                style={{ alignSelf: "flex-start", paddingInline: 0 }}
                onClick={() => setDiscountId(undefined)}
              >
                {t("pos.clearDiscount", "Take the code off")}
              </Button>
            )}
            {/* Said here rather than left to be discovered: the manual
                      percentage and amount boxes were removed on 2026-09-01,
                      and somebody who used them needs to know where that
                      conversation now lives. */}
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t(
                "pos.negotiateOnTheLine",
                "Agreeing a price at the counter is not a discount — type it on the line in the basket, and it books as a bargain.",
              )}
            </Typography.Text>
          </Flex>

          <Flex vertical gap={8}>
            <Button
              block
              type="dashed"
              icon={<SwapOutlined />}
              onClick={() => setTradeOpen(true)}
            >
              {t("pos.tradeIn", "Trade-in (take the customer's unit)")}
            </Button>
            {tradeIns.map((x) => (
              <Flex key={x.id} justify="space-between" align="center" gap={8}>
                <Typography.Text ellipsis style={{ minWidth: 0 }}>
                  {x.label}
                  {x.serial ? ` · ${x.serial}` : ""}
                </Typography.Text>
                <Flex align="center" gap={4}>
                  <Typography.Text>−{fmtRp(x.value)}</Typography.Text>
                  <Button
                    type="text"
                    size="small"
                    aria-label={t(
                      "pos.editTradeIn",
                      "Edit trade-in {{label}}",
                      {
                        label: x.label,
                      },
                    )}
                    icon={<EditOutlined />}
                    onClick={() => {
                      setTradeEditing(x);
                      setTradeOpen(true);
                    }}
                  />
                  <Button
                    type="text"
                    danger
                    size="small"
                    aria-label={t(
                      "pos.removeTradeIn",
                      "Remove trade-in {{label}}",
                      { label: x.label },
                    )}
                    icon={<DeleteOutlined />}
                    onClick={() =>
                      setTradeIns((prev) => prev.filter((y) => y.id !== x.id))
                    }
                  />
                </Flex>
              </Flex>
            ))}
          </Flex>
        </Flex>
      </Card>
      <Card
        key="charge"
        title={t("pos.additionalFee", "Additional fee")}
        extra={
          <Typography.Text type="secondary">
            {fmtRp(totals.extra)}
          </Typography.Text>
        }
      >
        {/*
         * As many charges as the sale has (owner ask 2026-09-01: *"additional
         * fee could be more than 1"*).
         *
         * Shipping and a shopping bag are two things on one receipt, and the
         * single-charge field this replaces forced them into one line nobody
         * could account for later. Each row is a category and an amount; the
         * totals panel lists them separately and `Order.fees` stores them.
         */}
        <Flex vertical gap={12}>
          {fees.length === 0 && (
            <Typography.Text type="secondary">
              {t(
                "pos.noFeesYet",
                "Nothing extra on this sale. Add a charge for delivery, a bag, a setup — anything the customer is paying for beyond the units.",
              )}
            </Typography.Text>
          )}
          {fees.map((f) => (
            <Flex key={f.id} gap={8} align="center" wrap>
              {/*
               * Searchable AND typable. The list is the shop's own categories,
               * which is what stops "ongkir", "Ongkir" and "delivery" becoming
               * three things in a report — and free text is still allowed,
               * because a charge nobody anticipated is a real charge.
               */}
              <Select
                showSearch
                allowClear
                style={{ flex: "1 1 220px" }}
                value={f.label || undefined}
                onChange={(v: string[] | string | undefined) =>
                  // `tags` mode hands back an array; one entry is all this
                  // takes, and `maxCount` is what keeps it to one.
                  setFee(f.id, {
                    label: Array.isArray(v) ? (v[0] ?? "") : (v ?? ""),
                  })
                }
                mode="tags"
                maxCount={1}
                aria-label={t("pos.feeCategory", "What for")}
                placeholder={t("pos.feePlaceholder", "e.g. Shipping")}
                options={EXTRA_CATEGORIES.map((c) => ({
                  value: t(c),
                  label: t(c),
                }))}
              />
              <MoneyInput
                style={{ flex: "0 1 180px" }}
                value={f.amount || undefined}
                aria-label={t("pos.extraAmount", "Extra charge amount")}
                onChange={(v) => setFee(f.id, { amount: v ?? 0 })}
              />
              <Tooltip title={t("pos.removeFee", "Remove this charge")}>
                <Button
                  type="text"
                  danger
                  aria-label={t("pos.removeFeeAria", "Remove charge {{n}}", {
                    n: f.label || t("pos.extra", "Extra"),
                  })}
                  icon={<DeleteOutlined />}
                  onClick={() => dropFee(f.id)}
                />
              </Tooltip>
            </Flex>
          ))}
          <Button
            type="dashed"
            icon={<PlusOutlined />}
            onClick={addFee}
            style={{ alignSelf: "flex-start" }}
          >
            {t("pos.addFee", "Add a charge")}
          </Button>
        </Flex>
      </Card>
      <Card
        key="pay"
        id="till-payment"
        title={t("pos.channelAndPayment", "Channel & payment method")}
        extra={
          <Typography.Text type="secondary">
            {[
              channelOf(source)?.label ?? source,
              payParts.map((p) => methodLabel(p.method)).join(" + ") ||
                fmtNone(),
            ].join(" · ")}
          </Typography.Text>
        }
      >
        <Flex vertical gap={16}>
          {/* The one field every sale must answer. Chips rather than a
                    select: six channels, and the answer is the same all
                    afternoon. */}
          <Flex vertical gap={6}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t("pos.channel", "CHANNEL")}
            </Typography.Text>
            <Flex gap={6} wrap>
              {SALE_CHANNELS.map((c) => (
                <Button
                  key={c.value}
                  size="small"
                  shape="round"
                  type={source === c.value ? "primary" : "default"}
                  aria-pressed={source === c.value}
                  onClick={() => pickChannel(c.value)}
                >
                  {t(c.label)}
                </Button>
              ))}
            </Flex>
          </Flex>

          {/*
           * How it is paid (owner revision 2026-09-19): four chips, any number
           * of them. One is the whole bill; several are a split, listed below
           * with the amounts. `lib/tillPayments.ts` has the arithmetic.
           */}
          {tradeOver ? (
            /*
             * The trade-in is worth more than the bill (owner ask 2026-10-31):
             * the customer pays nothing and the shop hands them the rest, so
             * the question is how that money leaves — cash or a transfer.
             */
            <Flex vertical gap={6}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t("pos.payoutUpper", "PAY THE CUSTOMER")}
              </Typography.Text>
              <Flex gap={6} wrap>
                {TILL_METHODS.filter((m) => canPayInPart(m.key)).map((m) => (
                  <Button
                    key={m.key}
                    size="small"
                    shape="round"
                    type={payoutMethod === m.key ? "primary" : "default"}
                    aria-pressed={payoutMethod === m.key}
                    aria-label={t(
                      "pos.payoutBy",
                      "Pay the customer by {{method}}",
                      {
                        method: methodLabel(m.key),
                      },
                    )}
                    onClick={() => setPayParts([{ method: m.key }])}
                  >
                    {methodLabel(m.key)}
                  </Button>
                ))}
              </Flex>
              <Typography.Text style={{ fontSize: 12 }}>
                {t(
                  "pos.payoutExplained",
                  "The trade-in is worth more than the bill. The sale is recorded as {{bill}} income and the trade-in as a {{credit}} purchase; hand the customer {{payout}}.",
                  {
                    bill: fmtRp(totals.order.total),
                    credit: fmtRp(totals.tradeCredit),
                    payout: fmtRp(payout),
                  },
                )}
              </Typography.Text>
              <Input
                value={payoutTo}
                onChange={(e) => setPayoutTo(e.target.value)}
                aria-label={t("pos.payoutTo", "Paid to")}
                placeholder={t(
                  "pos.payoutToPlaceholder",
                  "Paid to — e.g. BCA 0671705342 · Abdul Basid",
                )}
              />
              {payoutMethod === "TRANSFER" && (
                <Input
                  value={payoutRef}
                  onChange={(e) => setPayoutRef(e.target.value)}
                  aria-label={t("pos.payoutRef", "Transfer reference")}
                  placeholder={t(
                    "pos.payoutRefPlaceholder",
                    "Transfer reference number",
                  )}
                />
              )}
            </Flex>
          ) : (
            <Flex vertical gap={6}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t("pos.paymentUpper", "PAYMENT")}
              </Typography.Text>
              <Flex gap={6} wrap>
                {TILL_METHODS.map((m) => {
                  const on = payParts.some((p) => p.method === m.key);
                  return (
                    <Button
                      key={m.key}
                      size="small"
                      shape="round"
                      type={on ? "primary" : "default"}
                      aria-pressed={on}
                      // "Shopee" is a channel chip as well; this one is paying.
                      aria-label={t("pos.payBy", "Pay by {{method}}", {
                        method: methodLabel(m.key),
                      })}
                      onClick={() =>
                        setPayParts((parts) =>
                          toggleTillMethod(total, parts, m.key),
                        )
                      }
                    >
                      {methodLabel(m.key)}
                    </Button>
                  );
                })}
              </Flex>
              {payChecked && payProblems.includes("NO_METHOD") && (
                <Typography.Text type="danger" style={{ fontSize: 12 }}>
                  {payProblemText("NO_METHOD")}
                </Typography.Text>
              )}
            </Flex>
          )}

          {payRows.rows.length > 0 && total > 0 && (
            <Flex vertical gap={8}>
              {/*
               * One row per method picked, as a table (owner revision
               * 2026-09-21): the method, how much of the bill goes through it,
               * and the one thing each kind still asks — cash and a transfer,
               * what was actually handed over; Shopee and Tokopedia, their own
               * order number. A Shopee part and a Tokopedia part are two
               * orders on two platforms, so they are two numbers.
               */}
              <div
                role="group"
                aria-label={t("pos.paymentAmounts", "Payment amounts")}
              >
                <Table<TillRow>
                  size="small"
                  pagination={false}
                  rowKey="method"
                  tableLayout="fixed"
                  dataSource={[...payRows.rows]}
                  columns={[
                    {
                      title: t("pos.payMethodCol", "Payment method"),
                      key: "method",
                      width: "24%",
                      render: (_: unknown, r: TillRow) => (
                        <Typography.Text strong>
                          {methodLabel(r.method)}
                        </Typography.Text>
                      ),
                    },
                    {
                      title: t("pos.amountPaidCol", "Amount paid"),
                      key: "amount",
                      width: "36%",
                      render: (_: unknown, r: TillRow, i: number) =>
                        r.splitEditable ? (
                          <InputNumber<number>
                            style={{ width: "100%" }}
                            min={0}
                            precision={0}
                            prefix={RP_SYMBOL}
                            formatter={moneyFormatter}
                            parser={moneyParser}
                            status={
                              payChecked && payRows.splitOver > 0
                                ? "error"
                                : undefined
                            }
                            aria-label={t(
                              "pos.amountPaidFor",
                              "Amount paid, {{method}}",
                              { method: methodLabel(r.method) },
                            )}
                            value={r.split}
                            onChange={(v) => setPart(i, { split: v ?? 0 })}
                          />
                        ) : (
                          // The last row takes what the others leave, so it
                          // always adds up — nobody does the subtraction.
                          <Typography.Text>
                            {fmtRp(r.split)}
                            {payRows.rows.length > 1 && (
                              <Typography.Text
                                type="secondary"
                                style={{ fontSize: 12 }}
                              >
                                {" "}
                                {t("pos.theRest", "the rest")}
                              </Typography.Text>
                            )}
                          </Typography.Text>
                        ),
                    },
                    {
                      title: t(
                        "pos.actualPaidOrRefCol",
                        "Actual paid / Reference number",
                      ),
                      key: "actual",
                      render: (_: unknown, r: TillRow, i: number) => {
                        const part = payParts[i]!;
                        const label = methodLabel(r.method);
                        if (!r.paidEditable) {
                          // Shopee and Tokopedia: paid in full at the
                          // marketplace's own checkout, so what this row still
                          // needs is the number that checkout gave the order.
                          const missing = payChecked && refMissing(part);
                          return (
                            <Flex vertical gap={2}>
                              <Input
                                value={part.ref ?? ""}
                                onChange={(e) =>
                                  setPart(i, { ref: e.target.value })
                                }
                                placeholder={t(
                                  "pos.refPlaceholderFor",
                                  "{{method}} order number",
                                  { method: label },
                                )}
                                status={missing ? "error" : undefined}
                                aria-label={t(
                                  "pos.refFor",
                                  "Reference number, {{method}}",
                                  { method: label },
                                )}
                                aria-required
                              />
                              {missing && (
                                <Typography.Text
                                  type="danger"
                                  style={{ fontSize: 12 }}
                                >
                                  {t(
                                    "pos.refRequired",
                                    "The order number is required.",
                                  )}
                                </Typography.Text>
                              )}
                            </Flex>
                          );
                        }
                        const paidOver =
                          part.paid !== undefined && part.paid > r.split;
                        return (
                          <Flex vertical gap={2}>
                            {/*
                             * Empty by default (owner revision 2026-09-21),
                             * with the amount as the placeholder. Empty means
                             * "all of it", which is what an absent `paid` has
                             * always meant — so the ordinary sale is one fewer
                             * thing to clear, and a part payment is typed into
                             * an empty box rather than over a number.
                             */}
                            <InputNumber<number>
                              style={{ width: "100%" }}
                              min={0}
                              precision={0}
                              prefix={RP_SYMBOL}
                              formatter={moneyFormatter}
                              parser={moneyParser}
                              placeholder={groupRupiah(r.split)}
                              status={paidOver ? "error" : undefined}
                              aria-label={t(
                                "pos.actualPaidFor",
                                "Actual paid, {{method}}",
                                { method: label },
                              )}
                              value={part.paid ?? null}
                              onChange={(v) =>
                                setPart(i, { paid: v ?? undefined })
                              }
                            />
                            {paidOver ? (
                              <Typography.Text
                                type="danger"
                                style={{ fontSize: 12 }}
                              >
                                {payProblemText("PAID_OVER")}
                              </Typography.Text>
                            ) : (
                              r.owed > 0 && (
                                <Typography.Text
                                  type="danger"
                                  style={{ fontSize: 12 }}
                                >
                                  {t(
                                    "pos.stillOwedOn",
                                    "{{amount}} still owed",
                                    { amount: fmtRp(r.owed) },
                                  )}
                                </Typography.Text>
                              )
                            )}
                          </Flex>
                        );
                      },
                    },
                  ]}
                />
              </div>
              {payRows.splitOver > 0 && (
                <Typography.Text type="danger" style={{ fontSize: 12 }}>
                  {payProblemText("SPLIT_OVER")}
                </Typography.Text>
              )}
              {/*
               * A part payment is a debt (piutang), and a debt gets a date
               * (owner ask 2026-09-09) — optional, because a customer who
               * says "next week" has not given one.
               */}
              {payRows.owed > 0 && (
                <Flex gap={8} align="center" wrap>
                  <Typography.Text type="danger">
                    {t("pos.customerOwesAmount", "Customer owes {{amount}}", {
                      amount: fmtRp(payRows.owed),
                    })}
                  </Typography.Text>
                  <DatePicker
                    size="small"
                    value={payDueAt ? dayjs(payDueAt) : null}
                    placeholder={t("pos.dueDate", "Due date")}
                    aria-label={t(
                      "pos.dueDateAria",
                      "When the customer will pay",
                    )}
                    onChange={(d) =>
                      setPayDueAt(d ? d.endOf("day").toISOString() : undefined)
                    }
                  />
                </Flex>
              )}
            </Flex>
          )}

          {/*
           * The SALE's own order number, for the one case no row can carry it:
           * the channel is a marketplace and nothing is paid through one — a
           * TikTok sale, or a Shopee sale taken in cash. Owner brief
           * 2026-09-19: "Add required field for Payment references on
           * Shopee/tokopedia/tiktok".
           */}
          {saleRefShown && (
            <Flex vertical gap={6}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t("pos.paymentRefUpper", "PAYMENT REFERENCE")}
                <RequiredAsterisk />
              </Typography.Text>
              <Input
                value={payRef}
                onChange={(e) => setPayRef(e.target.value)}
                placeholder={t(
                  "pos.channelOrderNo",
                  "{{channel}} order number",
                  { channel: channelOf(source)?.label ?? source },
                )}
                status={
                  payChecked && payRef.trim() === "" ? "error" : undefined
                }
                aria-label={t("pos.paymentRef", "Payment reference")}
                aria-required
              />
              {payChecked && payRef.trim() === "" && (
                <Typography.Text type="danger" style={{ fontSize: 12 }}>
                  {payProblemText("NO_REF")}
                </Typography.Text>
              )}
            </Flex>
          )}
          {payParts.some((p) => isMarketplaceMethod(p.method)) && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t(
                "pos.marketplaceBalancePart",
                "A Shopee or Tokopedia part goes into that marketplace's balance. It reaches the bank when a withdrawal is recorded on Income & Expense.",
              )}
            </Typography.Text>
          )}
        </Flex>
      </Card>
      <Card
        key="delivery"
        id="till-customer"
        title={t("pos.customerDetail", "Customer detail")}
        extra={
          <Typography.Text type={customerMissing ? "danger" : "secondary"}>
            {customer
              ? customerLine(customer)
              : !customerMissing
                ? t("pos.noCustomer", "Not recorded")
                : customerProblem === "NO_PHONE"
                  ? t("pos.phoneNeeded", "Needed — phone number")
                  : t("pos.customerNeeded", "Needed — something is owed")}
          </Typography.Text>
        }
      >
        <Form layout="vertical">
          <Flex gap={12} align="end" wrap>
            {/* Required outside the marketplaces (the phone number), and on
                any sale that leaves something owed (owner ask 2026-09-24). */}
            <Form.Item
              label={t("pos.customer", "Customer")}
              required={payRows.owed > 0 || !phoneExempt(source)}
              validateStatus={customerMissing ? "error" : undefined}
              help={
                customerMissing && customerProblem
                  ? payProblemText(customerProblem)
                  : undefined
              }
              style={{ flex: "1 1 320px", marginBottom: 12 }}
            >
              <Select
                showSearch
                allowClear
                value={customerId}
                status={customerMissing ? "error" : undefined}
                optionFilterProp="label"
                placeholder={t("pos.searchNameOrPhone", "Search name or phone")}
                options={db.customers.map((c) => ({
                  value: c.id,
                  label: customerLine(c),
                }))}
                onChange={(v) => {
                  setCustomerId(v);
                  // A saved address belongs to the person who saved it.
                  setSavedAddressId(undefined);
                }}
              />
            </Form.Item>
            <Form.Item style={{ marginBottom: 12 }}>
              <Button
                type="primary"
                icon={<UserAddOutlined />}
                onClick={() => setNewCustomerOpen(true)}
              >
                {t("pos.addCustomer", "Add customer")}
              </Button>
            </Form.Item>
          </Flex>

          {phoneWanted && (
            <Flex gap={12} align="end" wrap>
              <Form.Item
                label={t("till.theirPhone", "Their phone number")}
                htmlFor="till-customer-phone"
                required
                validateStatus={phoneBox.error ? "error" : undefined}
                help={phoneBox.error}
                style={{ flex: "1 1 320px", marginBottom: 12 }}
              >
                <Input
                  id="till-customer-phone"
                  inputMode="tel"
                  placeholder="+62…"
                  value={phoneBox.value}
                  onChange={(e) =>
                    setPhoneEntry({ id: customer.id, value: e.target.value })
                  }
                  onPressEnter={(e) => {
                    e.preventDefault();
                    savePhone();
                  }}
                />
              </Form.Item>
              <Form.Item style={{ marginBottom: 12 }}>
                <Button onClick={savePhone}>
                  {t("till.savePhone", "Save number")}
                </Button>
              </Form.Item>
            </Flex>
          )}

          {customer && (
            <Descriptions
              size="small"
              column={{ xs: 1, sm: 2 }}
              style={{ marginBottom: 12 }}
              items={[
                {
                  key: "n",
                  label: t("pos.name", "Name"),
                  children: customer.name || fmtNone(),
                },
                {
                  key: "p",
                  label: t("pos.phoneNumber", "Phone number"),
                  children: customer.phone || fmtNone(),
                },
              ]}
            />
          )}

          <Checkbox
            checked={shipped}
            onChange={(e) => {
              const on = e.target.checked;
              setShipped(on);
              /*
               * A courier costs money on every shipped sale, so ticking
               * this offers the charge — the amount is left blank for
               * whatever the courier actually quoted.
               *
               * Only when there is no shipping row already. A cashier
               * who has typed one is not asking for a second, and now
               * that fees are a list a blind append would give them one
               * per tick of the box.
               */
              const word = t("Shipping");
              if (on && !fees.some((f) => f.label.trim() === word)) {
                setFees((prev) => [
                  ...prev,
                  { id: nextId("fee"), label: word, amount: 0 },
                ]);
              }
            }}
          >
            {t("pos.thisOrderIsShipped", "This order is shipped")}
          </Checkbox>

          {!shipped && (
            <Typography.Paragraph
              type="secondary"
              style={{ marginTop: 8, marginBottom: 0 }}
            >
              {t(
                "pos.theCustomerIsTakingIt",
                "The customer is taking it with them — no address needed.",
              )}
            </Typography.Paragraph>
          )}

          {shipped && (
            <Flex vertical gap={12} style={{ marginTop: 16 }}>
              {/*
               * A customer's saved addresses (owner ask 2026-09-01).
               *
               * A person has a home and an office, and the shop delivers
               * to whichever they say this time. Picking one fills the
               * street box with the whole composed line and clears the
               * rest — deliberately, because `composeAddress` is one-way
               * and splitting a stored line back into six fields by
               * guessing which comma was the kecamatan is exactly the
               * mess the parts form exists to end. What is picked is
               * what gets shipped to.
               */}
              {(customer?.addresses?.length ?? 0) > 0 && (
                <Form.Item
                  label={t("pos.savedAddress", "Saved address")}
                  style={{ marginBottom: 0 }}
                  extra={t(
                    "pos.savedAddressHint",
                    "Or leave it and fill the fields below for somewhere new.",
                  )}
                >
                  <Select
                    allowClear
                    value={savedAddressId}
                    placeholder={t(
                      "pos.pickASavedAddress",
                      "Deliver to an address on file",
                    )}
                    options={(customer?.addresses ?? []).map((a) => ({
                      value: a.id,
                      label: a.label ? `${a.label} — ${a.line}` : a.line,
                    }))}
                    onChange={(id) => {
                      setSavedAddressId(id);
                      const picked = customer?.addresses?.find(
                        (a) => a.id === id,
                      );
                      setAddress(
                        picked
                          ? { ...EMPTY_ADDRESS, street: picked.line }
                          : EMPTY_ADDRESS,
                      );
                    }}
                  />
                </Form.Item>
              )}

              {/* Two per row on a wide screen, one on a phone. The fields
                        come from ADDRESS_FIELDS so the form, the composed line
                        and the completeness check cannot drift apart. */}
              <Flex gap={12} wrap>
                {ADDRESS_FIELDS.map((field) => (
                  <Form.Item
                    key={field.key}
                    label={field.label}
                    required={field.required}
                    style={{
                      flex: field.long ? "1 1 100%" : "1 1 220px",
                      marginBottom: 0,
                    }}
                  >
                    {field.long ? (
                      <Input.TextArea
                        rows={2}
                        placeholder={field.placeholder}
                        value={address[field.key]}
                        onChange={(e) =>
                          setAddress((a) => ({
                            ...a,
                            [field.key]: e.target.value,
                          }))
                        }
                      />
                    ) : (
                      <Input
                        placeholder={field.placeholder}
                        value={address[field.key]}
                        onChange={(e) =>
                          setAddress((a) => ({
                            ...a,
                            [field.key]: e.target.value,
                          }))
                        }
                      />
                    )}
                  </Form.Item>
                ))}
              </Flex>

              {/* The one line that actually gets stored and printed,
                        shown as it is built. Six boxes with no preview is six
                        boxes nobody can check against the courier's form. */}
              <Typography.Paragraph
                type="secondary"
                style={{ marginBottom: 0 }}
              >
                {t("pos.willBeSavedAs", "Will be saved as:")}{" "}
                <Typography.Text>
                  {composeAddress(address) || fmtNone()}
                </Typography.Text>
              </Typography.Paragraph>
              {customerId && (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t(
                    "pos.addressWillBeRemembered",
                    "A new address is saved to this customer when the sale is recorded.",
                  )}
                </Typography.Text>
              )}
            </Flex>
          )}
        </Form>
      </Card>
      <Card
        key="sales"
        title={t("pos.salesDetail", "Sales detail")}
        extra={
          <Typography.Text type="secondary">
            {db.salesmen.find((x) => x.id === salesmanId)?.name ??
              t("pos.unattributed", "Nobody named")}
          </Typography.Text>
        }
      >
        <Form layout="vertical">
          <Flex gap={12} wrap>
            <Form.Item
              label={t("pos.salesperson", "Salesperson")}
              style={{ flex: "1 1 260px", marginBottom: 0 }}
              tooltip={t(
                "pos.whoGetsCreditForThis",
                "Who gets credit for this sale. Managed in Settings → Salespeople.",
              )}
            >
              <Select
                showSearch
                allowClear
                value={salesmanId}
                optionFilterProp="label"
                placeholder={t("pos.whoMadeThisSale", "Who made this sale?")}
                options={db.salesmen
                  .filter((x) => x.active)
                  .map((x) => ({ value: x.id, label: x.name }))}
                onChange={setSalesmanId}
              />
            </Form.Item>
            <Form.Item
              label={t("pos.referral", "Referral")}
              style={{ flex: "1 1 220px", marginBottom: 0 }}
            >
              <Select
                allowClear
                value={referralId}
                placeholder={t(
                  "pos.whereDidTheyHearOf",
                  "Where did they hear of us?",
                )}
                options={db.referralSources
                  .filter((r) => r.active)
                  .map((r) => ({ value: r.id, label: r.name }))}
                onChange={setReferralId}
              />
            </Form.Item>
          </Flex>
          {totals.upsell > 0 && salesmanId && (
            <Typography.Text
              type="success"
              style={{ fontSize: 12, display: "block", marginTop: 12 }}
            >
              {t(
                "pos.upsellCredit",
                "{{amount}} above the list price on this sale is credited to them.",
                { amount: fmtRp(totals.upsell) },
              )}
            </Typography.Text>
          )}
        </Form>
      </Card>
    </Flex>
  );

  /**
   * The whole page on a phone (owner ask 2026-09-01).
   *
   * One column, everything full width, and the money **anchored to the bottom
   * of the screen** — which is what the owner asked for and what a till on a
   * phone wants: the total is the number being read out, and it must not be
   * something you scroll to find.
   *
   * Anchored by being the last child of a full-height flex column rather than
   * by `position: fixed`. A fixed bar needs the scrolling content padded by
   * exactly its own height, which nothing can know without measuring it — and
   * a measurement that is a few pixels out either hides the last card or
   * leaves a gap. `PageContainer`'s `fill` gives this column the viewport, the
   * part above scrolls, and the panel simply sits at the end of it.
   */
  const mobileLayout = (
    <Flex vertical gap={12} style={{ flex: 1, minHeight: 0 }}>
      <Flex
        vertical
        gap={12}
        style={{ flex: 1, minHeight: 0, overflow: "auto" }}
      >
        {step === "PRODUCTS" ? cartBody : paymentDetail}
      </Flex>
      {totalPanel}
    </Flex>
  );

  /** The line whose price breakdown the eye button opened. */
  const inspected = inspecting === null ? undefined : lines[inspecting];

  return (
    /*
     * `fill` on a phone, so the page owns the viewport and the money can be
     * anchored to the bottom of it — see `mobileLayout`. On a desktop the page
     * scrolls normally and the right pane is sticky instead.
     */
    <PageContainer
      title={t("pos.pointOfSale", "New Transaction")}
      fill={compact}
    >
      {compact ? (
        mobileLayout
      ) : (
        /*
         * Two steps, one right pane, and they never wrap (owner asks
         * 2026-09-01).
         *
         * The LEFT half swaps — the catalogue on step one, every remaining
         * field on step two — and the sale stays put beside it. Browser zoom
         * shrinks the effective viewport, so a `wrap` here dropped the basket
         * under the catalogue the moment somebody zoomed past about 125%, on a
         * screen physically wide enough for both. Below `md` there is genuinely
         * no room for two columns, and that case is `mobileLayout` rather than
         * a wrap.
         */
        <Flex gap={16} align="stretch" style={{ flex: 1, minWidth: 0 }}>
          {step === "PRODUCTS" ? cataloguePanel : paymentDetail}
          {cartPanel}
        </Flex>
      )}

      {/*
       * The catalogue, as a dialog on a phone.
       *
       * The same panel the desktop shows in a column — one definition, so the
       * search, the category chips and the "one machine left skips the
       * chooser" rule cannot drift between the two. It stays open as machines
       * are added, for the reason the serial chooser does: somebody buying
       * three things should not have to reopen it three times.
       */}
      <Modal
        open={catalogueOpen}
        onCancel={() => setCatalogueOpen(false)}
        footer={
          <Button type="primary" onClick={() => setCatalogueOpen(false)}>
            {t("pos.done", "Done")}
          </Button>
        }
        title={t("pos.stockCatalogue", "Stock catalogue")}
        width="100%"
        style={{ top: 8, maxWidth: "calc(100vw - 16px)" }}
        styles={{ body: { maxHeight: "70vh", overflow: "auto" } }}
        destroyOnHidden
      >
        {cataloguePanel}
      </Modal>

      {/*
       * What a line is actually worth (owner ask 2026-09-01).
       *
       * The list price, what it is being sold for, and the margin — the three
       * the owner named — plus the cost the margin is computed from, because a
       * percentage with no basis is a number nobody can check.
       *
       * Behind a button rather than beside the price, which is the whole
       * change: `Unit.buy` is what the shop paid, and it used to be rendered
       * on the counter-facing screen for every line of every sale.
       */}
      <Modal
        open={inspecting !== null}
        title={t("pos.priceDetail", "Price detail")}
        footer={
          <Button type="primary" onClick={() => setInspecting(null)}>
            {t("pos.close", "Close")}
          </Button>
        }
        onCancel={() => setInspecting(null)}
        width={480}
      >
        {inspected?.serial &&
          (() => {
            const sku = skuOf(inspected.serial);
            const unit = db.units.find((u) => u.serial === inspected.serial);
            const listed = unit
              ? unitListPrice(unit, sku?.price ?? 0)
              : (sku?.price ?? 0);
            const charged = inspected.price ?? listed;
            // Bought, its share of the invoice's ongkir and tax, and every
            // repair — so a machine that went to the bench does not show a
            // margin it has not earned.
            //
            // Kept as its PARTS, because this dialog exists to be checked: a
            // machine whose cost is Rp200.000 above the figure on the
            // supplier's line is a machine somebody will otherwise query, and
            // "what the shop paid" is the one number here that cannot be read
            // off any other screen.
            const paid = unit
              ? costOf(unit)
              : { buy: 0, shippingTax: 0, repair: 0, writeDown: 0, total: 0 };
            const cost = paid.total;
            const margin =
              charged > 0 ? ((charged - cost) / charged) * 100 : null;
            const move = charged - listed;
            return (
              <Flex vertical gap={12}>
                <Typography.Text type="secondary">
                  {sku ? `${sku.name} ${sku.variantLabel}` : ""} ·{" "}
                  <Typography.Text style={{ fontFamily: "monospace" }}>
                    {inspected.serial}
                  </Typography.Text>
                </Typography.Text>
                <Descriptions
                  column={1}
                  size="small"
                  bordered
                  items={[
                    {
                      key: "list",
                      label: t("pos.listPriceLabel", "Original price"),
                      children: fmtRp(listed),
                    },
                    {
                      key: "sell",
                      label: t("pos.sellPrice", "Sell price"),
                      children: (
                        <Flex gap={8} align="center" wrap>
                          <Typography.Text strong>
                            {fmtRp(charged)}
                          </Typography.Text>
                          {move !== 0 && (
                            <Tag color={move < 0 ? "orange" : "green"}>
                              {move < 0
                                ? t("pos.bargainOf", "{{amount}} off", {
                                    amount: fmtRp(-move),
                                  })
                                : t("pos.upsellOf", "{{amount}} above list", {
                                    amount: fmtRp(move),
                                  })}
                            </Tag>
                          )}
                        </Flex>
                      ),
                    },
                    // The parts, and only the ones that are actually there:
                    // a trade-in has no invoice behind it and most units have
                    // never been to a repairer, and four rows of Rp 0 is a
                    // dialog nobody reads twice.
                    ...(paid.shippingTax === 0 && paid.repair === 0
                      ? []
                      : [
                          {
                            key: "buy",
                            label: t("pos.purchasePrice", "Purchase price"),
                            children: fmtRp(paid.buy),
                          },
                        ]),
                    ...(paid.shippingTax === 0
                      ? []
                      : [
                          {
                            key: "shippingTax",
                            // PURCHASE shipping: a sale has a delivery charge
                            // of its own, and this is not it.
                            label: t(
                              "pos.purchaseShippingTax",
                              "Purchase shipping & tax",
                            ),
                            children: fmtRp(paid.shippingTax),
                          },
                        ]),
                    ...(paid.repair === 0
                      ? []
                      : [
                          {
                            key: "repair",
                            label: t("pos.repairsPaid", "Repairs"),
                            children: fmtRp(paid.repair),
                          },
                        ]),
                    {
                      key: "cost",
                      label: t("pos.whatWePaid", "What the shop paid"),
                      children: fmtRp(cost),
                    },
                    {
                      key: "margin",
                      label: t("pos.margin", "Margin"),
                      children:
                        margin === null ? (
                          "0%"
                        ) : (
                          <Typography.Text
                            strong
                            type={margin < 0 ? "danger" : "success"}
                          >
                            {margin.toFixed(1)}%
                          </Typography.Text>
                        ),
                    },
                  ]}
                />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t(
                    "pos.marginOfRevenue",
                    "Margin is of what this sells for, not of cost — the convention the P&L uses.",
                  )}
                </Typography.Text>
              </Flex>
            );
          })()}
      </Modal>

      {/*
       * Which machine, exactly.
       *
       * A catalogue row is a variant and a count; this is where the count
       * becomes a particular second-hand laptop. Grade, battery, shelf and the
       * QC note are all here because they are what makes one of three
       * identical-looking machines the right one to hand over — and because a
       * machine on hold for somebody else has to say so before it is sold to
       * the person standing at the counter.
       *
       * It STAYS OPEN as machines are picked (owner ask 2026-09-01). A
       * customer buying three of the same variant used to have to reopen the
       * dialog per machine, and the dialog reopens on a list that has shifted
       * under them. Picked rows leave the list as they are taken, the count in
       * the title comes down, and *Done* closes it — or it closes itself when
       * there is nothing left to pick.
       *
       * One row is one variant in ONE grade since 2026-10-08, so every unit
       * here shares the grade in the heading, and a search box over the
       * serials sits on top (owner ask, same day): a row of nine units is
       * found by the serial on the sticker faster than by reading nine notes.
       * Enter takes the unit when the search has narrowed to one.
       */}
      <Modal
        open={pickingRow !== undefined}
        title={t("pos.whichMachine", "Which unit?")}
        footer={
          <Button type="primary" onClick={() => setPickingRow(undefined)}>
            {t("pos.done", "Done")}
          </Button>
        }
        width={720}
        onCancel={() => setPickingRow(undefined)}
      >
        {(() => {
          const row = catalogue.find((r) => r.key === pickingRow);
          if (!row) return null;
          const taken = new Set(lines.map((l) => l.serial));
          const left = row.units.filter((u) => !taken.has(u.serial));
          const chosen = row.units.filter((u) => taken.has(u.serial));
          const shown = left.filter((u) =>
            serialMatchesQuery(chooserQuery, u.serial),
          );
          /** Put a unit on the sale; close once nothing is left to pick. */
          const pick = (serial: string) => {
            addSuggestion(serial);
            setChooserQuery("");
            if (left.length === 1) setPickingRow(undefined);
            else chooserSearch.current?.focus();
          };
          return (
            <Flex vertical gap={12}>
              <Flex align="center" gap={8}>
                {row.grade && <GradeTag grade={row.grade} />}
                <Typography.Text type="secondary">
                  {row.sku.name} {row.sku.variantLabel}
                </Typography.Text>
              </Flex>
              {left.length > 0 && (
                <Input.Search
                  // A fresh box on every row opened: `pickFromRow` empties it.
                  ref={chooserSearch}
                  allowClear
                  value={chooserQuery}
                  onChange={(e) => setChooserQuery(e.target.value)}
                  // Enter, never the clear button: antd reports both here, and
                  // clearing a box narrowed to one unit must not sell it.
                  onSearch={(value, _e, info) => {
                    if (info?.source === "clear") return;
                    const hits = left.filter((u) =>
                      serialMatchesQuery(value, u.serial),
                    );
                    if (hits.length === 1) pick(hits[0]!.serial);
                  }}
                  placeholder={t("pos.searchSerial", "Search the serial")}
                  aria-label={t("pos.searchSerial", "Search the serial")}
                />
              )}
              {/* What this dialog has already put on the sale, so somebody
                  taking three of a kind can see how many they have without
                  closing it to look at the basket. */}
              {chosen.length > 0 && (
                <Alert
                  type="success"
                  showIcon
                  title={t(
                    "pos.alreadyOnThisSale",
                    "{{count}} on this sale: {{serials}}",
                    {
                      count: chosen.length,
                      serials: chosen.map((u) => u.serial).join(", "),
                    },
                  )}
                />
              )}
              {left.length === 0 && (
                <Typography.Text type="secondary">
                  {t(
                    "pos.allOnThisSale",
                    "Every one of these is already on this sale.",
                  )}
                </Typography.Text>
              )}
              {left.length > 0 && shown.length === 0 && (
                <Typography.Text type="secondary">
                  {t(
                    "pos.noSerialMatches",
                    "No unit here has a serial like that.",
                  )}
                </Typography.Text>
              )}
              {shown.map((u) => {
                // In whichever units this machine's era reports — a 2017
                // body says "312 cycles", an M2 says "94%".
                const battery = readUnitBattery(u, db, batterySettings);
                const held = u.status === "DIRESERVASI";
                return (
                  <Flex
                    key={u.serial}
                    align="center"
                    gap={12}
                    style={{ padding: "8px 0" }}
                  >
                    <Flex vertical style={{ flex: 1, minWidth: 0 }}>
                      <Typography.Text style={{ fontFamily: "monospace" }}>
                        {u.serial}
                      </Typography.Text>
                      <Typography.Text
                        type="secondary"
                        style={{ fontSize: 12 }}
                        ellipsis
                      >
                        {u.description || t("pos.noNote", "No QC note")}
                      </Typography.Text>
                    </Flex>
                    {battery.grade !== null && (
                      <Tag color={BATTERY_GRADE_COLOR[battery.grade]}>
                        {battery.text}
                      </Tag>
                    )}
                    {/* What THIS machine asks (owner revision 2026-09-08).
                        The whole reason the chooser exists is that the
                        machines differ; before this it listed the difference
                        in condition and hid the difference in price. */}
                    <Typography.Text strong style={{ whiteSpace: "nowrap" }}>
                      {fmtRp(unitListPrice(u, row.sku.price))}
                    </Typography.Text>
                    {held && (
                      <Tooltip
                        title={t(
                          "pos.heldForSomeone",
                          "On hold for a customer. Selling it here releases the hold.",
                        )}
                      >
                        <Tag color="orange">{t("pos.onHold", "On hold")}</Tag>
                      </Tooltip>
                    )}
                    {softHeld.has(u.serial) && (
                      <Tag color="gold">
                        {t(
                          "pos.reservedNotPaid",
                          "Reserved for {{name}}, not paid",
                          { name: reservedFor(u.serial) },
                        )}
                      </Tag>
                    )}
                    <Button
                      type="primary"
                      size="small"
                      // Three buttons reading "Pick" down a dialog of three
                      // near-identical machines are three buttons a screen
                      // reader cannot tell apart — and the serial is the whole
                      // point of the dialog.
                      aria-label={t("pos.pickAria", "Pick {{serial}}", {
                        serial: u.serial,
                      })}
                      // Closes only when this was the last one. Otherwise it
                      // stays open for the next machine — see the docblock.
                      onClick={() => pick(u.serial)}
                    >
                      {t("pos.pickThisOne", "Pick")}
                    </Button>
                  </Flex>
                );
              })}
            </Flex>
          );
        })()}
      </Modal>

      <TradeInDialog
        open={tradeOpen}
        db={db}
        {...(tradeEditing ? { initial: tradeEditing } : {})}
        onCancel={() => {
          setTradeOpen(false);
          setTradeEditing(null);
        }}
        onAdd={(draft) => {
          // An edit replaces the line where it stands, under its own id.
          const editing = tradeEditing;
          setTradeIns((prev) =>
            editing
              ? prev.map((y) =>
                  y.id === editing.id ? { id: editing.id, ...draft } : y,
                )
              : [...prev, { id: nextId("ti"), ...draft }],
          );
          setTradeOpen(false);
          setTradeEditing(null);
        }}
      />

      {/*
       * Discount, behind a button rather than permanently on the panel.
       *
       * The list shows EVERY code the shop has, not the redeemable ones (owner
       * decision 2026-08-26). A customer quoting a promotion they saw
       * advertised used to produce a code that was simply not in the list, and
       * the operator had no way to tell "expired last week" from "you need one
       * more accessory on the sale". The second of those is an instruction the
       * shop wants acted on, and it was the one being hidden.
       *
       * The free percentage and free amount that used to sit above this list
       * are gone (owner revision 2026-09-01) — see `discountId`.
       */}
      <Modal
        open={discountOpen}
        title={t("pos.discount", "Discount")}
        footer={
          <Button type="primary" onClick={() => setDiscountOpen(false)}>
            {t("pos.done", "Done")}
          </Button>
        }
        width={640}
        onCancel={() => setDiscountOpen(false)}
      >
        <Flex vertical gap={12}>
          {fits.length === 0 && (
            <Typography.Text type="secondary">
              {t("pos.noDiscountsAtAll", "No discounts have been set up yet.")}
            </Typography.Text>
          )}
          {fits.map((fit) => (
            <DiscountRow
              key={fit.discount.id}
              fit={fit}
              selected={discountId === fit.discount.id}
              onPick={() =>
                setDiscountId((prev) =>
                  // A second press takes it off, which is the only way back to
                  // "no discount" from inside a list of one-choice rows.
                  prev === fit.discount.id ? undefined : fit.discount.id,
                )
              }
            />
          ))}
          {chosenBundle && chosenFit?.eligible && (
            <Typography.Paragraph type="success" style={{ marginBottom: 0 }}>
              {t(
                "pos.bundleLanding",
                "{{count}} × {{code}} on {{units}} qualifying unit(s) — {{saving}} off. Bundles take the dearest units first.",
                {
                  count: chosenBundle.complete,
                  code: rule!.code,
                  units: chosenBundle.qualifying,
                  saving: fmtRp(chosenBundle.saving),
                },
              )}
            </Typography.Paragraph>
          )}
        </Flex>
      </Modal>

      {/*
       * "Record this sale?" — the confirmation the owner asked for
       * (2026-09-01).
       *
       * It restates what is about to be written rather than asking a bare
       * yes/no: the total is the number the customer has just been told, the
       * channel and the payment method are the two answers a sale cannot be
       * without, and a below-cost line is named here because this is the last
       * screen before it becomes a fact. Everything on it is a figure already
       * on the panel behind — the dialog adds no new information, which is
       * what makes it safe to confirm quickly.
       */}
      <Modal
        open={confirming}
        title={t("pos.confirmTitle", "Record this sale?")}
        okText={
          belowCost.length > 0
            ? t("pos.recordAtALoss", "Record at a loss")
            : soldOver.length > 0
              ? t("pos.sellAnyway", "Sell anyway")
              : t("pos.confirmOk", "Record it")
        }
        okButtonProps={{ danger: belowCost.length > 0 }}
        cancelText={t("pos.confirmCancel", "Not yet")}
        onCancel={() => setConfirming(false)}
        onOk={() => {
          setConfirming(false);
          submit();
        }}
        width={480}
      >
        <Flex vertical gap={12}>
          <Descriptions
            column={1}
            size="small"
            items={[
              {
                key: "n",
                label: t("pos.itemsLabel", "Units"),
                children: t("pos.itemCount", "{{count}} item(s)", {
                  count: basket.length,
                }),
              },
              {
                key: "t",
                label: t("pos.total", "Total"),
                children: (
                  <Typography.Text strong>
                    {fmtRp(totals.total)}
                  </Typography.Text>
                ),
              },
              ...dpPaid.map((d) => ({
                key: `dp-${d.payment.id}`,
                label: t("pos.dpShort", "DP"),
                children: t(
                  "pos.dpConfirmLine",
                  "{{amount}} already paid ({{code}})",
                  { amount: fmtRp(d.payment.amount), code: d.code },
                ),
              })),
              {
                key: "c",
                label: t("pos.channel", "CHANNEL"),
                children: channelOf(source)?.label ?? source,
              },
              ...(tradeOver
                ? [
                    {
                      key: "payout",
                      label: t("pos.payCustomer", "Pay the customer"),
                      children: (
                        <Typography.Text strong>
                          {methodLabel(payoutMethod)} · {fmtRp(payout)}
                          {payoutTo.trim() ? ` · ${payoutTo.trim()}` : ""}
                          {payoutRef.trim()
                            ? ` · ${t("pos.refShort", "Ref {{ref}}", { ref: payoutRef.trim() })}`
                            : ""}
                        </Typography.Text>
                      ),
                    },
                  ]
                : []),
              {
                key: "p",
                label: t("pos.paymentUpper", "PAYMENT"),
                children:
                  payRows.rows.length === 0 ? (
                    fmtNone()
                  ) : (
                    <Flex vertical gap={2}>
                      {payRows.rows.map((r, i) => (
                        <span key={r.method}>
                          {methodLabel(r.method)} · {fmtRp(r.paid)}
                          {/* Each marketplace part with its own number —
                              the one its payout will arrive under. */}
                          {payParts[i]?.ref?.trim() &&
                          isMarketplaceMethod(r.method)
                            ? ` · ${t("pos.refShort", "Ref {{ref}}", {
                                ref: payParts[i]!.ref!.trim(),
                              })}`
                            : ""}
                        </span>
                      ))}
                    </Flex>
                  ),
              },
              ...(payRows.owed > 0
                ? [
                    {
                      key: "owed",
                      label: t("pos.customerOwes", "Customer owes"),
                      children: (
                        <Typography.Text type="danger">
                          {fmtRp(payRows.owed)}
                          {payDueAt
                            ? ` · ${t("pos.dueOn", "due {{date}}", {
                                date: fmtDate(payDueAt),
                              })}`
                            : ""}
                        </Typography.Text>
                      ),
                    },
                  ]
                : []),
              ...(saleRefShown
                ? [
                    {
                      key: "ref",
                      label: t("pos.paymentRef", "Payment reference"),
                      children: payRef.trim(),
                    },
                  ]
                : []),
              ...(customer
                ? [
                    {
                      key: "who",
                      label: t("pos.customer", "Customer"),
                      children: customerLabel(customer),
                    },
                  ]
                : []),
            ]}
          />
          {belowCost.length > 0 && (
            <Alert
              type="warning"
              showIcon
              title={t(
                "pos.linesBelowCost",
                "{{count}} line(s) priced below what the shop paid.",
                { count: belowCost.length },
              )}
              description={t(
                "pos.belowCostBody",
                "Sometimes deliberate — clearing dead stock, honouring a promise. Recording it is fine; going ahead without noticing is not.",
              )}
            />
          )}
          {/* Reserved for somebody else who paid no DP (2026-10-27): on sale
              all along, so this sale may take it — after asking. */}
          {soldOver.map(({ serial, reservation }) => {
            const who = db.customers.find(
              (c) => c.id === reservation.customerId,
            );
            return (
              <Alert
                key={serial}
                type="warning"
                showIcon
                title={t(
                  "pos.soldOverAsk",
                  "{{serial}} is held for {{name}}, not paid. Sell anyway?",
                  { serial, name: who ? customerLabel(who) : reservation.code },
                )}
                description={t(
                  "pos.soldOverBody",
                  "Recording the sale takes it off {{code}}, and a colleague gets the task of telling them.",
                  { code: reservation.code },
                )}
              />
            );
          })}
          {payParts.some((p) => isMarketplaceMethod(p.method)) && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t(
                "pos.marketplaceBalancePart",
                "A Shopee or Tokopedia part goes into that marketplace's balance. It reaches the bank when a withdrawal is recorded on Income & Expense.",
              )}
            </Typography.Text>
          )}
        </Flex>
      </Modal>

      {/*
       * And that it landed.
       *
       * A `Result` rather than a toast, because the owner asked for a
       * confirmation and a toast is the one thing on this screen that goes
       * away by itself — with a queue at the counter it is gone before anybody
       * looks up. The order's own code is on it, which is what somebody quotes
       * when the customer rings back.
       */}
      <Modal
        open={recorded !== null}
        onCancel={() => setRecorded(null)}
        footer={null}
        width={480}
        // No close on a mask click: this is the receipt for money that has
        // just changed hands, and dismissing it by accident loses the code.
        // `mask.closable`, not the deprecated `maskClosable` — antd 6 warns on
        // the old prop, and a warning in every test run is a warning nobody
        // reads.
        mask={{ closable: false }}
      >
        <Result
          status="success"
          title={t("pos.recordedTitle", "Sale recorded")}
          subTitle={t(
            "pos.recordedSubtitle",
            "{{code}} · {{total}} · {{count}} item(s)",
            {
              code: recorded?.code ?? "",
              total: fmtRp(recorded?.total ?? 0),
              count: recorded?.serials.length ?? 0,
            },
          )}
          extra={[
            <Button
              key="invoice"
              icon={<PrinterOutlined />}
              onClick={() => {
                setInvoiceFor(recorded);
                setRecorded(null);
              }}
            >
              {t("pos.printInvoice", "Print the invoice")}
            </Button>,
            <Button key="next" type="primary" onClick={() => setRecorded(null)}>
              {t("pos.nextSale", "Next sale")}
            </Button>,
          ]}
        />
      </Modal>

      <InvoiceModal
        db={db}
        {...(invoiceFor ? { order: invoiceFor } : {})}
        open={invoiceFor !== null}
        onClose={() => setInvoiceFor(null)}
        headline={t(
          "pos.theSaleIsAlreadyRecorded",
          "The sale is already recorded. Print this now, or find it again later under Finance → Transaction History.",
        )}
      />

      <Modal
        title={t("pos.sellFromAReservation", "Sell from a reservation")}
        open={reservationPickerOpen}
        onCancel={() => setReservationPickerOpen(false)}
        footer={null}
        // Wide enough that the columns fit without the sideways scroll
        // `DataTable`'s `scroll={{ x: "max-content" }}` otherwise puts them
        // behind. Still inside antd's own `max-width: calc(100vw - 32px)` on a
        // 1280-wide laptop.
        width={1160}
      >
        <Typography.Paragraph type="secondary">
          {t(
            "pos.reservationPickerHintDp",
            "Picking one loads its units, its customer and any DP into the sale below. Only a reservation with a DP holds its units; without one they are still on sale.",
          )}
        </Typography.Paragraph>
        <ProTable
          rowKey="id"
          dataSource={activeReservations}
          searchPlaceholder={t(
            "pos.searchSerialProductOrCustomer",
            "Search serial, product or customer",
          )}
          cards={false}
          columns={[
            {
              title: t("pos.customer", "Customer"),
              key: "customer",
              searchable: true,
              sortValue: (r) =>
                db.customers.find((c) => c.id === r.customerId)?.name,
              render: (_, r) =>
                db.customers.find((c) => c.id === r.customerId)?.name,
            },
            {
              // A hold covers one machine or several, so this column is a
              // list. It reads product-then-serial on each line because the
              // product is what the operator is looking for and the serial is
              // what tells two of them apart.
              title: t("pos.units", "Units"),
              key: "units",
              searchable: true,
              searchValue: (r) =>
                [
                  ...heldItems(db, r).map(
                    (i) =>
                      `${i.serial} ${skuOf(i.serial)?.name ?? ""} ${skuOf(i.serial)?.variantLabel ?? ""}`,
                  ),
                  ...productItems(r).map((i) => productLine(i.skuId)),
                ].join(" "),
              render: (_, r) =>
                isVisit(r) && productItems(r).length > 0 ? (
                  // A reservation of products (2026-11-13): which unit goes
                  // out is picked off the shelf here.
                  <Flex vertical gap={2}>
                    {productItems(r).map((i) => (
                      <span key={i.id}>
                        {productLine(i.skuId)}{" "}
                        <Typography.Text type="secondary">
                          {t("reservations.anyUnit", "Any unit")}
                        </Typography.Text>
                      </span>
                    ))}
                  </Flex>
                ) : isVisit(r) ? (
                  <Tag color="cyan" style={{ marginInline: 0 }}>
                    {t("pos.visit", "Visit")}
                  </Tag>
                ) : (
                  <Flex vertical gap={2}>
                    {heldItems(db, r).map((i) => (
                      <span key={i.id}>
                        {skuOf(i.serial)?.name ?? fmtNone()}{" "}
                        {skuOf(i.serial)?.variantLabel ?? ""}{" "}
                        <Typography.Text type="secondary">
                          {i.serial}
                        </Typography.Text>
                      </span>
                    ))}
                  </Flex>
                ),
            },
            {
              title: t("pos.cameFrom", "Came from"),
              key: "source",
              facet: true,
              sortValue: (r) =>
                db.reservationSources.find((s) => s.id === r.sourceId)?.name ??
                fmtNone(),
              render: (_, r) => {
                const name = db.reservationSources.find(
                  (s) => s.id === r.sourceId,
                )?.name;
                return name ? <Tag>{name}</Tag> : fmtNone();
              },
            },
            {
              title: t("pos.expectedOn", "Expected on"),
              dataIndex: "when",
              render: fmtDateTime,
            },
            {
              // Only a DP holds (2026-10-27). A DP already paid counts toward
              // the sale; none means the units were never off sale.
              title: t("pos.dp", "DP"),
              key: "dp",
              render: (_, r) =>
                isVisit(r) && !r.dp && productItems(r).length === 0 ? (
                  fmtNone()
                ) : r.dp ? (
                  <Typography.Text>
                    {t("pos.dpPaidShort", "{{amount}} paid", {
                      amount: fmtRp(r.dp.amount),
                    })}
                  </Typography.Text>
                ) : (
                  <Tag color="gold" style={{ marginInline: 0 }}>
                    {t("dp.notPaid", "Not paid")}
                  </Tag>
                ),
            },
            {
              title: t("pos.price", "Price"),
              key: "price",
              align: "right",
              // The whole hold, since the button below loads the whole hold.
              sortValue: (r) =>
                heldItems(db, r).reduce(
                  (t2, i) => t2 + (priceOf(i.serial) ?? 0),
                  0,
                ),
              render: (_, r) =>
                fmtRp(
                  heldItems(db, r).reduce(
                    (t2, i) => t2 + (priceOf(i.serial) ?? 0),
                    0,
                  ),
                ),
            },
            {
              title: "",
              key: "actions",
              width: COLUMN.actionsPair,
              render: (_, r) => (
                <Flex gap={8} wrap>
                  {recordDpBlock(db, r) === undefined && (
                    <Button size="small" onClick={() => setDpFor(r.id)}>
                      {t("dp.record", "Record DP")}
                    </Button>
                  )}
                  <Button
                    type="primary"
                    size="small"
                    onClick={() => applyReservations([r.id])}
                  >
                    {t("pos.useThis", "Use this")}
                  </Button>
                </Flex>
              ),
            },
          ]}
        />
      </Modal>

      <RecordDpModal
        reservation={
          dpFor ? (db.reservations.find((r) => r.id === dpFor) ?? null) : null
        }
        customerName={(() => {
          const r = db.reservations.find((x) => x.id === dpFor);
          const c = db.customers.find((x) => x.id === r?.customerId);
          return c ? customerLabel(c) : fmtNone();
        })()}
        onClose={() => setDpFor(null)}
      />

      <Modal
        title={t("pos.addCustomer", "Add customer")}
        open={newCustomerOpen}
        onCancel={() => setNewCustomerOpen(false)}
        onOk={() =>
          ncForm.validateFields().then((v) => {
            // The number is already a customer's (owner report 2026-12-01):
            // pick them rather than file a second record, which PostgreSQL
            // refuses — taking the sale down with it. The same rule as a
            // reservation and a buy-back, which upsert on the number.
            const existing = customerWithPhone(db.customers, v.phone);
            if (existing) {
              setCustomerId(existing.id);
              setSavedAddressId(undefined);
              setNewCustomerOpen(false);
              ncForm.resetFields();
              message.info(
                t(
                  "pos.customerExists",
                  "This number is already saved as {{name}} — picked them.",
                  { name: customerLabel(existing) },
                ),
              );
              return;
            }
            const id = nextId("c");
            const added = {
              id,
              name: (v.name ?? "").trim(),
              phone: (v.phone ?? "").trim(),
              createdAt: new Date().toISOString(),
            };
            mutate((d) => {
              d.customers.push(added);
            });
            setCustomerId(id);
            setNewCustomerOpen(false);
            ncForm.resetFields();
            message.success(
              t("pos.customerAdded", "{{name}} added.", {
                name: customerLabel(added),
              }),
            );
          })
        }
      >
        {/* A name OR a phone number — either is enough (owner ask 2026-09-24).
            The rule sits on the name box and re-runs when the number changes,
            so it clears the moment either is typed. */}
        <Form form={ncForm} layout="vertical">
          <Form.Item
            name="name"
            label={t("pos.name", "Name")}
            dependencies={["phone"]}
            rules={[
              {
                validator: (_, value: string | undefined) =>
                  hasContact({
                    name: value,
                    phone: ncForm.getFieldValue("phone"),
                  })
                    ? Promise.resolve()
                    : Promise.reject(
                        new Error(
                          t(
                            "pos.nameOrPhone",
                            "A name or a phone number — either is enough.",
                          ),
                        ),
                      ),
              },
            ]}
          >
            <Input />
          </Form.Item>
          <Form.Item name="phone" label={t("pos.phoneNumber", "Phone number")}>
            <Input placeholder="+62…" />
          </Form.Item>
        </Form>
      </Modal>
    </PageContainer>
  );
}

/** Re-exported so the explain panel and the tests share one vocabulary. */
export type { SignalKey };
