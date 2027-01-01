/**
 * A sales invoice's code as a link to its own page (owner ask 2026-12-09) —
 * `/finance/transactions/:orderId`, a real anchor so it is reachable by
 * keyboard and Cmd/Ctrl-click opens a tab. `view="pnl"` opens the page on
 * its Profit & loss (finance accounts only; others get the invoice). The
 * click does not bubble: a phone card that opens on a tap stays shut.
 */
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";

/** A sale's code as a link to its page — keyboard and Cmd/Ctrl-click alike. */
export function SaleLink({
  orderId,
  code,
  view,
  strong = false,
}: {
  readonly orderId: string;
  readonly code: string;
  /** "pnl" opens the page on its Profit & loss (finance accounts only). */
  readonly view?: "invoice" | "pnl";
  readonly strong?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Link
      to={`/finance/transactions/${orderId}${view === "pnl" ? "?view=pnl" : ""}`}
      aria-label={t("saleDetail.openSale", "Open sales invoice {{code}}", {
        code,
      })}
      onClick={(e) => e.stopPropagation()}
      style={{ whiteSpace: "nowrap", fontWeight: strong ? 600 : undefined }}
    >
      {code}
    </Link>
  );
}
