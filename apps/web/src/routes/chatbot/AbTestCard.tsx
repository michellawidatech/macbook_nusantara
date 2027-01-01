/**
 * The chatbot A/B test (owner, 2026-12-28): a share of NEW chats goes to the
 * bot (at most a set number a day) and the rest to staff only, so the two can
 * be compared on the same days. The rule is `chatExperiment.ts` in
 * packages/domain; the report is `apps/api/src/abReport.ts`.
 *
 * Anyone may read it; only the owner starts or stops it. The share and the
 * daily cap are fixed while it runs — changing them would move chats between
 * groups — so they are asked for only when a test starts.
 */
import { useEffect, useState } from "react";
import {
  Alert,
  App,
  Button,
  Card,
  Flex,
  InputNumber,
  Popconfirm,
  Space,
  Table,
  Tag,
  Typography,
} from "antd";
import { CheckCircleFilled, DownloadOutlined } from "@ant-design/icons";
import { useTranslation } from "react-i18next";
import {
  getAbReport,
  startAbTest,
  stopAbTest,
  type AbArm,
  type AbArmSummary,
  type AbPurchase,
  type AbReport,
} from "../../lib/chatApi.js";
import { fmtDateTime, fmtNone, fmtRp } from "../../lib/format.js";
import { channelOf } from "../../lib/channels.js";
import { exportXlsx } from "../../lib/tableExport.js";
import { COLUMN } from "../../theme/tokens";

export function abArmLabel(
  t: (k: string, d: string) => string,
  arm: AbArm,
): string {
  switch (arm) {
    case "BOT":
      return t("abTest.arm.bot", "Bot group");
    case "STAFF":
      return t("abTest.arm.staff", "Staff group");
    case "OVERFLOW":
      return t("abTest.arm.overflow", "Staff (bot's daily cap reached)");
  }
}

const pctText = (v: number | null) => (v === null ? fmtNone() : `${v}%`);

type T = (k: string, d: string, o?: Record<string, unknown>) => string;

function seconds(t: T, s: number | null) {
  if (s === null) return fmtNone();
  if (s < 90) return t("abTest.seconds", "{{n}} s", { n: s });
  if (s < 5400)
    return t("abTest.minutes", "{{n}} min", { n: Math.round(s / 60) });
  return t("abTest.hours", "{{n}} h", { n: Math.round(s / 360) / 10 });
}

const channelName = (source: string) => channelOf(source)?.label ?? source;

function groupLabel(t: T, group: AbPurchase["group"]): string {
  switch (group) {
    case "BOT":
      return t("abTest.group.bot", "Bot");
    case "STAFF":
      return t("abTest.group.staff", "Staff");
    case "OVERFLOW":
      return t("abTest.group.overflow", "Overflow");
    case "NOT_IN_TEST":
      return t("abTest.group.notInTest", "Not in test");
    case "NO_PHONE":
      return t("abTest.group.noPhone", "No phone");
  }
}

const GROUP_COLOR: Partial<Record<AbPurchase["group"], string>> = {
  BOT: "green",
  STAFF: "gold",
  OVERFLOW: "orange",
};

