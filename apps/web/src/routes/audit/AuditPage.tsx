/**
 * /audit — the chatbot audit (2026-11-18,
 * docs/superpowers/specs/2026-11-18-chatbot-audit-design.md). Widatech only:
 * App.tsx draws it for an account with `canViewAudit`, and the API refuses
 * the rest. A layout of its own — no shop navigation — because it is not a
 * shop screen: it reports how well the bot did last night.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Alert,
  App as AntdApp,
  Button,
  Card,
  Collapse,
  Drawer,
  Flex,
  Layout,
  Segmented,
  Select,
  Spin,
  Tag,
  Typography,
} from "antd";
import { ArrowLeftOutlined, PlayCircleOutlined } from "@ant-design/icons";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { TFunction } from "../../i18n/translate.js";
import { ProTable, type ProColumn } from "../../components/ProTable.js";
import { fmtDateTime } from "../../lib/format.js";
import { NightReport } from "./NightReport.js";
import {
  useDismissFlag,
  useReviewModel,
  useReviewReplies,
  useReviewRunRequest,
  useReviewRuns,
  useRequestReviewRun,
  useReviewThread,
  useSetReviewModel,
  type ReplyVerdict,
  type ReviewCategory,
  type ReviewReply,
  type ReviewSeverity,
} from "../../lib/auditApi.js";
import { COLUMN, SPACE } from "../../theme/tokens.js";
/** A category in words. Literal `t()` calls: the i18n test reads the source. */
export function categoryLabel(c: ReviewCategory, t: TFunction): string {
  switch (c) {
    case "WRONG_FACT":
      return t("audit.cat.wrongFact", "Wrong fact");
    case "UNANSWERED":
      return t("audit.cat.unanswered", "Not answered");
    case "HANDOVER":
      return t("audit.cat.handover", "Hand-over");
    case "RULE_BROKEN":
      return t("audit.cat.ruleBroken", "Rule broken");
    case "TONE":
      return t("audit.cat.tone", "Tone");
    case "MISSED_SALE":
      return t("audit.cat.missedSale", "Missed sale");
    case "OTHER":
      return t("audit.cat.other", "Other");
  }
}

/** `muted`: the checker disagreed, so it is not coloured as a fault. */
function severityTag(s: ReviewSeverity, t: TFunction, muted = false) {
  switch (s) {
    case "BAD":
      return (
        <Tag color={muted ? undefined : "red"}>{t("audit.sev.bad", "Bad")}</Tag>
      );
    case "IMPROVE":
      return (
        <Tag color={muted ? undefined : "gold"}>
          {t("audit.sev.improve", "Could be better")}
        </Tag>
      );
    case "GOOD":
      return <Tag color="green">{t("audit.sev.good", "Good")}</Tag>;
  }
}

/**
 * The reviewer's model (2026-11-20). The shop's setup token is refused
 * Sonnet 5.5, so the review failed every night until another model could be
 * picked here; the choice applies from the next run.
 */
function ReviewerModel() {
  const { t } = useTranslation();
  const { message } = AntdApp.useApp();
  const setting = useReviewModel();
  const save = useSetReviewModel();
  const data = setting.data;
  return (
    <Card title={t("audit.reviewer", "Reviewer")}>
      <Flex vertical gap={SPACE.sm}>
        <Typography.Text>
          {t("audit.reviewerModel", "Reviewer model")}
        </Typography.Text>
        <Select
          aria-label={t("audit.reviewerModel", "Reviewer model")}
          style={{ width: "100%", maxWidth: 420 }}
          loading={setting.isPending || save.isPending}
          disabled={!data || save.isPending}
          value={data?.model}
          onChange={(model: string) =>
            save.mutate(model, {
              onSuccess: () =>
                void message.success(
                  t(
                    "audit.reviewerSaved",
                    "Saved. The next review uses this model.",
                  ),
                ),
              onError: (err) => void message.error(err.message),
            })
          }
          options={(data?.models ?? []).map((m) => ({
            value: m.id,
            label: (
              <Flex gap={SPACE.xs} align="center" wrap>
                {m.label}
                {m.id === data?.defaultModel ? (
                  <Tag>{t("audit.reviewerDefault", "Default")}</Tag>
                ) : null}
                {m.worksWithSetupToken ? (
                  <Tag color="green">
                    {t("audit.reviewerSetupToken", "Works with a setup token")}
                  </Tag>
                ) : null}
              </Flex>
            ),
          }))}
        />
        <Typography.Text type="secondary">
          {t(
            "audit.reviewerHint",
            "If the review fails because the token was refused, pick a model the token accepts. It runs every night between 01:00 and 05:00 WIB.",
          )}
        </Typography.Text>
      </Flex>
    </Card>
  );
}

