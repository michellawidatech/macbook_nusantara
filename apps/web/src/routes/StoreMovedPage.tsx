import { Button, Card, Flex, Typography } from "antd";
import { ReloadOutlined } from "@ant-design/icons";
import { useTranslation } from "react-i18next";
import { BrandMark } from "../components/BrandMark.js";
import { SPACE } from "../theme/tokens";

/**
 * This tab was loaded for one store and the session has since moved to the
 * other (2026-12-04) — a switch in another tab. Shown INSTEAD of the app: the
 * API refuses this tab's saves (409 TOKO_BERUBAH) so nothing lands in the
 * wrong store's books, and a reload is the one way on. Unsaved drafts are kept
 * per store and are there again when this store is opened.
 */
export function StoreMovedPage() {
  const { t } = useTranslation();
  return (
    <Flex
      align="center"
      justify="center"
      style={{ minHeight: "100vh", padding: SPACE.md }}
    >
      <Card style={{ width: "100%", maxWidth: 420 }}>
        <Flex vertical gap={SPACE.md}>
          <Flex align="center" gap={SPACE.sm}>
            <BrandMark size={32} />
            <Typography.Title level={4} style={{ margin: 0 }}>
              {t("store.moved.title", "This tab is on the other store")}
            </Typography.Title>
          </Flex>
          <Typography.Paragraph style={{ margin: 0 }}>
            {t(
              "store.moved.body",
              "You switched store in another tab. Reload to carry on in the store you are in now — nothing from this tab has been saved to the wrong store.",
            )}
          </Typography.Paragraph>
          <Button
            type="primary"
            icon={<ReloadOutlined />}
            onClick={() => window.location.reload()}
          >
            {t("store.moved.reload", "Reload")}
          </Button>
        </Flex>
      </Card>
    </Flex>
  );
}