/** Every sale since the test began, and which of them the bot converted. */
function AbPurchases({ purchases }: { purchases: AbPurchase[] }) {
  const { t } = useTranslation();
  const yesNo = (v: boolean) =>
    v ? t("abTest.yes", "Yes") : t("abTest.no", "No");
  const columns: Array<{
    key: string;
    title: string;
    /** Screen width, in pixels. */
    width: number;
    /** Width in the .xlsx, in Excel characters. */
    chars: number;
    numeric?: boolean;
    /** What the .xlsx cell holds. */
    value: (p: AbPurchase) => string | number;
    /** What the screen draws, when it is not the same. */
    render?: (p: AbPurchase) => React.ReactNode;
  }> = [
    {
      key: "at",
      title: t("abTest.col.date", "Date"),
      width: COLUMN.date,
      chars: 20,
      value: (p) => fmtDateTime(p.at),
    },
    {
      key: "code",
      title: t("abTest.col.sale", "Sale"),
      width: COLUMN.code,
      chars: 22,
      value: (p) => p.code,
    },
    {
      key: "platform",
      title: t("abTest.col.channel", "Channel"),
      width: COLUMN.tag,
      chars: 14,
      value: (p) => channelName(p.platform),
    },
    {
      key: "total",
      title: t("abTest.col.total", "Total"),
      width: COLUMN.money,
      chars: 16,
      numeric: true,
      value: (p) => Number(p.total),
      render: (p) => fmtRp(Number(p.total)),
    },
    {
      key: "group",
      title: t("abTest.col.group", "Group"),
      width: COLUMN.status,
      chars: 14,
      value: (p) => groupLabel(t, p.group),
      render: (p) => (
        <Tag color={GROUP_COLOR[p.group]}>{groupLabel(t, p.group)}</Tag>
      ),
    },
    {
      key: "days",
      title: t("abTest.col.days", "Days after first message"),
      width: COLUMN.qty,
      chars: 24,
      numeric: true,
      value: (p) => p.daysFromFirstMessage ?? fmtNone(),
    },
    {
      key: "botReplied",
      title: t("abTest.col.botReplied", "Bot replied"),
      width: COLUMN.qty,
      chars: 14,
      value: (p) => yesNo(p.botReplied),
    },
    {
      key: "handedOver",
      title: t("abTest.col.handedOver", "Handed to staff"),
      width: COLUMN.qty,
      chars: 18,
      value: (p) => yesNo(p.handedOver),
    },
    {
      key: "converted",
      title: t("abTest.col.converted", "Converted by bot"),
      width: COLUMN.qty,
      chars: 18,
      value: (p) => yesNo(p.convertedByBot),
      render: (p) =>
        p.convertedByBot ? (
          <Tag
            color="success"
            icon={<CheckCircleFilled />}
            aria-label={t("abTest.col.converted", "Converted by bot")}
          >
            {t("abTest.yes", "Yes")}
          </Tag>
        ) : (
          t("abTest.no", "No")
        ),
    },
  ];
  const title = t("abTest.purchases", "Purchases since the test began");
  return (
    <Flex vertical gap={8}>
      <Flex justify="space-between" align="center" gap={8} wrap>
        <Typography.Text strong>{title}</Typography.Text>
        <Button
          icon={<DownloadOutlined />}
          disabled={purchases.length === 0}
          onClick={() =>
            exportXlsx<AbPurchase>({
              title,
              sheetName: t("abTest.sheet", "Purchases"),
              filename: "ab-purchases.xlsx",
              columns: columns.map((c) => ({ ...c, width: c.chars })),
              rows: purchases,
            })
          }
        >
          {t("abTest.export", "Export .xlsx")}
        </Button>
      </Flex>
      <Table<AbPurchase>
        size="small"
        rowKey="code"
        dataSource={purchases}
        scroll={{ x: columns.reduce((sum, c) => sum + c.width, 0) }}
        pagination={{ defaultPageSize: 10, showSizeChanger: true }}
        columns={columns.map((c) => ({
          key: c.key,
          title: c.title,
          width: c.width,
          render: (_: unknown, p: AbPurchase) =>
            c.render ? c.render(p) : c.value(p),
        }))}
      />
    </Flex>
  );
}

