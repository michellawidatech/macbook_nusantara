/**
 * A one-line neutral notice: an icon, a short statement, an optional info tip
 * with the longer explanation, and an action on the right (2026-12-09).
 *
 * For a state worth stating but not worth alarming anybody with — an invoice
 * that is closed, marketplace fees not yet in. antd's info `Alert` is painted
 * from `colorInfo`, which this theme seeds with the brand green (links take
 * their colour from it), and its fill came out as a muddy sage block the
 * owner called out. Restyled here rather than in the theme, so the alerts
 * that ARE alerts elsewhere in the app keep theirs: the grey fill and hairline
 * of a quiet surface, `colorFillQuaternary` on `colorBorderSecondary`.
 */
import type { ReactNode } from "react";
import { Flex, Typography, theme } from "antd";
import { SPACE } from "../theme/tokens";
import { InfoTip } from "./PnlStatement";

export function QuietNotice({
  icon,
  children,
  info,
  action,
  label,
  testId,
}: {
  readonly icon?: ReactNode;
  /** The statement — short, one line on a desktop. */
  readonly children: ReactNode;
  /** The longer explanation, behind a focusable info icon. */
  readonly info?: string;
  /** On the right: a button. */
  readonly action?: ReactNode;
  /** What a screen reader calls the notice. */
  readonly label?: string;
  readonly testId?: string;
}) {
  const { token } = theme.useToken();
  return (
    <Flex
      role="note"
      aria-label={label}
      data-testid={testId}
      align="center"
      justify="space-between"
      gap={SPACE.sm}
      wrap
      style={{
        background: token.colorFillQuaternary,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadiusLG,
        padding: `${SPACE.xs}px ${SPACE.sm + SPACE.xs}px`,
        minHeight: 40,
      }}
    >
      <Flex align="center" gap={SPACE.sm} style={{ minWidth: 0 }}>
        {icon !== undefined && (
          <span
            aria-hidden
            style={{ color: token.colorTextSecondary, display: "inline-flex" }}
          >
            {icon}
          </span>
        )}
        <Typography.Text>{children}</Typography.Text>
        {info !== undefined && <InfoTip text={info} />}
      </Flex>
      {action}
    </Flex>
  );
}
