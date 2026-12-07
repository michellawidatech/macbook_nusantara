/**
 * Settings → Account (2026-12-04, one database, two stores): one's own
 * account, and the store's people.
 *
 * Replaces two tabs. Salespeople became accounts (the till's picker lists the
 * store's accounts), and Staff accounts became this table — who they are,
 * their role in this store, whether they may sign in, Finance and Approve, and
 * what they sold. The sales figures are the Salespeople tab's: sales credited
 * to the account, plus those of the old salesperson row with the same name
 * (inactive since the merge), so nobody's history starts from zero.
 *
 * A superadmin changes it; an admin reads it. `/api/staff` refuses every write
 * from anybody but a superadmin, and Approve from anybody but widatech, so
 * the controls not being drawn is a courtesy, never the control.
 *
 * Nobody ever sees or types anybody's password. A new account and a reset
 * both put the person on the shop's initial password, and the API makes them
 * choose their own at the next sign-in. Nothing is deleted: switching sign-in
 * off ends their sessions at once and keeps their sales and stock movements
 * attributed to them.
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
import {
  KeyOutlined,
  PlusOutlined,
  UserAddOutlined,
  UserDeleteOutlined,
} from "@ant-design/icons";
import { useTranslation } from "react-i18next";
import {
  APPROVAL_ADMIN_USERNAME,
  INITIAL_PASSWORD,
  USERNAME_PATTERN,
  usernameFor,
} from "@nusantara/domain";
import { ChangePasswordForm } from "../../components/ChangePasswordForm.js";
import { DataTable } from "../../components/DataTable";
import { ApiRequestError } from "../../lib/api.js";
import { fmtRp } from "../../lib/format.js";
import { upsellOn } from "../../lib/pos.js";
import { isSuperadmin, type Staff } from "../../lib/session.js";
import {
  useCreateAccount,
  useRemoveAccess,
  useResetPassword,
  useSetAccess,
  useStoreAccounts,
  useUpdateAccount,
  type StoreAccount,
  type StoreRole,
} from "../../lib/staffApi.js";
import { piecesSold } from "../../lib/stock.js";
import { warehouseLabel } from "../../lib/warehouses.js";
import { mutate, useDb } from "../../mock/store.js";
import { FORM_CENTRE, SPACE } from "../../theme/tokens";

interface CreateValues {
  name: string;
  username: string;
  role: StoreRole;
  canViewFinance: boolean;
}

const sameName = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

export function AccountSettings({ me }: { me: Staff }) {
  const { t } = useTranslation();
  const db = useDb();
  const { message, modal } = App.useApp();
  const accounts = useStoreAccounts();
  const create = useCreateAccount();
  const update = useUpdateAccount();
  const setAccess = useSetAccess();
  const removeAccess = useRemoveAccess();
  const reset = useResetPassword();
  const [adding, setAdding] = useState(false);
  const [form] = Form.useForm<CreateValues>();
  /** Until somebody types in the username box, it follows the name. */
  const [usernameTouched, setUsernameTouched] = useState(false);

  const manage = isSuperadmin(me);
  // Who may approve is widatech's to change (2026-11-13), in every store.
  const approver = manage && me.username === APPROVAL_ADMIN_USERNAME;
  const store = me.store?.name ?? "";
  const people = accounts.data ?? [];
  const taken = new Set(people.map((a) => a.username));

  const roleLabel = (role: StoreRole) =>
    role === "SUPERADMIN"
      ? t("settings.roleSuperadmin", "Superadmin")
      : t("settings.roleAdmin", "Admin");

  /**
   * What they sold: sales credited to the account, and to the old
   * salesperson row of the same name (case-insensitive), which the merge
   * left inactive on its sales so the history carries over.
   */
  const salesStats = (a: StoreAccount) => {
    const ids = new Set([
      a.id,
      ...db.salesmen
        .filter((s) => !s.active && sameName(s.name, a.name))
        .map((s) => s.id),
    ]);
    const orders = db.orders.filter(
      (o) => o.salesmanId !== undefined && ids.has(o.salesmanId),
    );
    return {
      orders: orders.length,
      units: orders.reduce((n, o) => n + piecesSold(o), 0),
      upsell: orders.reduce((n, o) => n + upsellOn(o), 0),
    };
  };

  const failed = (error: Error) =>
    message.error(
      error instanceof ApiRequestError
        ? error.message
        : t("staff.failed", "That did not save. Try again."),
    );

  const told = (who: StoreAccount) =>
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

  const confirmReset = (who: StoreAccount) =>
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

  const confirmRemove = (who: StoreAccount) =>
    modal.confirm({
      title: t("settings.removeTitle", "Remove {{name}} from {{store}}?", {
        name: who.name,
        store,
      }),
      content: t(
        "settings.removeBody",
        "They can no longer open this store. Their sales and stock movements here stay exactly as they are.",
      ),
      okText: t("settings.removeFromStore", "Remove from this store"),
      okButtonProps: { danger: true },
      onOk: () =>
        removeAccess.mutateAsync(who.id).catch((e: Error) => failed(e)),
    });

  const setActive = (who: StoreAccount, active: boolean) => {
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

  /** Role, Approve and Finance here, written together as the API takes them. */
  const access = (
    who: StoreAccount,
    change: Partial<
      Pick<StoreAccount, "role" | "canApprove" | "canViewFinance">
    >,
  ) =>
    setAccess
      .mutateAsync({
        id: who.id,
        role: change.role ?? who.role,
        canApprove: change.canApprove ?? who.canApprove,
        canViewFinance: change.canViewFinance ?? who.canViewFinance,
      })
      .catch((e: Error) => failed(e));

  const confirmRole = (who: StoreAccount, role: StoreRole) =>
    modal.confirm({
      title: t("settings.roleChangeTitle", "Make {{name}} {{role}}?", {
        name: who.name,
        role: roleLabel(role),
      }),
      content:
        role === "SUPERADMIN"
          ? t(
              "settings.roleSuperadminBody",
              "A superadmin has every store, the Master settings and every account.",
            )
          : t(
              "settings.roleAdminBody",
              "An admin runs this store only — any other store is taken away.",
            ),
      onOk: () => access(who, { role }),
    });

  const status = (a: StoreAccount) => {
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
    return null;
  };

  return (
    <Flex vertical gap={SPACE.lg}>
      <Card title={t("settings.myAccount", "My account")}>
        <Flex vertical gap={SPACE.lg} style={{ ...FORM_CENTRE, maxWidth: 420 }}>
          <Form layout="vertical">
            <Form.Item
              label={t("settings.defaultWarehouse", "Default warehouse")}
              tooltip={t(
                "settings.stockInFromThisAccount",
                "Stock In from this account goes here",
              )}
              style={{ marginBottom: 0 }}
            >
              <Select
                aria-label={t("settings.defaultWarehouse", "Default warehouse")}
                value={db.myWarehouseId}
                options={db.warehouses
                  .filter((w) => w.active)
                  .map((w) => ({ value: w.id, label: warehouseLabel(w) }))}
                onChange={(v) =>
                  mutate((d) => {
                    d.myWarehouseId = v;
                  })
                }
              />
            </Form.Item>
          </Form>
          <Flex vertical gap={SPACE.sm}>
            <Typography.Text strong>
              {t("settings.changePassword", "Change password")}
            </Typography.Text>
            <ChangePasswordForm
              username={me.username}
              onChanged={() =>
                message.success(
                  t(
                    "settings.passwordChanged",
                    "Password changed. Every other device signed in as you has been signed out.",
                  ),
                )
              }
            />
          </Flex>
        </Flex>
      </Card>

      <Card
        title={t("settings.peopleIn", "People in {{store}}", { store })}
        extra={
          manage && (
            <Button
              type="primary"
              icon={<UserAddOutlined />}
              onClick={() => {
                form.resetFields();
                setUsernameTouched(false);
                setAdding(true);
              }}
            >
              {t("settings.addPerson", "Add person")}
            </Button>
          )
        }
      >
        {!manage && (
          <Typography.Paragraph type="secondary">
            {t(
              "settings.accountsReadOnly",
              "Only a superadmin can change accounts.",
            )}
          </Typography.Paragraph>
        )}
        <DataTable<StoreAccount>
          rowKey="id"
          loading={accounts.isPending}
          dataSource={people}
          paginated={false}
          columns={[
            {
              title: t("staff.name", "Name"),
              key: "name",
              render: (_, a) => (
                <Typography.Text
                  strong
                  editable={
                    manage && a.active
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
              ),
            },
            {
              title: t("staff.username", "Username"),
              key: "username",
              render: (_, a) => (
                <Typography.Text
                  type="secondary"
                  copyable={{ text: a.username }}
                >
                  {a.username}
                </Typography.Text>
              ),
            },
            {
              title: t("staff.role", "Role"),
              key: "role",
              render: (_, a) =>
                manage && a.id !== me.id && a.active ? (
                  <Select<StoreRole>
                    size="small"
                    value={a.role}
                    style={{ width: 130 }}
                    aria-label={t("staff.role", "Role")}
                    options={[
                      { value: "ADMIN", label: roleLabel("ADMIN") },
                      { value: "SUPERADMIN", label: roleLabel("SUPERADMIN") },
                    ]}
                    onChange={(role) => confirmRole(a, role)}
                  />
                ) : (
                  <Tag color={a.role === "SUPERADMIN" ? "blue" : undefined}>
                    {roleLabel(a.role)}
                  </Tag>
                ),
            },
            {
              title: t("settings.signIn", "Sign-in"),
              key: "active",
              render: (_, a) => (
                <Flex gap={SPACE.sm} align="center" wrap>
                  <Switch
                    size="small"
                    checked={a.active}
                    aria-label={t("staff.activeLabel", "Can sign in")}
                    // Nobody switches themselves off: the API refuses it too.
                    disabled={!manage || a.id === me.id}
                    onChange={(on) => setActive(a, on)}
                  />
                  {status(a)}
                </Flex>
              ),
            },
            {
              // Per store, per person (owner ask 2026-10-16, 2026-12-04).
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
                    disabled={!manage || !a.active}
                    onChange={(canViewFinance) => access(a, { canViewFinance })}
                  />
                </Tooltip>
              ),
            },
            {
              /*
               * Who may edit or delete money directly and decide everybody
               * else's requests (2026-11-13). Only widatech flips it — the
               * API refuses anybody else — so it is read-only for them.
               */
              title: t("settings.approve", "Approve"),
              key: "canApprove",
              render: (_, a) => (
                <Tooltip
                  title={
                    approver
                      ? t(
                          "staff.canApproveEditsHint",
                          "Edits and deletes past transactions, invoice money and income & expense directly, and approves everybody else's requests.",
                        )
                      : t(
                          "staff.canApproveLocked",
                          "Edits and deletes of money by everybody else wait for this account's approval. Only the system administrator changes who approves.",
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
                    disabled={!approver || !a.active}
                    onChange={(canApprove) => access(a, { canApprove })}
                  />
                </Tooltip>
              ),
            },
            {
              title: t("settings.sales", "Sales"),
              key: "orders",
              align: "right",
              render: (_, a) => salesStats(a).orders,
            },
            {
              title: t("settings.unitsSold", "Units sold"),
              key: "units",
              align: "right",
              render: (_, a) => salesStats(a).units,
            },
            {
              // What they sold ABOVE the asking price (owner ask 2026-09-01).
              title: t("settings.upsell", "Upsell"),
              key: "upsell",
              align: "right",
              render: (_, a) => {
                const { upsell } = salesStats(a);
                return upsell > 0 ? (
                  <Typography.Text type="success">
                    {fmtRp(upsell)}
                  </Typography.Text>
                ) : (
                  fmtRp(0)
                );
              },
            },
            ...(manage
              ? [
                  {
                    title: t("staff.actions", "Actions"),
                    key: "actions",
                    render: (_: unknown, a: StoreAccount) =>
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
                          {/* A superadmin has every store (demote first); an
                              account keeps at least one store — switch its
                              sign-in off instead. */}
                          {a.role !== "SUPERADMIN" && a.stores.length > 1 && (
                            <Button
                              size="small"
                              danger
                              icon={<UserDeleteOutlined />}
                              onClick={() => confirmRemove(a)}
                            >
                              {t(
                                "settings.removeFromStore",
                                "Remove from this store",
                              )}
                            </Button>
                          )}
                        </Flex>
                      ),
                  },
                ]
              : []),
          ]}
        />
      </Card>

      <Modal
        open={adding}
        title={t("settings.addPerson", "Add person")}
        okText={t("settings.addPerson", "Add person")}
        okButtonProps={{ icon: <PlusOutlined />, loading: create.isPending }}
        onCancel={() => setAdding(false)}
        onOk={() => form.submit()}
        destroyOnHidden
      >
        <Form<CreateValues>
          form={form}
          layout="vertical"
          initialValues={{ role: "ADMIN", canViewFinance: false }}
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
                // Only widatech hands Approve out, on the person's row.
                canApprove: false,
                canViewFinance: values.canViewFinance,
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
            <Select<StoreRole>
              options={[
                { value: "ADMIN", label: roleLabel("ADMIN") },
                { value: "SUPERADMIN", label: roleLabel("SUPERADMIN") },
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
          <Typography.Text type="secondary">
            {t(
              "staff.addFooter",
              "They start on the shop's starting password ({{password}}) and choose their own at the first sign-in.",
              { password: INITIAL_PASSWORD },
            )}
          </Typography.Text>
        </Form>
      </Modal>
    </Flex>
  );
}
