/**
 * The night's report on /audit (2027-01-01,
 * docs/superpowers/specs/2027-01-01-ab-readiness-nightly-review-design.md):
 * insights, what went well, what went wrong and what is proposed for
 * tomorrow, every line with the chats it was read from. A proposal is applied
 * or rejected here; an applied rule or POS item is marked done once somebody
 * has shipped or fixed it.
 */
import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  Alert,
  App as AntdApp,
  Button,
  Card,
  Flex,
  Select,
  Spin,
  Tag,
  Typography,
} from "antd";
import { useTranslation } from "react-i18next";
import type { TFunction } from "../../i18n/translate.js";
import { fmtDate, fmtDateTime, fmtNone } from "../../lib/format.js";
import {
  type NightReport as NightReportData,
  useDecideItem,
  useNightReport,
  type ProposalDecision,
  type ProposalKind,
  type ProposalStatus,
  type ReportItem,
} from "../../lib/auditApi.js";
import { SPACE } from "../../theme/tokens.js";

/** Literal `t()` calls: the i18n test reads the source. */
function kindLabel(k: ProposalKind, t: TFunction): string {
  switch (k) {
    case "KB":
      return t("audit.report.kind.kb", "Knowledge base");
    case "RULE":
      return t("audit.report.kind.rule", "Rule");
    case "POS":
      return t("audit.report.kind.pos", "POS data");
  }
}

function statusTag(s: ProposalStatus, t: TFunction) {
  switch (s) {
    case "APPLIED":
      return (
        <Tag color="blue">{t("audit.report.status.applied", "Applied")}</Tag>
      );
    case "REJECTED":
      return <Tag>{t("audit.report.status.rejected", "Rejected")}</Tag>;
    case "DONE":
      return <Tag color="green">{t("audit.report.status.done", "Done")}</Tag>;
    case "OPEN":
      return null;
  }
}

/** One link per chat, however many of its lines were cited. Same tab. */
function Chats({ chats }: { chats: ReportItem["chats"] }) {
  const phones = [...new Set(chats.map((c) => c.phone))];
  if (phones.length === 0) return null;
  return (
    <Flex gap={SPACE.sm} wrap>
      {phones.map((phone) => (
        <Link key={phone} to={`/chat?phone=${encodeURIComponent(phone)}`}>
          {phone}
        </Link>
      ))}
    </Flex>
  );
}

function ProposalActions({ item }: { item: ReportItem }) {
  const { t } = useTranslation();
  const { message } = AntdApp.useApp();
  const decide = useDecideItem();
  const press = (what: ProposalDecision) =>
    decide.mutate(
      { id: item.id, what },
      { onError: (err) => void message.error(err.message) },
    );
  const busy = (what: ProposalDecision) =>
    decide.isPending && decide.variables?.what === what;
  // The reporter saw phone-shaped numbers only as [number]; an answer holding
  // the placeholder would be sent to a customer word for word. The server
  // refuses it too — this says why before anybody presses.
  const masked =
    item.proposalKind === "KB" &&
    [item.question, item.answer].some((s) => s?.includes("[number]"));
  if (item.status === "OPEN")
    return (
      <Flex gap={SPACE.sm} wrap align="center">
        <Button
          type="primary"
          size="small"
          loading={busy("apply")}
          disabled={decide.isPending || masked}
          onClick={() => press("apply")}
        >
          {t("audit.report.apply", "Apply")}
        </Button>
        <Button
          size="small"
          loading={busy("reject")}
          disabled={decide.isPending}
          onClick={() => press("reject")}
        >
          {t("audit.report.reject", "Reject")}
        </Button>
        {masked ? (
          <Typography.Text type="warning">
            {t(
              "audit.report.maskedNumber",
              "Holds [number] — write the real number in the Knowledge Base instead",
            )}
          </Typography.Text>
        ) : null}
      </Flex>
    );
  // A knowledge answer is in place the moment it is applied.
  if (item.status === "APPLIED" && item.proposalKind !== "KB")
    return (
      <div>
        <Button
          size="small"
          loading={busy("done")}
          onClick={() => press("done")}
        >
          {t("audit.report.done", "Mark done")}
        </Button>
      </div>
    );
  return null;
}