export function AbTestCard({ isOwner }: { isOwner: boolean }) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const [report, setReport] = useState<AbReport | null>(null);
  const [failed, setFailed] = useState(false);
  const [pct, setPct] = useState(25);
  const [cap, setCap] = useState(10);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    getAbReport()
      .then((r) => live && setReport(r))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);

  const act = async (run: () => Promise<AbReport>) => {
    setBusy(true);
    try {
      setReport(await run());
    } catch {
      message.error(t("abTest.failed", "Could not change the A/B test."));
    } finally {
      setBusy(false);
    }
  };

  const rows: Array<{ key: string; label: string; cells: string[] }> =
    report?.config
      ? (() => {
          const by = (a: AbArm) =>
            report.arms.find((x) => x.arm === a) as AbArmSummary;
          const arms = [by("BOT"), by("STAFF"), by("OVERFLOW")];
          const line = (
            key: string,
            label: string,
            f: (a: AbArmSummary) => string,
          ) => ({ key, label, cells: arms.map(f) });
          return [
            line("chats", t("abTest.row.chats", "New chats"), (a) =>
              String(a.chats),
            ),
            line("answered", t("abTest.row.answered", "Got an answer"), (a) =>
              pctText(a.answeredPct),
            ),
            line("first", t("abTest.row.first", "First reply (median)"), (a) =>
              seconds(t, a.firstReplyMedianS),
            ),
            line("fast", t("abTest.row.fast", "Answered within 5 min"), (a) =>
              pctText(a.within5MinPct),
            ),
            line(
              "again",
              t("abTest.row.again", "Wrote again after the first reply"),
              (a) => pctText(a.wroteAgainPct),
            ),
            line("one", t("abTest.row.one", "Sent one message and left"), (a) =>
              pctText(a.oneMessagePct),
            ),
            line("bot", t("abTest.row.bot", "Bot replies per chat"), (a) =>
              a.botRepliesPerChat === null
                ? fmtNone()
                : String(a.botRepliesPerChat),
            ),
            line(
              "staff",
              t("abTest.row.staff", "Staff replies per chat"),
              (a) =>
                a.staffRepliesPerChat === null
                  ? fmtNone()
                  : String(a.staffRepliesPerChat),
            ),
            line(
              "buyers",
              t("abTest.row.buyers", "Bought at the POS within 14 days"),
              (a) => `${a.buyers} (${pctText(a.buyerPct)})`,
            ),
            line("revenue", t("abTest.row.revenue", "Their sales"), (a) =>
              fmtRp(Number(a.revenue)),
            ),
            line(
              "switched",
              t("abTest.row.switched", "Bot switched on by staff"),
              (a) => (a.arm === "BOT" ? fmtNone() : String(a.switchedOn)),
            ),
          ];
        })()
      : [];

  const cfg = report?.config;
  const diff = report?.difference;

  return (
    <Card title={t("abTest.title", "A/B test: bot vs staff")}>
      {failed && (
        <Alert
          type="error"
          showIcon
          message={t("abTest.loadFailed", "Could not load the A/B test.")}
        />
      )}
      {report && (
        <Flex vertical gap={12}>
          <Typography.Text>
            {report.running && cfg
              ? t(
                  "abTest.runningSince",
                  "Running since {{start}}: {{pct}}% of new chats go to the bot, at most {{cap}} a day; the rest are answered by staff only.",
                  { start: fmtDateTime(cfg.start), pct: cfg.pct, cap: cfg.cap },
                )
              : cfg
                ? t(
                    "abTest.stopped",
                    "Stopped on {{end}}. The figures below are that test's.",
                    { end: cfg.end ? fmtDateTime(cfg.end) : fmtNone() },
                  )
                : t(
                    "abTest.none",
                    "No A/B test has run yet. Every chat is answered by the bot first.",
                  )}
          </Typography.Text>
          {isOwner && !report.running && (
            <Space wrap>
              <span>{t("abTest.share", "Share to the bot")}</span>
              <InputNumber
                aria-label={t("abTest.share", "Share to the bot")}
                min={1}
                max={99}
                value={pct}
                onChange={(v) => setPct(v ?? 25)}
                suffix="%"
              />
              <span>{t("abTest.cap", "At most per day")}</span>
              <InputNumber
                aria-label={t("abTest.cap", "At most per day")}
                min={0}
                max={1000}
                value={cap}
                onChange={(v) => setCap(v ?? 10)}
              />
              <Popconfirm
                title={t(
                  "abTest.startConfirm",
                  "From now on, new chats outside the bot's share get no bot reply at all. Start?",
                )}
                onConfirm={() => act(() => startAbTest(pct, cap))}
              >
                <Button type="primary" loading={busy}>
                  {t("abTest.start", "Start A/B test")}
                </Button>
              </Popconfirm>
            </Space>
          )}
          {isOwner && report.running && (
            <div>
              <Popconfirm
                title={t(
                  "abTest.stopConfirm",
                  "Stop the test? Every chat goes back to the bot.",
                )}
                onConfirm={() => act(stopAbTest)}
              >
                <Button danger loading={busy}>
                  {t("abTest.stop", "Stop A/B test")}
                </Button>
              </Popconfirm>
            </div>
          )}
          {cfg && (
            <>
              <Table
                size="small"
                pagination={false}
                rowKey="key"
                dataSource={rows}
                columns={[
                  { title: "", dataIndex: "label", key: "label" },
                  ...(["BOT", "STAFF", "OVERFLOW"] as const).map((a, i) => ({
                    title: abArmLabel(t, a),
                    key: a,
                    render: (_: unknown, r: (typeof rows)[number]) =>
                      r.cells[i],
                  })),
                ]}
              />
              {diff && (
                <Typography.Text
                  type={diff.conclusive ? undefined : "secondary"}
                >
                  {diff.conclusive
                    ? t(
                        "abTest.diffConclusive",
                        "Buying rate, bot minus staff: {{d}} points (95% range {{lo}} to {{hi}}). This difference is real.",
                        { d: diff.diffPct, lo: diff.lowPct, hi: diff.highPct },
                      )
                    : t(
                        "abTest.diffOpen",
                        "Buying rate, bot minus staff: {{d}} points (95% range {{lo}} to {{hi}}). Not enough chats yet to tell them apart.",
                        { d: diff.diffPct, lo: diff.lowPct, hi: diff.highPct },
                      )}
                </Typography.Text>
              )}
              <AbPurchases purchases={report.purchases} />
            </>
          )}
        </Flex>
      )}
    </Card>
  );
}

/** The small tag /chat shows on a chat that is in the test. */
export function AbArmTag({ arm }: { arm: AbArm | null | undefined }) {
  const { t } = useTranslation();
  if (!arm) return null;
  return (
    <Tag color={arm === "BOT" ? "green" : "gold"}>{abArmLabel(t, arm)}</Tag>
  );
}
