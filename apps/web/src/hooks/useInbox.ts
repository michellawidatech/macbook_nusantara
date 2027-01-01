/**
 * Live inbox data for the Chat page.
 *
 * A customer messaging the shop is an event the staff did not cause, so there
 * is no click to hang a refetch off. Without polling, a message that arrived
 * while somebody had the page open would sit unread until they thought to
 * reload — which, from behind the counter, is indistinguishable from the
 * message never having arrived at all.
 *
 * Three details this hook exists to get right:
 *
 * - **Polling stops when the tab is hidden.** A shop laptop leaves this page
 *   open all day; a request every five seconds against a closed lid is pure
 *   noise in the log and on the battery. It refetches immediately on return,
 *   so coming back to the tab shows current data rather than five-second-old
 *   data.
 * - **A poll never clobbers a newer answer.** Every request carries an
 *   `AbortController` and results are dropped once the hook has moved on, so a
 *   slow response for the previous thread cannot overwrite the one now on
 *   screen.
 * - **A failed poll does not blank the screen.** The last good data stays
 *   rendered and the error is reported alongside it. An inbox that empties
 *   itself because one request timed out reads as "all the messages are gone".
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  CONVERSATION_PAGE,
  getConversation,
  listThreads,
  type InboxChannel,
  type InboxConversation,
  type InboxThread,
} from "../lib/inboxApi.js";
import { ApiRequestError } from "../lib/api.js";

/** Fast enough that a reply feels prompt, slow enough to be free. */
export const POLL_MS = 5_000;

export interface UseInboxResult {
  threads: InboxThread[];
  /** The server says an A/B test is running (the list's tabs follow it). */
  abRunning: boolean;
  conversation: InboxConversation | null;
  /** True only until the first response — a poll must not show a spinner. */
  loading: boolean;
  /** The last failure, cleared by the next success. */
  error: Error | null;
  /** Refetch now. Call after sending, so the reply appears without waiting. */
  refresh: () => void;
  /**
   * One page of older messages. The conversation is then polled at the larger
   * size, so a message arriving meanwhile cannot open a gap between the pages.
   */
  loadOlder: () => void;
  /** True from `loadOlder` until the longer conversation has arrived. */
  loadingOlder: boolean;
}

export function useInbox(
  activePhone: string | null | undefined,
  /** Which inbox's threads (2026-11-16). WhatsApp unless told otherwise. */
  channel: InboxChannel = "whatsapp",
): UseInboxResult {
  const [threads, setThreads] = useState<InboxThread[]>([]);
  const [abRunning, setAbRunning] = useState(false);
  const [conversation, setConversation] = useState<InboxConversation | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const [nonce, setNonce] = useState(0);
  // Another channel: the other inbox's threads must not linger under the
  // new switch while its list loads. Reset in the render it changed in.
  const [listedChannel, setListedChannel] = useState(channel);
  if (listedChannel !== channel) {
    setListedChannel(channel);
    setThreads([]);
    setLoading(true);
  }

  const refresh = useCallback(() => {
    setNonce((n) => n + 1);
  }, []);

  // Read inside the effect so changing threads does not restart the timer.
  const phoneRef = useRef(activePhone);
  phoneRef.current = activePhone;

  // How many of the newest messages to ask for: a page, plus one more for
  // every "load older". Another thread starts again at one page.
  const limitRef = useRef(CONVERSATION_PAGE);
  const [limitFor, setLimitFor] = useState(activePhone);
  const [loadingOlder, setLoadingOlder] = useState(false);
  if (limitFor !== activePhone) {
    setLimitFor(activePhone);
    limitRef.current = CONVERSATION_PAGE;
    setLoadingOlder(false);
  }
  const loadOlder = useCallback(() => {
    limitRef.current += CONVERSATION_PAGE;
    setLoadingOlder(true);
    setNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controllers = new Set<AbortController>();

    const load = async () => {
      const controller = new AbortController();
      controllers.add(controller);
      const phone = phoneRef.current;
      try {
        // Settled separately: a conversation that 404s — cleared, or deleted
        // by the owner (2026-10-27) — must not stop the list beside it from
        // updating, or the list keeps showing the thread that went.
        const [list, thread] = await Promise.allSettled([
          listThreads(channel, controller.signal),
          phone
            ? getConversation(phone, controller.signal, limitRef.current)
            : Promise.resolve(null),
        ]);
        if (cancelled || controller.signal.aborted) return;
        if (list.status === "fulfilled") {
          setThreads(list.value.threads);
          setAbRunning(list.value.abRunning === true);
        }
        // Only if the user has not switched threads while this was in flight.
        const gone =
          thread.status === "rejected" &&
          thread.reason instanceof ApiRequestError &&
          thread.reason.status === 404;
        if (phoneRef.current === phone) {
          if (thread.status === "fulfilled") setConversation(thread.value);
          else if (gone) setConversation(null);
          setLoadingOlder(false);
        }
        // A thread that is gone is not worth an error banner — the list
        // beside it is still correct.
        const failed =
          list.status === "rejected"
            ? list.reason
            : thread.status === "rejected" && !gone
              ? thread.reason
              : null;
        setError(
          failed === null
            ? null
            : failed instanceof Error
              ? failed
              : new Error(String(failed)),
        );
      } catch (err) {
        if (cancelled || controller.signal.aborted) return;
        setError(err instanceof Error ? err : new Error(String(err)));
      } finally {
        controllers.delete(controller);
        if (!cancelled) setLoading(false);
      }
    };

    const schedule = () => {
      timer = setTimeout(async () => {
        // `document.hidden` is checked at fire time rather than subscribed to,
        // so a tab hidden mid-interval simply skips its turn.
        if (!document.hidden) await load();
        if (!cancelled) schedule();
      }, POLL_MS);
    };

    void load();
    schedule();

    // Coming back to the tab should show current data, not wait out the timer.
    const onVisible = () => {
      if (!document.hidden && !cancelled) void load();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
      for (const c of controllers) c.abort();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [activePhone, channel, nonce]);

  return {
    threads,
    abRunning,
    conversation,
    loading,
    error,
    refresh,
    loadOlder,
    loadingOlder,
  };
}
