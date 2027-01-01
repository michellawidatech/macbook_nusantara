/**
 * Who answers a chat now — the bot or a person (owner, 2026-12-28: *"make sure
 * we separate handled by human and the chatbot so human knows which one they
 * should answer"*). The server decides (`chatHandler`, packages/domain); this
 * draws it: a gold "Staff" tag saying why, or a green "Bot".
 *
 * ⚠️ The reason copy is a literal `t()` per case, not a table — the i18n test
 * finds copy by reading the source.
 */
import { Tag, Tooltip } from "antd";
import { RobotOutlined, UserOutlined } from "@ant-design/icons";
import { useTranslation } from "react-i18next";
import type { ChatHandler, StaffReason } from "@nusantara/domain";

export function handlerReasonLabel(
  t: (k: string, d: string) => string,
  reason: StaffReason | null | undefined,
): string {
  switch (reason) {
    case "AB_STAFF":
      return t("chat.handler.abStaff", "A/B test: this chat is the staff's");
    case "BOT_OFF":
      return t("chat.handler.botOff", "The bot is switched off for this chat");
    case "INSTAGRAM_OFF":
      return t("chat.handler.instagramOff", "The Instagram bot is off");
    case "HUMAN_WINDOW":
      return t(
        "chat.handler.humanWindow",
        "Instagram after 24 hours: only a person may reply",
      );
    case "HANDED_OVER":
      return t("chat.handler.handedOver", "The bot handed it to a person");
    case "LIMIT":
      return t(
        "chat.handler.limit",
        "The bot has sent its replies for this conversation",
      );
    case "TASK":
      return t("chat.handler.task", "An open task needs a person");
    case "STAFF_ACTIVE":
      return t("chat.handler.staffActive", "A colleague is replying");
    default:
      return t("chat.handler.bot", "The bot answers this chat");
  }
}

export function HandlerTag({
  handler,
  reason,
}: {
  handler: ChatHandler | undefined;
  reason: StaffReason | null | undefined;
}) {
  const { t } = useTranslation();
  const staff = handler === "STAFF";
  return (
    <Tooltip title={handlerReasonLabel(t, staff ? reason : null)}>
      <Tag
        color={staff ? "gold" : "green"}
        icon={staff ? <UserOutlined /> : <RobotOutlined />}
        data-handler={staff ? "STAFF" : "BOT"}
        style={{ marginInlineEnd: 0 }}
      >
        {staff
          ? t("chat.handler.staffTag", "Staff")
          : t("chat.handler.botTag", "Bot")}
      </Tag>
    </Tooltip>
  );
}

/** A bot-group chat that needs a person stays under Bot, marked (2027-01-01). */
export function NeedsStaffTag() {
  const { t } = useTranslation();
  return (
    <Tag color="error" style={{ marginInlineEnd: 0 }}>
      {t("chat.needsStaff", "Needs staff")}
    </Tag>
  );
}