/**
 * "Run the review now" (2026-11-20) — the button form of `ops/run
 * chat-review --days N`. It files a request the worker answers on its next
 * tick; the page polls while it waits and reloads the runs and flags the
 * moment the run has ended.
 */
function RunNow() {
  const { t } = useTranslation();
  const { message } = AntdApp.useApp();
  const qc = useQueryClient();
  const request = useReviewRunRequest();
  const ask = useRequestReviewRun();
  const [days, setDays] = useState(7);
  const pending = request.data?.pending ?? null;
  const wasPending = useRef(false);
  useEffect(() => {
    if (wasPending.current && !pending)
      void qc.invalidateQueries({ queryKey: ["audit"] });
    wasPending.current = pending !== null;
  }, [pending, qc]);
  return (
    <Flex vertical gap={SPACE.sm}>
      <Flex gap={SPACE.sm} align="center" wrap>
        <Select
          aria-label={t("audit.runDays", "Chats from the last")}
          style={{ width: 160 }}
          value={days}
          onChange={setDays}
          disabled={pending !== null}
          options={[
            { value: 1, label: t("audit.runDays1", "Last 1 day") },
            { value: 7, label: t("audit.runDays7", "Last 7 days") },
            { value: 30, label: t("audit.runDays30", "Last 30 days") },
          ]}
        />
        <Button
          type="primary"
          icon={<PlayCircleOutlined />}
          loading={ask.isPending}
          disabled={!request.data || pending !== null}
          onClick={() =>
            ask.mutate(days, {
              onError: (err) => void message.error(err.message),
            })
          }
        >
          {pending
            ? t("audit.runPending", "Review running…")
            : t("audit.runNow", "Run the review now")}
        </Button>
      </Flex>
      {pending ? (
        <Typography.Text type="secondary">
          {t(
            "audit.runPendingHint",
            "It starts within a minute and reads a few chats at a time; this page updates when it finishes. It waits while a customer is being answered.",
          )}
        </Typography.Text>
      ) : null}
    </Flex>
  );
}