function Line({ item }: { item: ReportItem }) {
  const { t } = useTranslation();
  return (
    <Flex vertical gap={SPACE.xs} data-testid={`item-${item.id}`}>
      {item.kind === "PROPOSAL" ? (
        <Flex gap={SPACE.xs} align="center" wrap>
          {item.proposalKind ? (
            <Tag color="purple">{kindLabel(item.proposalKind, t)}</Tag>
          ) : null}
          {statusTag(item.status, t)}
          {item.recurred === null ? null : item.recurred ? (
            <Tag color="red">{t("audit.report.cameBack", "Came back")}</Tag>
          ) : (
            <Tag color="green">
              {t("audit.report.notBack", "Did not come back")}
            </Tag>
          )}
          {item.decidedBy && item.decidedAt ? (
            <Typography.Text type="secondary">
              {item.decidedBy} · {fmtDateTime(item.decidedAt)}
            </Typography.Text>
          ) : null}
        </Flex>
      ) : null}
      <div style={{ whiteSpace: "pre-wrap" }}>{item.text}</div>
      {item.proposalKind === "KB" ? (
        <Flex vertical gap={SPACE.xs}>
          <div>
            <Typography.Text type="secondary">
              {t("audit.report.question", "Question")}
            </Typography.Text>
            <div style={{ whiteSpace: "pre-wrap" }}>
              {item.question ?? fmtNone()}
            </div>
          </div>
          <div>
            <Typography.Text type="secondary">
              {t("audit.report.answer", "Answer")}
            </Typography.Text>
            <div style={{ whiteSpace: "pre-wrap" }}>
              {item.answer ?? fmtNone()}
            </div>
          </div>
        </Flex>
      ) : null}
      <Chats chats={item.chats} />
      {item.kind === "PROPOSAL" ? <ProposalActions item={item} /> : null}
    </Flex>
  );
}

function Section({
  name,
  title,
  summary,
  items,
}: {
  name: string;
  title: string;
  summary?: string;
  items: readonly ReportItem[];
}) {
  return (
    <Card title={title} size="small">
      <Flex vertical gap={SPACE.md} data-testid={`report-${name}`}>
        {summary ? (
          <div style={{ whiteSpace: "pre-wrap" }}>{summary}</div>
        ) : null}
        {items.map((i) => (
          <Line key={i.id} item={i} />
        ))}
        {!summary && items.length === 0 ? (
          <Typography.Text type="secondary">{fmtNone()}</Typography.Text>
        ) : null}
      </Flex>
    </Card>
  );
}

export function NightReport() {
  const { t } = useTranslation();
  const [picked, setPicked] = useState<string | null>(null);
  const report = useNightReport(picked);
  // The last report that loaded: a failed refetch, or a night that fails to
  // load, keeps it and the picker on screen under the error.
  const lastGood = useRef<NightReportData | undefined>(undefined);
  if (report.data) lastGood.current = report.data;
  const data = report.data ?? lastGood.current;
  const failed = report.isError ? (
    <Alert
      type="error"
      showIcon
      message={t("audit.report.failed", "The report could not be loaded")}
      description={report.error.message}
    />
  ) : null;
  if (!data) return failed ?? <Spin />;
  if (!data.runId || !data.startedAt)
    return (
      <Flex vertical gap={SPACE.md}>
        {failed}
        <Typography.Text type="secondary">
          {t("audit.report.none", "No nightly report yet.")}
        </Typography.Text>
      </Flex>
    );
  const of = (kind: ReportItem["kind"]) =>
    data.items.filter((i) => i.kind === kind);
  return (
    <Flex vertical gap={SPACE.md}>
      {failed}
      <Flex gap={SPACE.md} align="center" justify="space-between" wrap>
        <Typography.Title level={4} style={{ margin: 0 }}>
          {t("audit.report.nightOf", "Night of {{date}}", {
            date: fmtDate(data.startedAt),
          })}
        </Typography.Title>
        <Select
          aria-label={t("audit.report.pick", "Report")}
          style={{ width: 220 }}
          value={picked ?? data.runs[0]?.runId}
          onChange={setPicked}
          options={data.runs.map((r) => ({
            value: r.runId,
            label: fmtDateTime(r.startedAt),
          }))}
        />
      </Flex>
      <Section
        name="insights"
        title={t("audit.report.insights", "Insights")}
        summary={data.insights}
        items={of("INSIGHT")}
      />
      <Section
        name="good"
        title={t("audit.report.good", "Went well")}
        summary={data.wentWell}
        items={of("GOOD")}
      />
      <Section
        name="wrong"
        title={t("audit.report.wrong", "Went wrong")}
        summary={data.wentWrong}
        items={of("WRONG")}
      />
      <Section
        name="proposals"
        title={t("audit.report.proposals", "Proposed for tomorrow")}
        items={of("PROPOSAL")}
      />
    </Flex>
  );
}
