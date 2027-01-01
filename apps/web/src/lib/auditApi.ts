/**
 * The chatbot audit, typed — `/api/audit` (apps/api/src/routes/audit.ts),
 * Widatech only on the server whatever the screen does (2026-11-18).
 * Server data in TanStack Query, like `activityApi`: the store carries none
 * of it.
 */
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { api } from "./api.js";

export type ReviewCategory =
  | "WRONG_FACT"
  | "UNANSWERED"
  | "HANDOVER"
  | "RULE_BROKEN"
  | "TONE"
  | "MISSED_SALE"
  | "OTHER";
export type ReviewSeverity = "BAD" | "IMPROVE" | "GOOD";
/** The second model's answer on a flag. Null (not checked) counts as yes. */
export type CheckVerdict = "CONFIRMED" | "REJECTED";
export type ReviewRunStatus = "RUNNING" | "DONE" | "STOPPED" | "FAILED";

export const REVIEW_CATEGORIES: readonly ReviewCategory[] = [
  "WRONG_FACT",
  "UNANSWERED",
  "HANDOVER",
  "RULE_BROKEN",
  "TONE",
  "MISSED_SALE",
  "OTHER",
];

export interface ReviewRun {
  readonly id: string;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly model: string;
  readonly status: ReviewRunStatus;
  readonly reason: string | null;
  readonly chats: number;
  readonly flags: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** US dollars × 1 000 000, as a string. */
  readonly costMicros: string;
  /** Flags by category and by severity (`BAD`, `IMPROVE`). */
  readonly byCategory: Partial<Record<ReviewCategory | ReviewSeverity, number>>;
  readonly chatsWithBad: number;
}

export interface ReviewFlag {
  readonly id: string;
  readonly threadId: string;
  readonly from: string;
  readonly tester: boolean;
  readonly messageId: string | null;
  readonly category: ReviewCategory;
  readonly severity: ReviewSeverity;
  readonly quote: string;
  readonly suggestion: string;
  readonly checkVerdict: CheckVerdict | null;
  readonly checkReason: string | null;
  readonly createdAt: string;
  readonly dismissedAt: string | null;
  readonly dismissedBy: string | null;
}

export interface ReviewThread {
  readonly thread: {
    readonly id: string;
    readonly from: string;
    readonly reviewedFrom: string;
    readonly reviewedTo: string;
  };
  readonly lines: ReadonlyArray<{
    readonly messageId: string;
    readonly at: string;
    readonly who: "customer" | "bot" | "staff";
    readonly text: string;
  }>;
  readonly flags: ReadonlyArray<{
    readonly id: string;
    readonly messageId: string | null;
    readonly category: ReviewCategory;
    readonly severity: ReviewSeverity;
    readonly quote: string;
    readonly suggestion: string;
    readonly checkVerdict: CheckVerdict | null;
    readonly checkReason: string | null;
    readonly dismissedAt: string | null;
  }>;
}

/** A reply's verdict (owner, 2026-12-02). PENDING: the review has not read it. */
export type ReplyVerdict = "GOOD" | "IMPROVE" | "BAD" | "PENDING";

/** One reply the bot sent, the customer's words it answered, and the verdict. */
export interface ReviewReply {
  readonly key: string;
  readonly from: string;
  readonly tester: boolean;
  readonly at: string;
  readonly customer: string;
  readonly reply: string;
  readonly verdict: ReplyVerdict;
  /** The review window it was read in — opens the chat. */
  readonly threadId: string | null;
  readonly messageId: string;
  readonly flags: ReadonlyArray<{
    readonly id: string;
    readonly category: ReviewCategory;
    readonly severity: ReviewSeverity;
    readonly quote: string;
    readonly suggestion: string;
  }>;
}

export function useReviewReplies(days: number) {
  return useQuery({
    queryKey: ["audit", "replies", days],
    queryFn: () =>
      api<{ replies: ReviewReply[] }>(`/api/audit/replies?days=${days}`),
  });
}

/** The dashboard reads the newest flags at most; the table filters them. */
export const FLAG_PAGE = 500;

export function useReviewRuns() {
  return useQuery({
    queryKey: ["audit", "runs"],
    queryFn: () => api<{ runs: ReviewRun[] }>("/api/audit/runs"),
  });
}

export function useReviewFlags() {
  return useQuery({
    queryKey: ["audit", "flags"],
    queryFn: () =>
      api<{ flags: ReviewFlag[]; nextCursor: string | null }>(
        `/api/audit/flags?limit=${FLAG_PAGE}`,
      ),
  });
}

export function useReviewThread(id: string | null) {
  return useQuery({
    queryKey: ["audit", "thread", id],
    queryFn: () => api<ReviewThread>(`/api/audit/threads/${id ?? ""}`),
    enabled: id !== null,
  });
}

