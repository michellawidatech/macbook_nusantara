/**
 * Grouped columns, one group per month, drawn as inline SVG — P&L's By month
 * tab (owner ask 2026-12-09: *"pls fix this UI … search up how to best
 * practice visualize it"*). Replaces the six-line chart there, which drew
 * twelve months of lines when the shop has only a few months of data (the
 * empty months as a flat line along zero) and printed its end labels on top
 * of each other.
 *
 * Why columns: a month's revenue and profit are totals for a period, not
 * readings along a continuous line, so the house data-viz rules pick columns
 * for comparing them month to month; a loss is a column below the zero line,
 * which a line chart only shows as a dip.
 *
 * The rules it follows (the dataviz skill's mark specs):
 * - Categorical slots 1–3 of the house palette in fixed order (blue, orange,
 *   aqua; `TimeSeriesChart`'s), validated light and dark — the aqua's 2.8:1 on
 *   white is relieved by the value labels and the table under the chart.
 * - Columns ≤ 24px, a 2px gap between neighbours, a 4px rounded data end and
 *   a square end on the zero line (a loss's rounded end is at the bottom).
 * - One axis (all rupiah), recessive grid, zero line a step stronger.
 * - A legend (a square key, as the mark is a column); no value on the caps
 *   — the three columns of a month are too narrow for three labels side by
 *   side, and the latest month's figures are printed large in the tiles
 *   above the chart. The tooltip and the table carry every figure.
 * - Hover or focus a month: its group lifts, the others dim, and one tooltip
 *   lists every figure of that month (`details`), values strong.
 * - Drawn at the container's own width (ResizeObserver), so its text stays
 *   at 11–12px instead of growing with the card.
 */
import { useContext, useEffect, useRef, useState } from "react";
import { Flex, Typography, theme } from "antd";
import { SPACE, TYPE } from "../theme/tokens";
import { ColorSchemeContext } from "../theme/context";

const COLORS = {
  light: ["#2a78d6", "#eb6834", "#1baf7a"],
  dark: ["#3987e5", "#d95926", "#199e70"],
} as const;

export interface ColumnSeries {
  readonly key: string;
  readonly label: string;
  /** One per category, same order. */
  readonly values: readonly number[];
}

export interface ColumnDetail {
  readonly label: string;
  readonly values: readonly number[];
  /** Printed after a rule — a total under its parts. */
  readonly strong?: boolean;
}

export interface MonthlyColumnChartProps {
  /** Oldest first. */
  readonly categories: readonly string[];
  /** At most three: the palette's validated slots. */
  readonly series: readonly ColumnSeries[];
  /** Every figure of a month, for its tooltip, in order. */
  readonly details: readonly ColumnDetail[];
  readonly format: (n: number) => string;
  readonly formatTick: (n: number) => string;
  readonly height?: number;
}

const PAD = { top: 24, right: 16, bottom: 30, left: 72 };
const BAR_MAX = 24;
const GAP = 2;

/** Clean tick values that take in `lo` and `hi`. */
function niceTicks(lo: number, hi: number, count = 5): number[] {
  if (lo === hi) hi = lo + 1;
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(Math.abs(raw) || 1));
  const step =
    [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? mag * 10;
  const out: number[] = [];
  for (let v = Math.floor(lo / step) * step; v < hi + step - 1e-9; v += step)
    out.push(Math.round(v));
  return out;
}

/** A column with its data end rounded and its baseline end square. */
function columnPath(
  x: number,
  w: number,
  y0: number,
  y1: number,
  r: number,
): string {
  const up = y1 < y0;
  const h = Math.abs(y1 - y0);
  const rr = Math.min(r, h, w / 2);
  if (up)
    return `M${x},${y0}V${y1 + rr}Q${x},${y1} ${x + rr},${y1}H${x + w - rr}Q${x + w},${y1} ${x + w},${y1 + rr}V${y0}Z`;
  return `M${x},${y0}V${y1 - rr}Q${x},${y1} ${x + rr},${y1}H${x + w - rr}Q${x + w},${y1} ${x + w},${y1 - rr}V${y0}Z`;
}

