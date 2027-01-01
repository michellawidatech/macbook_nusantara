/**
 * The nightly report on /audit (2027-01-01): four sections, every line with
 * the chats behind it, and a proposal applied, rejected or marked done. A
 * flag the checker rejected is drawn muted and is not a fault.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { App as AntdApp } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { AuditPage } from "../src/routes/audit/AuditPage.js";
import { LocaleProvider } from "../src/i18n/LocaleProvider.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
beforeEach(() => localStorage.clear());

const item = (id: string, over: Record<string, unknown>) => ({
  id,
  kind: "PROPOSAL",
  proposalKind: null,
  text: id,
  question: null,
  answer: null,
  knowledgeId: null,
  status: "OPEN",
  decidedAt: null,
  decidedBy: null,
  recurred: null,
  chats: [],
  ...over,
});

const ITEMS = [
  item("i1", {
    kind: "INSIGHT",
    text: "Orang tanya cicilan",
    chats: [
      { phone: "628111000777", messageId: "m1" },
      { phone: "628111000777", messageId: "m2" },
    ],
  }),
  item("g1", { kind: "GOOD", text: "Alamat dijawab tepat" }),
  item("w1", { kind: "WRONG", text: "Harga salah" }),
  item("kb", {
    proposalKind: "KB",
    text: "Tambah jawaban cicilan",
    question: "Bisa cicilan?",
    answer: "Bisa lewat Shopee ya kak",
  }),
  item("rule", { proposalKind: "RULE", text: "Jangan tebak baterai" }),
  item("kbMasked", {
    proposalKind: "KB",
    text: "Tambah nomor rekening",
    question: "Rekening apa?",
    answer: "Transfer ke BCA [number] ya kak",
  }),
  item("pos", {
    proposalKind: "POS",
    text: "Harga Air M1 beda",
    status: "APPLIED",
    decidedBy: "Dina",
    recurred: true,
  }),
  item("old", {
    proposalKind: "RULE",
    text: "Sapa sekali saja",
    status: "DONE",
    recurred: false,
  }),
];

const REPORT = {
  runId: "r2",
  startedAt: "2027-01-01T12:00:00.000Z",
  model: "claude-haiku-4-5",
  insights: "Ringkasan hari ini",
  wentWell: "Balasan cepat",
  wentWrong: "Dua harga keliru",
  items: ITEMS,
  runs: [
    { runId: "r2", startedAt: "2027-01-01T12:00:00.000Z" },
    { runId: "r1", startedAt: "2026-12-31T12:00:00.000Z" },
  ],
};

const NO_REPORT = {
  runId: null,
  startedAt: null,
  model: null,
  insights: "",
  wentWell: "",
  wentWrong: "",
  items: [],
  runs: [],
};

const FLAG = {
  id: "f1",
  messageId: "m1",
  category: "MISSED_SALE",
  severity: "BAD",
  quote: "Air 2014, 2,3jt",
  suggestion: "Ask first.",
  checkVerdict: "REJECTED",
  checkReason: "The customer named the budget.",
  dismissedAt: null,
};

function serve(
  opts: { report?: object; refuse?: string; failReport?: RegExp } = {},
) {
  const posted: string[] = [];
  const asked: string[] = [];
  const report = structuredClone(opts.report ?? REPORT) as typeof REPORT;
  globalThis.fetch = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      asked.push(url);
      const reply = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        });
      const decide = /^\/api\/audit\/items\/(\w+)\/(apply|reject|done)$/.exec(
        url,
      );
      if (decide && init?.method === "POST") {
        posted.push(url);
        if (opts.refuse)
          return reply(
            { error: { code: "KONFLIK", message: opts.refuse } },
            409,
          );
        const found = report.items.find((i) => i.id === decide[1])!;
        found.status = {
          apply: "APPLIED",
          reject: "REJECTED",
          done: "DONE",
        }[decide[2] as "apply" | "reject" | "done"];
        return reply({ item: found });
      }
      if (url.startsWith("/api/audit/report")) {
        if (opts.failReport?.test(url))
          return reply(
            { error: { code: "KESALAHAN_SERVER", message: "Server sibuk" } },
            500,
          );
        return reply(report);
      }
      if (url.startsWith("/api/audit/replies"))
        return reply({
          replies: [
            {
              key: "k1",
              from: "628999",
              tester: false,
              at: "2027-01-01T07:00:05.000Z",
              customer: "mau cari macbook",
              reply: "Air 2014, 2,3jt",
              verdict: "GOOD",
              threadId: "t1",
              messageId: "m1",
              flags: [],
            },
          ],
        });
      if (url.startsWith("/api/audit/threads/"))
        return reply({
          thread: {
            id: "t1",
            from: "628999",
            reviewedFrom: "2027-01-01T07:00:00.000Z",
            reviewedTo: "2027-01-01T07:01:00.000Z",
          },
          lines: [
            {
              messageId: "m1",
              at: "2027-01-01T07:00:05.000Z",
              who: "bot",
              text: "Air 2014, 2,3jt",
            },
          ],
          flags: [FLAG],
        });
      if (url === "/api/audit/run") return reply({ pending: null });
      if (url === "/api/audit/model")
        return reply({ model: "m", defaultModel: "m", models: [] });
      return reply({ runs: [] });
    },
  ) as typeof globalThis.fetch;
  return { posted, asked };
}

function renderPage() {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <LocaleProvider>
        <AntdApp>
          <MemoryRouter initialEntries={["/audit"]}>
            <AuditPage />
          </MemoryRouter>
        </AntdApp>
      </LocaleProvider>
    </QueryClientProvider>,
  );
}

const section = (name: string) => within(screen.getByTestId(`report-${name}`));
const row = (id: string) => within(screen.getByTestId(`item-${id}`));

describe("the nightly report on /audit", () => {
  it("draws the four sections, each line with its chats", async () => {
    serve();
    renderPage();
    expect(await screen.findByText(/^Night of /)).toBeInTheDocument();
    for (const title of [
      "Insights",
      "Went well",
      "Went wrong",
      "Proposed for tomorrow",
    ])
      expect(screen.getByText(title)).toBeInTheDocument();
    expect(
      section("insights").getByText("Ringkasan hari ini"),
    ).toBeInTheDocument();
    expect(
      section("insights").getByText("Orang tanya cicilan"),
    ).toBeInTheDocument();
    expect(section("good").getByText("Balasan cepat")).toBeInTheDocument();
    expect(
      section("good").getByText("Alamat dijawab tepat"),
    ).toBeInTheDocument();
    expect(section("wrong").getByText("Dua harga keliru")).toBeInTheDocument();
    expect(section("wrong").getByText("Harga salah")).toBeInTheDocument();
    // One link per chat, however many of its lines the item cites.
    const links = row("i1").getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute("href", "/chat?phone=628111000777");
    expect(links[0]).not.toHaveAttribute("target");
    // A knowledge answer shows what it would write.
    expect(row("kb").getByText("Knowledge base")).toBeInTheDocument();
    expect(row("kb").getByText("Bisa cicilan?")).toBeInTheDocument();
    expect(row("kb").getByText("Bisa lewat Shopee ya kak")).toBeInTheDocument();
    expect(row("rule").getByText("Rule")).toBeInTheDocument();
    expect(row("pos").getByText("POS data")).toBeInTheDocument();
    expect(row("pos").getByText("Came back")).toBeInTheDocument();
    expect(row("old").getByText("Did not come back")).toBeInTheDocument();
  });

  it("applies a proposal, and the row then reads Applied", async () => {
    const { posted } = serve();
    renderPage();
    await screen.findByTestId("item-kb");
    fireEvent.click(row("kb").getByRole("button", { name: "Apply" }));
    expect(await row("kb").findByText("Applied")).toBeInTheDocument();
    expect(posted).toEqual(["/api/audit/items/kb/apply"]);
    expect(row("kb").queryByRole("button", { name: "Apply" })).toBeNull();
    // A knowledge answer is in place the moment it is applied.
    expect(row("kb").queryByRole("button", { name: "Mark done" })).toBeNull();
  });

  it("rejects one, and marks done only an applied rule or POS item", async () => {
    const { posted } = serve();
    renderPage();
    await screen.findByTestId("item-rule");
    expect(row("rule").queryByRole("button", { name: "Mark done" })).toBeNull();
    fireEvent.click(row("pos").getByRole("button", { name: "Mark done" }));
    expect(await row("pos").findByText("Done")).toBeInTheDocument();
    fireEvent.click(row("rule").getByRole("button", { name: "Reject" }));
    expect(await row("rule").findByText("Rejected")).toBeInTheDocument();
    expect(posted).toEqual([
      "/api/audit/items/pos/done",
      "/api/audit/items/rule/reject",
    ]);
  });

  it("shows the server's words when a proposal can no longer be decided", async () => {
    serve({ refuse: "Usulan ini tidak bisa diubah dari statusnya." });
    renderPage();
    await screen.findByTestId("item-kb");
    fireEvent.click(row("kb").getByRole("button", { name: "Apply" }));
    expect(
      await screen.findByText("Usulan ini tidak bisa diubah dari statusnya."),
    ).toBeInTheDocument();
  });

  it("reads another night from the picker", async () => {
    const { asked } = serve();
    renderPage();
    await screen.findByTestId("item-kb");
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "Report" }));
    const options = await waitFor(() => {
      const found = document.querySelectorAll(".ant-select-item-option");
      expect(found).toHaveLength(2);
      return found;
    });
    fireEvent.click(options[1]!);
    await waitFor(() => expect(asked).toContain("/api/audit/report?runId=r1"));
  });

  it("will not apply an answer holding [number], and says why", async () => {
    const { posted } = serve();
    renderPage();
    await screen.findByTestId("item-kbMasked");
    expect(
      row("kbMasked").getByRole("button", { name: "Apply" }),
    ).toBeDisabled();
    expect(
      row("kbMasked").getByText(
        "Holds [number] — write the real number in the Knowledge Base instead",
      ),
    ).toBeInTheDocument();
    expect(
      row("kbMasked").getByRole("button", { name: "Reject" }),
    ).toBeEnabled();
    // Any other answer is applied as before.
    expect(row("kb").getByRole("button", { name: "Apply" })).toBeEnabled();
    expect(row("kb").queryByText(/Holds \[number\]/)).toBeNull();
    expect(posted).toEqual([]);
  });

  it("keeps the last report and the picker under the error when a night fails to load", async () => {
    serve({ failReport: /runId=r1/ });
    renderPage();
    await screen.findByTestId("item-kb");
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "Report" }));
    const options = await waitFor(() => {
      const found = document.querySelectorAll(".ant-select-item-option");
      expect(found).toHaveLength(2);
      return found;
    });
    fireEvent.click(options[1]!);
    expect(
      await screen.findByText("The report could not be loaded"),
    ).toBeInTheDocument();
    expect(screen.getByText("Server sibuk")).toBeInTheDocument();
    expect(
      screen.getByRole("combobox", { name: "Report" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("item-kb")).toBeInTheDocument();
  });

  it("shows the error alone when no report has ever loaded", async () => {
    serve({ failReport: /^\/api\/audit\/report/ });
    renderPage();
    expect(
      await screen.findByText("The report could not be loaded"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Report" })).toBeNull();
    expect(screen.queryByText("Proposed for tomorrow")).toBeNull();
  });

  it("says so when no report has been written yet", async () => {
    serve({ report: NO_REPORT });
    renderPage();
    expect(
      await screen.findByText("No nightly report yet."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Proposed for tomorrow")).toBeNull();
  });

  it("draws a flag the checker rejected muted, with why, and not as a fault", async () => {
    serve({ report: NO_REPORT });
    renderPage();
    fireEvent.click(await screen.findByText("mau cari macbook"));
    const chat = await screen.findByTestId("audit-chat");
    expect(await screen.findByText("Checker disagreed")).toBeInTheDocument();
    expect(
      screen.getByText("The customer named the budget."),
    ).toBeInTheDocument();
    expect(chat.querySelector('[data-flagged="true"]')).toBeNull();
    expect(screen.getByTestId("audit-flag-f1").style.opacity).toBe("0.55");
  });
});