export function useDismissFlag() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, dismiss }: { id: string; dismiss: boolean }) =>
      api<{ flag: { id: string; dismissedAt: string | null } }>(
        `/api/audit/flags/${id}/${dismiss ? "dismiss" : "undismiss"}`,
        { method: "POST" },
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["audit"] }),
  });
}

/** A model the reviewer can run on (packages/agent reviewModel.ts). */
export interface ReviewModelOption {
  readonly id: string;
  readonly label: string;
  readonly worksWithSetupToken: boolean;
  readonly takesEffort: boolean;
}

export interface ReviewModelSetting {
  readonly model: string;
  readonly defaultModel: string;
  readonly models: readonly ReviewModelOption[];
}

export function useReviewModel() {
  return useQuery({
    queryKey: ["audit", "model"],
    queryFn: () => api<ReviewModelSetting>("/api/audit/model"),
  });
}

export function useSetReviewModel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (model: string) =>
      api<ReviewModelSetting>("/api/audit/model", {
        method: "PUT",
        body: { model },
      }),
    onSuccess: (data) => qc.setQueryData(["audit", "model"], data),
  });
}

/** How good the bot was over a period (`GET /api/audit/score`). */
export interface ReviewScore {
  readonly days: number;
  readonly chats: number;
  readonly good: number;
  readonly couldBeBetter: number;
  readonly bad: number;
  readonly botReplies: number;
  readonly flaggedReplies: number;
  readonly byCategory: readonly {
    readonly category: ReviewCategory;
    readonly flags: number;
    readonly bad: number;
    readonly chats: number;
  }[];
}

export function useReviewScore(days: number) {
  return useQuery({
    queryKey: ["audit", "score", days],
    queryFn: () => api<ReviewScore>(`/api/audit/score?days=${days}`),
  });
}

/** A "run the review now" still waiting for the worker to answer it. */
export interface ReviewRunRequest {
  readonly pending: { readonly days: number; readonly at: string } | null;
}

/** Polls while a request waits, so the page sees the run land. */
export function useReviewRunRequest() {
  return useQuery({
    queryKey: ["audit", "run"],
    queryFn: () => api<ReviewRunRequest>("/api/audit/run"),
    refetchInterval: (q) => (q.state.data?.pending ? 15_000 : false),
  });
}

export function useRequestReviewRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (days: number) =>
      api<ReviewRunRequest>("/api/audit/run", {
        method: "POST",
        body: { days },
      }),
    onSuccess: (data) => qc.setQueryData(["audit", "run"], data),
  });
}

export type ReportItemKind = "INSIGHT" | "GOOD" | "WRONG" | "PROPOSAL";
export type ProposalKind = "KB" | "RULE" | "POS";
export type ProposalStatus = "OPEN" | "APPLIED" | "REJECTED" | "DONE";
export type ProposalDecision = "apply" | "reject" | "done";

/** One line of a night's report, and the chats it was read from. */
export interface ReportItem {
  readonly id: string;
  readonly kind: ReportItemKind;
  readonly proposalKind: ProposalKind | null;
  readonly text: string;
  readonly question: string | null;
  readonly answer: string | null;
  readonly knowledgeId: string | null;
  readonly status: ProposalStatus;
  readonly decidedAt: string | null;
  readonly decidedBy: string | null;
  /** Whether the next night saw it again; null until one has looked. */
  readonly recurred: boolean | null;
  readonly chats: readonly {
    readonly phone: string;
    readonly messageId: string | null;
  }[];
}

/** `GET /api/audit/report`. `runId` is null when no report exists yet. */
export interface NightReport {
  readonly runId: string | null;
  readonly startedAt: string | null;
  readonly model: string | null;
  readonly insights: string;
  readonly wentWell: string;
  readonly wentWrong: string;
  readonly items: readonly ReportItem[];
  readonly runs: readonly {
    readonly runId: string;
    readonly startedAt: string;
  }[];
}

/** One night's report; the latest when `runId` is null. */
export function useNightReport(runId: string | null) {
  return useQuery({
    queryKey: ["audit", "report", runId ?? "latest"],
    queryFn: () =>
      api<NightReport>(
        runId
          ? `/api/audit/report?runId=${encodeURIComponent(runId)}`
          : "/api/audit/report",
      ),
    placeholderData: keepPreviousData,
  });
}

/** Apply, reject or mark done. A 409 means somebody got there first. */
export function useDecideItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, what }: { id: string; what: ProposalDecision }) =>
      api<{ item: ReportItem }>(`/api/audit/items/${id}/${what}`, {
        method: "POST",
      }),
    // Either way the row may have moved: read it again.
    onSettled: () => qc.invalidateQueries({ queryKey: ["audit", "report"] }),
  });
}

/** Dollars, from micros, for a figure nobody adds up. */
export function dollars(micros: string): string {
  const n = Number(micros) / 1_000_000;
  return `US$${n.toFixed(n < 1 ? 3 : 2)}`;
}
