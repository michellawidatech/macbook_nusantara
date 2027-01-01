/**
 * The four switches on /chat — Stock, Price, Reservations, Photos — read out
 * of `AppSetting` (owner ask 2026-09-29).
 *
 * They were one environment variable, `AGENT_CAPABILITIES`, which meant a
 * deploy or a shell on the Mac mini to change what the bot may say. They are
 * rows now, pressed by a person on the Chat page and read by the worker at
 * the start of every pass, so a switch takes effect on the next message. The
 * variable is still read, as the answer for a switch nobody has pressed.
 */
import type { PrismaClient } from "@nusantara/db";
import {
  CAPABILITY_SETTING_KEYS,
  capabilitiesFromSettings,
  type AgentCapabilities,
} from "./policy.js";

export async function loadCapabilities(
  db: PrismaClient,
  fallback: AgentCapabilities,
): Promise<AgentCapabilities> {
  const rows = await db.appSetting.findMany({
    where: { key: { in: Object.values(CAPABILITY_SETTING_KEYS) } },
    select: { key: true, value: true },
  });
  return capabilitiesFromSettings(rows, fallback);
}

/**
 * The Instagram switch on Chatbot → Settings (owner, 2026-12-01: *"turn off
 * the chatbot for IG"*). One row, `"false"` or `"true"`; no row is on, which
 * is how the bot answered Instagram from the day the DMs arrived.
 *
 * Off, the worker drafts nothing for an `ig:` thread, sends it no holding
 * line and no lead nudge — the DMs still come in and staff answer them on
 * /chat. WhatsApp is untouched. The per-chat `WaThreadMemory.autoReply` is a
 * different switch: one customer, staff-owned.
 */
export const INSTAGRAM_BOT_KEY = "chatbot.instagram";

/** An Instagram DM thread — the poller and the webhook key them `ig:<id>`. */
export const isInstagramThread = (from: string): boolean =>
  from.startsWith("ig:");

export async function loadInstagramBot(db: PrismaClient): Promise<boolean> {
  const row = await db.appSetting.findUnique({
    where: { key: INSTAGRAM_BOT_KEY },
    select: { value: true },
  });
  return row?.value.trim().toLowerCase() !== "false";
}