function ChatDrawer({
  threadId,
  focus,
  onClose,
}: {
  threadId: string | null;
  focus: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const thread = useReviewThread(threadId);
  const dismiss = useDismissFlag();
  const data = thread.data;
  // A flag the checker rejected is shown, but highlights nothing.
  const flagged = new Set(
    (data?.flags ?? [])
      .filter((f) => f.checkVerdict !== "REJECTED")
      .map((f) => f.messageId)
      .filter(Boolean),
  );
  const who = (w: "customer" | "bot" | "staff") =>
    w === "customer"
      ? t("audit.who.customer", "Customer")
      : w === "bot"
        ? t("audit.who.bot", "Bot")
        : t("audit.who.staff", "Staff");
  return (
    <Drawer
      open={threadId !== null}
      onClose={onClose}
      width={640}
      title={
        data
          ? `${t("audit.chat", "Chat")} ${data.thread.from}`
          : t("audit.chat", "Chat")
      }
    >
      {thread.isPending ? (
        <Spin />
      ) : data ? (
        <Flex vertical gap={SPACE.md}>
          {data.flags.map((f) => (
            <Card
              data-testid={`audit-flag-${f.id}`}
              key={f.id}
              size="small"
              style={
                f.dismissedAt || f.checkVerdict === "REJECTED"
                  ? { opacity: 0.55 }
                  : undefined
              }
              title={
                <Flex gap={SPACE.xs} align="center">
                  {severityTag(f.severity, t, f.checkVerdict === "REJECTED")}
                  {categoryLabel(f.category, t)}
                  {f.checkVerdict === "REJECTED" ? (
                    <Tag>
                      {t("audit.checkerDisagreed", "Checker disagreed")}
                    </Tag>
                  ) : null}
                </Flex>
              }
              extra={
                <Button
                  size="small"
                  loading={dismiss.isPending}
                  onClick={() =>
                    dismiss.mutate({ id: f.id, dismiss: !f.dismissedAt })
                  }
                >
                  {f.dismissedAt
                    ? t("audit.undismiss", "Undo dismiss")
                    : t("audit.dismiss", "Dismiss")}
                </Button>
              }
            >
              <Typography.Paragraph style={{ marginBottom: SPACE.xs }}>
                “{f.quote}”
              </Typography.Paragraph>
              <Typography.Text type="secondary">{f.suggestion}</Typography.Text>
              {f.checkVerdict === "REJECTED" && f.checkReason ? (
                <Typography.Paragraph style={{ margin: 0 }}>
                  {f.checkReason}
                </Typography.Paragraph>
              ) : null}
            </Card>
          ))}
          <Flex vertical gap={SPACE.xs} data-testid="audit-chat">
            {data.lines.map((l, i) => {
              const hot = l.who === "bot" && flagged.has(l.messageId);
              return (
                <div
                  key={`${l.messageId}-${i}`}
                  data-flagged={hot ? "true" : undefined}
                  style={{
                    padding: SPACE.sm,
                    borderRadius: 8,
                    background: hot
                      ? "rgba(250, 173, 20, 0.18)"
                      : l.who === "customer"
                        ? "rgba(0,0,0,0.04)"
                        : "rgba(4, 120, 87, 0.08)",
                    outline:
                      hot && focus === l.messageId
                        ? "2px solid #faad14"
                        : undefined,
                    alignSelf: l.who === "customer" ? "flex-start" : "flex-end",
                    maxWidth: "85%",
                  }}
                >
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {who(l.who)} · {fmtDateTime(l.at)}
                  </Typography.Text>
                  <div style={{ whiteSpace: "pre-wrap" }}>{l.text}</div>
                </div>
              );
            })}
          </Flex>
        </Flex>
      ) : null}
    </Drawer>
  );
}

/** A verdict as a tag. Literal `t()` calls: the i18n test reads the source. */
function verdictTag(v: ReplyVerdict, t: TFunction) {
  switch (v) {
    case "BAD":
      return <Tag color="red">{t("audit.verdict.bad", "Bad")}</Tag>;
    case "IMPROVE":
      return (
        <Tag color="gold">{t("audit.verdict.improve", "Can be improved")}</Tag>
      );
    case "GOOD":
      return <Tag color="green">{t("audit.verdict.good", "Good")}</Tag>;
    default:
      return <Tag>{t("audit.verdict.pending", "Not reviewed yet")}</Tag>;
  }
}

function verdictWord(v: ReplyVerdict, t: TFunction): string {
  switch (v) {
    case "BAD":
      return t("audit.verdict.bad", "Bad");
    case "IMPROVE":
      return t("audit.verdict.improve", "Can be improved");
    case "GOOD":
      return t("audit.verdict.good", "Good");
    default:
      return t("audit.verdict.pending", "Not reviewed yet");
  }
}

const VERDICT_ORDER: Record<ReplyVerdict, number> = {
  BAD: 0,
  IMPROVE: 1,
  GOOD: 2,
  PENDING: 3,
};

/**
 * /audit is ONE table (owner, 2026-12-02: *"I don't need to see the
 * performance overall, it is confusing. I only need to see the table of all
 * the chat from users, responses from AI to the respective chat, the AI
 * verdict"*): every customer message the bot answered, the reply, the
 * reviewer's verdict and — for a reply that was not good — why, and what it
 * should have said. The scorecards, the trend and the flag lists are gone.
 * Above it sits the night's report (2027-01-01, `NightReport`).
 */
export function AuditPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const runs = useReviewRuns();
  const [days, setDays] = useState(7);
  const replies = useReviewReplies(days);
  const [open, setOpen] = useState<{
    thread: string;
    message: string | null;
  } | null>(null);

  const columns = useMemo<ProColumn<ReviewReply>[]>(
    () => [
      {
        key: "at",
        title: t("audit.col.date", "Date"),
        dataIndex: "at",
        dateRange: true,
        sorter: true,
        width: COLUMN.date,
        render: (v: string) => fmtDateTime(v),
      },
      {
        key: "from",
        title: t("audit.col.chat", "Chat"),
        dataIndex: "from",
        searchable: true,
        width: COLUMN.code,
        render: (v: string, r) => (
          <Flex gap={SPACE.xs} align="center" wrap>
            {v}
            {r.tester ? <Tag>{t("audit.tester", "Tester")}</Tag> : null}
          </Flex>
        ),
      },
      {
        key: "customer",
        title: t("audit.col.customer", "Customer said"),
        dataIndex: "customer",
        searchable: true,
        render: (v: string) => (
          <div style={{ whiteSpace: "pre-wrap" }}>{v}</div>
        ),
      },
      {
        key: "reply",
        title: t("audit.col.reply", "AI replied"),
        dataIndex: "reply",
        searchable: true,
        render: (v: string) => (
          <div style={{ whiteSpace: "pre-wrap" }}>{v}</div>
        ),
      },
      {
        key: "verdict",
        title: t("audit.col.verdict", "Verdict"),
        facet: true,
        width: COLUMN.status,
        sortValue: (r) => VERDICT_ORDER[r.verdict],
        facetValue: (r) => verdictWord(r.verdict, t),
        render: (_: unknown, r) => verdictTag(r.verdict, t),
      },
      {
        key: "why",
        title: t("audit.col.why", "Why, and what it should have said"),
        render: (_: unknown, r) =>
          r.flags.length === 0 ? null : (
            <Flex vertical gap={SPACE.xs}>
              {r.flags.map((f) => (
                <div key={f.id}>
                  <Typography.Text strong>
                    {categoryLabel(f.category, t)}
                  </Typography.Text>
                  {f.quote ? (
                    <div>
                      <Typography.Text type="secondary">
                        “{f.quote}”
                      </Typography.Text>
                    </div>
                  ) : null}
                  <div>
                    {f.suggestion ||
                      t("audit.noSuggestion", "No suggestion written")}
                  </div>
                </div>
              ))}
            </Flex>
          ),
      },
    ],
    [t],
  );

  const latest = runs.data?.runs[0];
  const latestFailed =
    latest?.status === "FAILED" || latest?.status === "STOPPED";
  return (
    <Layout style={{ minHeight: "100vh" }}>
      <Layout.Header
        style={{
          display: "flex",
          alignItems: "center",
          gap: SPACE.md,
          background: "transparent",
          paddingInline: SPACE.lg,
        }}
      >
        <Button
          icon={<ArrowLeftOutlined />}
          onClick={() => navigate("/stock/inventory")}
        >
          {t("audit.back", "Back to the POS")}
        </Button>
        <Typography.Title level={3} style={{ margin: 0 }}>
          {t("audit.title", "Chatbot audit")}
        </Typography.Title>
      </Layout.Header>
      <Layout.Content style={{ padding: SPACE.lg }}>
        <Flex vertical gap={SPACE.lg}>
          {latest && latestFailed ? (
            <Alert
              type={latest.status === "FAILED" ? "error" : "warning"}
              showIcon
              message={
                latest.status === "FAILED"
                  ? t("audit.failedTitle", "The review could not run")
                  : t("audit.stoppedTitle", "The review stopped early")
              }
              description={latest.reason}
            />
          ) : null}
          <NightReport />
          <Card
            title={t("audit.replies", "Chats and the AI's replies")}
            extra={
              <Segmented
                aria-label={t("audit.period", "Period")}
                value={days}
                onChange={(v) => setDays(Number(v))}
                options={[
                  { value: 1, label: t("audit.days1", "24 hours") },
                  { value: 7, label: t("audit.days7", "7 days") },
                  { value: 30, label: t("audit.days30", "30 days") },
                ]}
              />
            }
          >
            <ProTable<ReviewReply>
              lazy
              rowKey="key"
              loading={replies.isPending}
              dataSource={replies.data?.replies ?? []}
              columns={columns}
              searchPlaceholder={t(
                "audit.searchReplies",
                "Search what the customer or the AI said, or a number",
              )}
              locale={{
                emptyText: t(
                  "audit.noReplies",
                  "The AI answered nothing in this period.",
                ),
              }}
              onRow={(r) =>
                r.threadId
                  ? {
                      onClick: () =>
                        setOpen({ thread: r.threadId!, message: r.messageId }),
                      style: { cursor: "pointer" },
                    }
                  : {}
              }
            />
          </Card>
          <Collapse
            items={[
              {
                key: "settings",
                label: t("audit.settings", "Review settings"),
                children: (
                  <Flex vertical gap={SPACE.lg}>
                    <RunNow />
                    <ReviewerModel />
                  </Flex>
                ),
              },
            ]}
          />
        </Flex>
      </Layout.Content>
      <ChatDrawer
        threadId={open?.thread ?? null}
        focus={open?.message ?? null}
        onClose={() => setOpen(null)}
      />
    </Layout>
  );
}
