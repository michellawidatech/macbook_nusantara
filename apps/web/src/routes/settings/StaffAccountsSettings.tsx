/**
 * Settings → Staff accounts — the owner's screen (owner ask 2026-09-18:
 * "Ersen can manage all the password account").
 *
 * Who can sign in, as what, and a way back in for anybody who forgot their
 * password. Everything here is enforced again by `/api/staff`, owner-only per
 * endpoint; this tab not being drawn for a cashier is a courtesy.
 *
 * The owner never sees or types anybody's password. A new account and a reset
 * both put the person on the shop's initial password, and the API makes them
 * choose their own at the next sign-in — so the one secret the owner is told is
 * the one that stops working the moment it is used.
 *
 * Nothing is deleted: an account is named by every sale and every stock
 * movement its owner made. Switching it off ends its sessions at once.
 */
import { useState } from "react";
import {
  App,
  Button,
  Card,
  Flex,
  Form,
  Input,
  Modal,
  Select,
  Switch,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import { KeyOutlined, PlusOutlined, UserAddOutlined } from "@ant-design/icons";
import { useTranslation } from "react-i18next";
import {
  APPROVAL_ADMIN_USERNAME,
  INITIAL_PASSWORD,
  USERNAME_PATTERN,
  usernameFor,
} from "@nusantara/domain";
import { DataTable } from "../../components/DataTable";
import { ApiRequestError } from "../../lib/api.js";
import { fmtDateTime } from "../../lib/format.js";
import { sessionKey, type Staff } from "../../lib/session.js";
import { useQueryClient } from "@tanstack/react-query";
import {
  useCreateAccount,
  useResetPassword,
  useStaffAccounts,
  useUpdateAccount,
  type StaffAccount,
} from "../../lib/staffApi.js";
import { SPACE } from "../../theme/tokens";

interface CreateValues {
  name: string;
  username: string;
  role: "OWNER" | "STAFF";
  canViewFinance: boolean;
  /** A `StoreChoice` key; only offered to an account that may manage stores. */
  store?: string;
}

/**
 * Which store(s) an account belongs to, as one choice (2026-12-04): one
 * store, or both with a home. `key` is what the Select holds.
 */
interface StoreChoice {
  readonly key: string;
  readonly label: string;
  readonly homeStore: string;
  readonly stores: string[];
}

function storeChoices(
  stores: readonly { key: string; name: string }[],
  bothLabel: (home: string) => string,
): StoreChoice[] {
  const one = stores.map((s) => ({
    key: s.key,
    label: s.name,
    homeStore: s.key,
    stores: [s.key],
  }));
  const all = stores.map((s) => s.key);
  const both =
    stores.length > 1
      ? stores.map((s) => ({
          key: `all:${s.key}`,
          label: bothLabel(s.name),
          homeStore: s.key,
          stores: all,
        }))
      : [];
  return [...one, ...both];
}

function choiceOf(
  a: { homeStore?: string; stores?: readonly string[] },
  choices: StoreChoice[],
): string | undefined {
  const home = a.homeStore ?? "main";
  const stores = a.stores ?? ["main"];
  return choices.find(
    (c) => c.homeStore === home && c.stores.join(",") === stores.join(","),
  )?.key;
}

export function StaffAccountsSettings({ me }: { me: Staff }) {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const { message, modal } = App.useApp();
  const accounts = useStaffAccounts();
  const create = useCreateAccount();
  const update = useUpdateAccount();
  const reset = useResetPassword();
  const [adding, setAdding] = useState(false);
  const [form] = Form.useForm<CreateValues>();
  /** Until somebody types in the username box, it follows the name. */
  const [usernameTouched, setUsernameTouched] = useState(false);

  const taken = new Set((accounts.data ?? []).map((a) => a.username));
  // Who may open which store (2026-12-04): shown and changed only by an
  // account that may manage stores, and only where there is more than one.
  const choices = storeChoices(me.stores ?? [], (home) =>
    t("staff.storeBoth", "Both stores (home {{home}})", { home }),
  );
  const managesStores =
    me.canManageStores === true && (me.stores ?? []).length > 1;

  const failed = (error: Error) =>
    message.error(
      error instanceof ApiRequestError
        ? error.message
        : t("staff.failed", "That did not save. Try again."),
    );

  const told = (who: StaffAccount) =>
    modal.info({
      title: t("staff.toldTitle", "Tell {{name}} how to sign in", {
        name: who.name,
      }),
      content: (
        <Typography.Paragraph style={{ marginBottom: 0 }}>
          {t(
            "staff.toldBody",
            "Username {{username}}, password {{password}}. They will be asked to choose their own password as soon as they sign in, and the one above stops working then.",
            { username: who.username, password: INITIAL_PASSWORD },
          )}
        </Typography.Paragraph>
      ),
    });

  const confirmReset = (who: StaffAccount) =>
    modal.confirm({
      title: t("staff.resetTitle", "Reset {{name}}'s password?", {
        name: who.name,
      }),
      content: t(
        "staff.resetBody",
        "They are signed out everywhere, and sign in next with the shop's starting password — then they must choose a new one.",
      ),
      okText: t("staff.resetOk", "Reset password"),
      onOk: () =>
        reset.mutateAsync(who.id).then(
          () => {
            told(who);
          },
          (e: Error) => {
            failed(e);
          },
        ),
    });

  const setActive = (who: StaffAccount, active: boolean) => {
    const run = () =>
      update.mutateAsync({ id: who.id, active }).catch((e: Error) => failed(e));
    if (active) return void run();
    modal.confirm({
      title: t("staff.deactivateTitle", "Switch off {{name}}?", {
        name: who.name,
      }),
      content: t(
        "staff.deactivateBody",
        "They are signed out at once and cannot sign in again until the account is switched back on. Their sales and stock movements stay exactly as they are.",
      ),
      okText: t("staff.deactivateOk", "Switch off"),
      okButtonProps: { danger: true },
      onOk: run,
    });
  };

  const status = (a: StaffAccount) => {
    if (!a.active) return <Tag>{t("staff.statusOff", "Switched off")}</Tag>;
    if (!a.hasPassword)
      return (
        <Tag color="red">{t("staff.statusNoPassword", "No password yet")}</Tag>
      );
    if (a.mustChangePassword)
      return (
        <Tooltip
          title={t(
            "staff.statusWaitingHint",
            "Still on the shop's starting password. It changes the first time they sign in.",
          )}
        >
          <Tag color="gold">
            {t("staff.statusWaiting", "Waiting for first sign-in")}
          </Tag>
        </Tooltip>
      );
    return <Tag color="green">{t("staff.statusActive", "Active")}</Tag>;
  };

  return (
    <Card
      title={t("staff.title", "Staff accounts")}
      extra={
        <Button
          type="primary"
          icon={<UserAddOutlined />}
          onClick={() => {
            form.resetFields();
            setUsernameTouched(false);
            setAdding(true);
          }}
        >
          {t("staff.add", "Add account")}
        </Button>
      }
    >
      <Typography.Paragraph type="secondary">
        {t(
          "staff.intro",
          "Who can sign in. A new account, or one you reset, starts on the shop's starting password and must choose its own at the first sign-in — you never need to know anybody's password.",
        )}
      </Typography.Paragraph>

      <DataTable<StaffAccount>
        rowKey="id"
        loading={accounts.isPending}
        dataSource={accounts.data ?? []}
        paginated={false}
        columns={[
          {
            title: t("staff.name", "Name"),
            key: "name",
            render: (_, a) => (
              <Flex vertical>
                <Typography.Text
                  strong
                  editable={
                    a.active
                      ? {
                          tooltip: t("staff.rename", "Rename"),
                          onChange: (name) => {
                            const clean = name.trim();
                            if (!clean || clean === a.name) return;
                            update
                              .mutateAsync({ id: a.id, name: clean })
                              .catch((e: Error) => failed(e));
                          },
                        }
                      : false
                  }
                >
                  {a.name}
                </Typography.Text>
                <Typography.Text
                  type="secondary"
                  copyable={{ text: a.username }}
                >
                  {a.username}
                </Typography.Text>
              </Flex>
            ),
          },
          {
            title: t("staff.role", "Role"),
            key: "role",
            render: (_, a) => (
              <Select<"OWNER" | "STAFF">
                size="small"
                value={a.role}
                disabled={a.id === me.id || !a.active}
                style={{ width: 120 }}
                options={[
                  { value: "OWNER", label: t("staff.owner", "Owner") },
                  { value: "STAFF", label: t("staff.staff", "Staff") },
                ]}
                onChange={(role) =>
                  update
                    .mutateAsync({ id: a.id, role })
                    .catch((e: Error) => failed(e))
                }
              />
            ),
          },
          {
            /*
             * Who may edit or delete money directly and decide everybody
             * else's requests (2026-11-13). Not implied by Owner any more,
             * and only one account may flip it — the API refuses anybody
             * else, so the switch is drawn read-only for them.
             */
            title: t("staff.canApproveEdits", "Can approve edits"),
            key: "canApprove",
            render: (_, a) => (
              <Tooltip
                title={
                  me.username !== APPROVAL_ADMIN_USERNAME
                    ? t(
                        "staff.canApproveLocked",
                        "Edits and deletes of money by everybody else wait for this account's approval. Only the system administrator changes who approves.",
                      )
                    : t(
                        "staff.canApproveEditsHint",
                        "Edits and deletes past transactions, invoice money and income & expense directly, and approves everybody else's requests.",
                      )
                }
              >
                <Switch
                  size="small"
                  checked={a.canApprove}
                  aria-label={t(
                    "staff.canApproveAria",
                    "{{name}} can approve edits",
                    { name: a.name },
                  )}
                  disabled={
                    me.username !== APPROVAL_ADMIN_USERNAME || !a.active
                  }
                  onChange={(canApprove) =>
                    update
                      .mutateAsync({ id: a.id, canApprove })
                      .catch((e: Error) => failed(e))
                  }
                />
              </Tooltip>
            ),
          },
          {
            // Per person, not per role (owner ask 2026-10-16: "only Ersen and
            // Dina"). The API withholds the money from everybody else.
            title: t("staff.canViewFinance", "Finance"),
            key: "canViewFinance",
            render: (_, a) => (
              <Tooltip
                title={t(
                  "staff.canViewFinanceHint",
                  "Can open Financial & Report: transactions, payments, receivable, payable, income and expense.",
                )}
              >
                <Switch
                  size="small"
                  checked={a.canViewFinance}
                  disabled={!a.active}
                  onChange={(canViewFinance) =>
                    update
                      .mutateAsync({ id: a.id, canViewFinance })
                      .then(() => {
                        // Your own menu follows at once, not at the next
                        // session check.
                        if (a.id === me.id)
                          void queryClient.invalidateQueries({
                            queryKey: sessionKey,
                          });
                      })
                      .catch((e: Error) => failed(e))
                  }
                />
              </Tooltip>
            ),
          },
          ...(managesStores
            ? [
                {
                  title: t("staff.store", "Store"),
                  key: "store",
                  render: (_: unknown, a: StaffAccount) => (
                    <Select
                      size="small"
                      style={{ minWidth: 170 }}
                      aria-label={t("staff.storeOf", "Store of {{name}}", {
                        name: a.name,
                      })}
                      value={choiceOf(a, choices)}
                      options={choices.map((c) => ({
                        value: c.key,
                        label: c.label,
                      }))}
                      onChange={(key: string) => {
                        const c = choices.find((x) => x.key === key);
                        if (c === undefined) return;
                        update
                          .mutateAsync({
                            id: a.id,
                            homeStore: c.homeStore,
                            stores: c.stores,
                          })
                          .catch((e: Error) => failed(e));
                      }}
                    />
                  ),
                },
              ]
            : []),
          {
            title: t("staff.status", "Status"),
            key: "status",
            render: (_, a) => status(a),
          },
          {
            title: t("staff.lastSignIn", "Last sign-in"),
            key: "lastLoginAt",
            render: (_, a) =>
              a.lastLoginAt ? (
                fmtDateTime(a.lastLoginAt)
              ) : (
                <Typography.Text type="secondary">
                  {t("staff.never", "Never")}
                </Typography.Text>
              ),
          },
          {
            title: t("staff.actions", "Actions"),
            key: "actions",
            render: (_, a) =>
              a.id === me.id ? (
                <Typography.Text type="secondary">
                  {t(
                    "staff.you",
                    "You — change your own password under My account",
                  )}
                </Typography.Text>
              ) : (
                <Flex gap={SPACE.sm} align="center" wrap>
                  <Button
                    size="small"
                    icon={<KeyOutlined />}
                    disabled={!a.active}
                    onClick={() => confirmReset(a)}
                  >
                    {t("staff.reset", "Reset password")}
                  </Button>
                  <Switch
                    size="small"
                    checked={a.active}
                    checkedChildren={t("staff.on", "On")}
                    unCheckedChildren={t("staff.off", "Off")}
                    aria-label={t("staff.activeLabel", "Can sign in")}
                    onChange={(on) => setActive(a, on)}
                  />
                </Flex>
              ),
          },
        ]}
      />

      <Modal
        open={adding}
        title={t("staff.addTitle", "Add an account")}
        okText={t("staff.addOk", "Add account")}
        okButtonProps={{ icon: <PlusOutlined />, loading: create.isPending }}
        onCancel={() => setAdding(false)}
        onOk={() => form.submit()}
        destroyOnHidden
      >
        <Form<CreateValues>
          form={form}
          layout="vertical"
          initialValues={{
            role: "STAFF",
            canViewFinance: false,
            store: me.store?.key ?? "main",
          }}
          onValuesChange={(changed: Partial<CreateValues>) => {
            if (changed.name !== undefined && !usernameTouched)
              form.setFieldValue(
                "username",
                changed.name.trim() ? usernameFor(changed.name, taken) : "",
              );
          }}
          onFinish={(values) =>
            create
              .mutateAsync({
                name: values.name.trim(),
                username: values.username.trim().toLowerCase(),
                role: values.role,
                // Only widatech hands this out, on the account's row
                // (2026-11-13) — never by role.
                canApprove: false,
                canViewFinance: values.canViewFinance,
                ...(managesStores && values.store !== undefined
                  ? (() => {
                      const c = choices.find((x) => x.key === values.store);
                      return c === undefined
                        ? {}
                        : { homeStore: c.homeStore, stores: c.stores };
                    })()
                  : {}),
              })
              .then(
                ({ account }) => {
                  setAdding(false);
                  told(account);
                },
                (e: Error) => {
                  if (e instanceof ApiRequestError && e.field === "username")
                    form.setFields([{ name: "username", errors: [e.message] }]);
                  else failed(e);
                },
              )
          }
        >
          <Form.Item
            name="name"
            label={t("staff.name", "Name")}
            rules={[
              {
                required: true,
                whitespace: true,
                message: t("form.nameThem", "Name them"),
              },
            ]}
          >
            <Input autoFocus maxLength={80} />
          </Form.Item>
          <Form.Item
            name="username"
            label={t("staff.username", "Username")}
            extra={t(
              "staff.usernameHint",
              "What they type to sign in: lower-case letters and numbers, no spaces.",
            )}
            rules={[
              {
                required: true,
                message: t("staff.usernameRequired", "Choose a username."),
              },
              {
                validator: (_rule, value: string | undefined) => {
                  const v = (value ?? "").trim().toLowerCase();
                  if (!v) return Promise.resolve();
                  if (!USERNAME_PATTERN.test(v))
                    return Promise.reject(
                      new Error(
                        t(
                          "staff.usernameShape",
                          "2 to 32 characters: letters, numbers, dot, dash or underscore.",
                        ),
                      ),
                    );
                  if (taken.has(v))
                    return Promise.reject(
                      new Error(
                        t(
                          "staff.usernameTaken",
                          "Somebody already has that username.",
                        ),
                      ),
                    );
                  return Promise.resolve();
                },
              },
            ]}
          >
            <Input
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              maxLength={32}
              onChange={() => setUsernameTouched(true)}
            />
          </Form.Item>
          <Form.Item name="role" label={t("staff.role", "Role")}>
            <Select
              options={[
                { value: "STAFF", label: t("staff.staff", "Staff") },
                { value: "OWNER", label: t("staff.owner", "Owner") },
              ]}
            />
          </Form.Item>
          <Form.Item
            name="canViewFinance"
            label={t("staff.canViewFinance", "Finance")}
            valuePropName="checked"
            extra={t(
              "staff.canViewFinanceHint",
              "Can open Financial & Report: transactions, payments, receivable, payable, income and expense.",
            )}
          >
            <Switch />
          </Form.Item>
          {managesStores && (
            <Form.Item name="store" label={t("staff.store", "Store")}>
              <Select
                options={choices.map((c) => ({ value: c.key, label: c.label }))}
              />
            </Form.Item>
          )}
          <Typography.Text type="secondary">
            {t(
              "staff.addFooter",
              "They start on the shop's starting password ({{password}}) and choose their own at the first sign-in.",
              { password: INITIAL_PASSWORD },
            )}
          </Typography.Text>
        </Form>
      </Modal>
    </Card>
  );
}
