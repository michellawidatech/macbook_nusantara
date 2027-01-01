/**
 * Recent chats — the left column of /chat (owner ask 2026-10-15).
 *
 * Two lines per thread and nothing that wraps: the name, cut with an ellipsis
 * to the column (the old list squashed a long name into four lines), and the
 * number under it with the thread's markers as ICONS — a red fire for a lead,
 * a blue calendar for an open reservation, an orange person for a hand-over —
 * and the unread count on the right. Ten to twenty-five customers at once is
 * a list somebody scans, not one they read.
 *
 * A chat waiting for a person carries what it waits FOR as a coloured tag,
 * and a row of chips above the list filters by it, "All" first (owner,
 * 2026-11-16: *"categorize chats waiting for a person so staff know which
 * to answer"*) — lib/chatCategory.ts is the reading.
 *
 * An Instagram thread (2026-11-16) is called by its @username and its second
 * line says Instagram: its key (`ig:<IGSID>`) is an address, not a number
 * anybody could ring, and is never shown as one.
 *
 * The search box above the list (owner, 2026-12-03) narrows it by account
 * name, telephone number or Instagram @username — `threadMatches`.
 */
import { useState } from "react";
import {
  Badge,
  Empty,
  Flex,
  Segmented,
  Skeleton,
  Tag,
  Tooltip,
  Typography,
  theme,
} from "antd";
import {
  CalendarFilled,
  FireFilled,
  InstagramOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { useTranslation } from "react-i18next";
import { realName, type ChatArm } from "@nusantara/domain";
import { fmtDateTime } from "../../lib/format.js";
import {
  isInstagramKey,
  type InboxChannel,
  type InboxThread,
} from "../../lib/inboxApi.js";
import {
  CATEGORY_ORDER,
  categoryColor,
  categoryCounts,
  categoryLabel,
  threadCategories,
  type ChatCategory,
} from "../../lib/chatCategory.js";
import { CategoryTag } from "./CategoryTag.js";
import { HandlerTag, NeedsStaffTag } from "./HandlerTag.js";
import {
  draftKey,
  usePersistentState,
} from "../../hooks/usePersistentState.js";

/**
 * The list's two tabs (2027-01-01): the chats staff answer and the bot's.
 * Kept on this device; staff open on their own.
 */
export type HandlerView = "STAFF" | "BOT";
const parseView = (v: unknown): HandlerView | undefined =>
  v === "STAFF" || v === "BOT" ? v : undefined;

/**
 * Which tab a chat is under. While an A/B test runs its group decides, so a
 * bot-group chat that needs a person stays under Bot; else who answers now.
 */
export function threadTab(
  t: { arm: ChatArm | null; handler: "BOT" | "STAFF" },
  testOn: boolean,
): HandlerView {
  if (testOn) return t.arm === "BOT" ? "BOT" : "STAFF";
  return t.handler;
}

/**
 * What the list calls a thread: the best name the server has, else the number.
 * An Instagram thread is its `@username`, else a name, else `igFallback`
 * ("Instagram user") — never its `ig:` key.
 */
export function threadName(
  t: Pick<InboxThread, "displayName" | "name" | "phone"> & {
    username?: string | null;
  },
  igFallback = "Instagram",
) {
  if (isInstagramKey(t.phone)) {
    const handle = t.username?.trim().replace(/^@/, "");
    if (handle) return `@${handle}`;
    return realName(t.displayName) ?? realName(t.name) ?? igFallback;
  }
  // Never a placeholder like "unknown" (2026-10-27): the number instead.
  return realName(t.displayName) ?? realName(t.name) ?? t.phone;
}

/** Digits only, a leading `0` or a bare `8…` read as Indonesia's `62`. */
function phoneDigits(s: string): string {
  const d = s.replace(/\D/g, "");
  if (d.startsWith("0")) return `62${d.slice(1)}`;
  if (d.startsWith("8")) return `62${d}`;
  return d;
}

/**
 * Does this thread answer the search box (owner, 2026-12-03)? Any of its
 * names — the shop's, the one they told the bot, Meta's, the Instagram
 * @username — contains the words typed, or its number contains the digits
 * typed however they were spelt (`0812…`, `+62 812…`, `812…`). An `ig:` key
 * is never matched as a number. Empty matches everything.
 */
export function threadMatches(
  t: Pick<InboxThread, "displayName" | "name" | "phone"> & {
    username?: string | null;
  },
  query: string,
): boolean {
  const q = query.trim().toLowerCase().replace(/^@/, "");
  if (q === "") return true;
  const names = [t.displayName, t.name, t.username]
    .filter((n): n is string => typeof n === "string")
    .map((n) => n.toLowerCase());
  if (names.some((n) => n.includes(q))) return true;
  if (isInstagramKey(t.phone)) return false;
  const digits = q.replace(/\D/g, "");
  // A name with a digit or two in it is not a phone search.
  if (digits.length < 3 || digits.length < q.replace(/[\s+()-]/g, "").length)
    return false;
  const phone = t.phone.replace(/\D/g, "");
  return phone.includes(digits) || phone.includes(phoneDigits(digits));
}

/**
 * The line under an Instagram thread's name: the person's name when the
 * @username is the headline, else just the channel.
 */
function instagramSubline(
  c: Pick<InboxThread, "displayName" | "name"> & { username?: string | null },
): string | null {
  if (!c.username?.trim()) return null;
  return realName(c.displayName) ?? realName(c.name);
}

export interface ThreadListProps {
  threads: InboxThread[];
  active: string | null;
  loading: boolean;
  onPick: (phone: string) => void;
  /** Which inbox this is — only the empty-list sentence differs. */
  channel?: InboxChannel;
  /** The search box's text (2026-12-03); empty shows every chat. */
  query?: string;
  /**
   * The server says an A/B test is running: the tabs follow each chat's
   * group. Told, not guessed from whether a listed chat has an arm.
   */
  abRunning?: boolean;
}

export function ThreadList({
  threads,
  active,
  loading,
  onPick,
  channel = "whatsapp",
  query = "",
  abRunning = false,
}: ThreadListProps) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<ChatCategory | null>(null);
  const [view, setView] = usePersistentState<HandlerView>(
    draftKey("chat.handlerView"),
    "STAFF",
    parseView,
  );
  const {
    token: {
      colorPrimaryBg,
      colorBorderSecondary,
      colorError,
      colorInfo,
      colorWarning,
    },
  } = theme.useToken();

  if (loading)
    return (
      <div style={{ padding: 16 }}>
        <Skeleton active paragraph={{ rows: 4 }} />
      </div>
    );
  if (threads.length === 0)
    return (
      <Empty
        style={{ padding: 24 }}
        description={
          channel === "instagram"
            ? t(
                "chat.ig.noChatsYet",
                "No Instagram chats yet. Any DM a customer sends the shop's Instagram shows up here.",
              )
            : t(
                "chat.noChatsYetAnythingA",
                "No chats yet. Anything a customer sends on WhatsApp shows up here.",
              )
        }
      />
    );

  const searching = query.trim() !== "";
  const matched = searching
    ? threads.filter((c) => threadMatches(c, query))
    : threads;
  const testOn = abRunning;
  // A chat the server did not classify is a person's to look at.
  const tabOf = (c: InboxThread) =>
    threadTab(
      { arm: c.arm ?? null, handler: c.handler === "BOT" ? "BOT" : "STAFF" },
      testOn,
    );
  const staffChats = matched.filter((c) => tabOf(c) === "STAFF");
  const botChats = matched.filter((c) => tabOf(c) === "BOT");
  const staffWaiting = staffChats.filter((c) => c.needsReply).length;
  const botNeeds = botChats.filter((c) => c.needsStaff).length;
  const found = view === "STAFF" ? staffChats : botChats;
  const counts = categoryCounts(found);
  // A chosen category stays offered while it is chosen, even emptied by a
  // refresh, or there would be no chip to press to undo it.
  const chips = CATEGORY_ORDER.filter(
    (c) => (counts.get(c) ?? 0) > 0 || c === filter,
  );
  const shown = filter
    ? found.filter((c) => threadCategories(c).includes(filter))
    : found;

  return (
    <nav aria-label={t("chat.recentChats", "Recent chats")}>
      <div
        style={{
          padding: "8px 14px",
          borderBottom: `1px solid ${colorBorderSecondary}`,
        }}
      >
        <Segmented<HandlerView>
          block
          size="small"
          value={view}
          onChange={setView}
          aria-label={t("chat.handler.view", "Who answers")}
          options={[
            {
              value: "STAFF",
              label: (
                <span data-view="STAFF">
                  {t("chat.tab.staff", "Staff ({{n}})", {
                    n: staffChats.length,
                  })}
                  {staffWaiting > 0 && (
                    <Badge
                      count={staffWaiting}
                      size="small"
                      style={{ marginInlineStart: 4 }}
                    />
                  )}
                </span>
              ),
            },
            {
              value: "BOT",
              label: (
                <span data-view="BOT">
                  {botNeeds > 0
                    ? t("chat.tab.botNeeds", "Bot ({{n}} · {{k}} need staff)", {
                        n: botChats.length,
                        k: botNeeds,
                      })
                    : t("chat.tab.bot", "Bot ({{n}})", { n: botChats.length })}
                </span>
              ),
            },
          ]}
        />
      </div>
      {chips.length > 0 && (
        <Flex
          wrap
          gap={6}
          role="group"
          aria-label={t("chat.category.filter", "Filter chats by category")}
          style={{
            padding: "8px 14px",
            borderBottom: `1px solid ${colorBorderSecondary}`,
          }}
        >
          <Tag.CheckableTag
            checked={filter === null}
            onChange={() => setFilter(null)}
            data-filter="all"
          >
            {t("chat.category.all", "All")} ({found.length})
          </Tag.CheckableTag>
          {chips.map((c) => (
            <Tag.CheckableTag
              key={c}
              checked={filter === c}
              onChange={() => setFilter(filter === c ? null : c)}
              data-filter={c}
            >
              <Badge color={categoryColor(c) ?? "default"} />{" "}
              {categoryLabel(t, c)} ({counts.get(c) ?? 0})
            </Tag.CheckableTag>
          ))}
        </Flex>
      )}
      {shown.length === 0 && (
        <Empty
          style={{ padding: 24 }}
          description={
            searching && found.length === 0
              ? t("chat.search.none", "No chat matches that name or number.")
              : view === "STAFF" && found.length === 0
                ? t(
                    "chat.handler.noneForStaff",
                    "No chat needs a person right now — the bot has the rest.",
                  )
                : view === "BOT" && found.length === 0
                  ? t(
                      "chat.handler.noneForBot",
                      "The bot is answering no chat right now.",
                    )
                  : t(
                      "chat.category.noneInFilter",
                      "No chats in this category.",
                    )
          }
        />
      )}
      {shown.map((c) => {
        const name = threadName(c, t("chat.ig.unnamed", "Instagram user"));
        const instagram = isInstagramKey(c.phone);
        const categories = threadCategories(c);
        const tags = c.tags ?? {
          lead: false,
          reservation: false,
          escalation: false,
        };
        const unread = c.unread ?? 0;
        return (
          <button
            key={c.phone}
            type="button"
            className="chat-thread-row"
            aria-current={c.phone === active ? "true" : undefined}
            aria-label={name}
            data-phone={c.phone}
            onClick={() => onPick(c.phone)}
            style={{
              display: "block",
              width: "100%",
              textAlign: "start",
              border: 0,
              borderBottom: `1px solid ${colorBorderSecondary}`,
              padding: "10px 14px",
              cursor: "pointer",
              font: "inherit",
              color: "inherit",
              background: c.phone === active ? colorPrimaryBg : "transparent",
            }}
          >
            <Flex align="center" gap={8} style={{ minWidth: 0 }}>
              <Typography.Text
                strong={unread > 0}
                ellipsis
                style={{ flex: 1, minWidth: 0 }}
              >
                {name}
              </Typography.Text>
              <Typography.Text
                type="secondary"
                style={{ fontSize: 12, flexShrink: 0 }}
              >
                {fmtDateTime(c.lastAt)}
              </Typography.Text>
            </Flex>
            <Flex align="center" gap={8} style={{ minWidth: 0 }}>
              <Typography.Text
                type="secondary"
                ellipsis
                style={{ fontSize: 12, minWidth: 0 }}
              >
                {instagram ? (
                  <>
                    <InstagramOutlined />{" "}
                    {instagramSubline(c) ?? t("chat.ig.channel", "Instagram")}
                  </>
                ) : (
                  c.phone
                )}
              </Typography.Text>
              <Flex gap={6} align="center" style={{ flexShrink: 0 }}>
                {tags.lead && (
                  <Tooltip title={t("chat.tagLead", "Lead")}>
                    <FireFilled
                      aria-label={t("chat.tagLead", "Lead")}
                      style={{ color: colorError }}
                    />
                  </Tooltip>
                )}
                {tags.reservation && (
                  <Tooltip
                    title={t("chat.tagReservation", "Has a reservation")}
                  >
                    <CalendarFilled
                      aria-label={t("chat.tagReservation", "Has a reservation")}
                      style={{ color: colorInfo }}
                    />
                  </Tooltip>
                )}
                {tags.escalation && (
                  <Tooltip title={t("chat.tagEscalation", "Needs a person")}>
                    <UserOutlined
                      aria-label={t("chat.tagEscalation", "Needs a person")}
                      style={{ color: colorWarning }}
                    />
                  </Tooltip>
                )}
              </Flex>
              {unread > 0 && (
                <span
                  aria-label={t("chat.unreadN", "{{n}} unread", { n: unread })}
                  style={{ marginInlineStart: "auto", flexShrink: 0 }}
                >
                  <Badge count={unread} />
                </span>
              )}
            </Flex>
            <Flex wrap gap={4} style={{ marginTop: 4 }}>
              <HandlerTag handler={c.handler} reason={c.handlerReason} />
              {c.needsStaff && tabOf(c) === "BOT" && <NeedsStaffTag />}
              {categories.map((cat) => (
                <CategoryTag key={cat} category={cat} />
              ))}
            </Flex>
          </button>
        );
      })}
    </nav>
  );
}