export function MonthlyColumnChart({
  categories,
  series,
  details,
  format,
  formatTick,
  height = 300,
}: MonthlyColumnChartProps) {
  const resolved = useContext(ColorSchemeContext)?.resolved ?? "light";
  const palette = COLORS[resolved];
  const { token } = theme.useToken();
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => {
      if (e) setWidth(Math.max(320, Math.round(e.contentRect.width)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const all = series.flatMap((s) => s.values);
  const ticks = niceTicks(Math.min(0, ...all), Math.max(0, ...all));
  const yMin = ticks[0]!;
  const yMax = ticks[ticks.length - 1]!;
  const plotW = width - PAD.left - PAD.right;
  const plotH = height - PAD.top - PAD.bottom;
  const y = (v: number) =>
    PAD.top + plotH - ((v - yMin) / (yMax - yMin || 1)) * plotH;
  const band = plotW / Math.max(1, categories.length);
  const n = series.length;
  const barW = Math.max(
    4,
    Math.min(BAR_MAX, (band * 0.7 - GAP * (n - 1)) / Math.max(1, n)),
  );
  const groupW = barW * n + GAP * (n - 1);
  const groupX = (i: number) => PAD.left + band * i + (band - groupW) / 2;
  const last = categories.length - 1;
  // Thin the month labels when the bands get narrow.
  const labelEvery = Math.max(1, Math.ceil(56 / band));

  return (
    <div>
      <Flex gap={SPACE.lg} wrap style={{ marginBottom: SPACE.sm }}>
        {series.map((s, k) => (
          <Flex key={s.key} align="center" gap={SPACE.xs}>
            <span
              aria-hidden
              style={{
                width: 10,
                height: 10,
                borderRadius: 2,
                background: palette[k],
                display: "inline-block",
              }}
            />
            <Typography.Text style={{ fontSize: TYPE.sm }}>
              {s.label}
            </Typography.Text>
          </Flex>
        ))}
      </Flex>
      <div ref={box} style={{ position: "relative" }}>
        <svg
          role="img"
          aria-label={`${series.map((s) => s.label).join(", ")} — ${categories.join(", ")}`}
          width={width}
          height={height}
          style={{ display: "block", maxWidth: "100%" }}
          onPointerLeave={() => setHover(null)}
        >
          {ticks.map((t) => (
            <g key={t}>
              <line
                x1={PAD.left}
                x2={PAD.left + plotW}
                y1={y(t)}
                y2={y(t)}
                stroke={
                  t === 0 ? token.colorBorder : token.colorBorderSecondary
                }
                strokeWidth={1}
              />
              <text
                x={PAD.left - 8}
                y={y(t)}
                textAnchor="end"
                dominantBaseline="middle"
                fill={token.colorTextTertiary}
                fontSize={11}
                style={{ fontVariantNumeric: "tabular-nums" }}
              >
                {formatTick(t)}
              </text>
            </g>
          ))}

          {categories.map((c, i) => {
            const dim = hover !== null && hover !== i;
            return (
              <g
                key={c}
                tabIndex={0}
                role="button"
                aria-label={`${c}: ${series.map((s) => `${s.label} ${format(s.values[i] ?? 0)}`).join(", ")}`}
                onPointerEnter={() => setHover(i)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                style={{ outline: "none", cursor: "default" }}
              >
                {/* The hit target is the whole band, not the painted columns. */}
                <rect
                  x={PAD.left + band * i}
                  y={PAD.top}
                  width={band}
                  height={plotH}
                  fill={hover === i ? token.colorFillQuaternary : "transparent"}
                />
                {series.map((s, k) => {
                  const v = s.values[i] ?? 0;
                  if (v === 0) return null;
                  const x = groupX(i) + k * (barW + GAP);
                  return (
                    <path
                      key={s.key}
                      d={columnPath(x, barW, y(0), y(v), 4)}
                      fill={palette[k]}
                      opacity={dim ? 0.35 : 1}
                    />
                  );
                })}
                {(i % labelEvery === 0 || i === last) &&
                  !(i !== last && last - i < labelEvery) && (
                    <text
                      x={PAD.left + band * i + band / 2}
                      y={height - 10}
                      textAnchor="middle"
                      fill={
                        i === last ? token.colorText : token.colorTextTertiary
                      }
                      fontWeight={i === last ? 600 : 400}
                      fontSize={11}
                    >
                      {c}
                    </text>
                  )}
              </g>
            );
          })}
        </svg>

        {hover !== null && (
          <div
            role="status"
            style={{
              position: "absolute",
              top: PAD.top,
              ...(PAD.left + band * hover + band / 2 > width / 2
                ? { right: width - (PAD.left + band * hover) + 8 }
                : { left: PAD.left + band * (hover + 1) + 8 }),
              background: token.colorBgElevated,
              border: `1px solid ${token.colorBorderSecondary}`,
              borderRadius: 8,
              padding: `${SPACE.sm}px ${SPACE.md}px`,
              pointerEvents: "none",
              minWidth: 240,
              boxShadow: token.boxShadowSecondary,
              zIndex: 1,
            }}
          >
            <Typography.Text strong style={{ fontSize: TYPE.sm }}>
              {categories[hover]}
            </Typography.Text>
            {details.map((d) => (
              <Flex
                key={d.label}
                justify="space-between"
                gap={SPACE.md}
                style={
                  d.strong
                    ? {
                        borderTop: `1px solid ${token.colorBorderSecondary}`,
                        marginTop: 2,
                        paddingTop: 2,
                      }
                    : undefined
                }
              >
                <Typography.Text type="secondary" style={{ fontSize: TYPE.sm }}>
                  {d.label}
                </Typography.Text>
                <Typography.Text
                  strong={d.strong}
                  style={{
                    fontSize: TYPE.sm,
                    fontVariantNumeric: "tabular-nums",
                    // A loss in red; a cost is bracketed, not red.
                    color:
                      d.strong && (d.values[hover] ?? 0) < 0
                        ? token.colorError
                        : undefined,
                  }}
                >
                  {format(d.values[hover] ?? 0)}
                </Typography.Text>
              </Flex>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
