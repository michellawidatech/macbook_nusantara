/**
 * Customers — contact, referral, their transaction history, and their money.
 *
 * ## Taking a payment here (owner ask 2026-09-09)
 *
 * > *"For the user, we can add payment (the user pay for the product, and the
 * > payment can link to specific transaction history), and add a due date of
 * > payment."*
 *
 * A customer who owes for two sales pays for ONE of them, and which one is not
 * a detail — it is the whole fact. So the payment is recorded on the order's
 * own row in this drawer, not against the person: the drawer already lists
 * every sale with what each still owes, which makes "the December one" a thing
 * somebody can point at rather than a sum they have to apportion.
 *
 * It opens `components/PaymentsModal`, the same dialog Transaction History
 * uses. Deliberately the same: a payment recorded from a customer's drawer and
 * one recorded from the receipt are the same event, and two dialogs that write
 * the same rows are two places for the rules to drift. The due date comes free
 * with it — `PaymentsPanel` asks for one on any part marked DUE, which is what
 * makes a promise to pay a date somebody can chase rather than a note.
 */
import { countedLineLabels } from "../../lib/stock.js";
import { useState } from "react";
import {
  App,
  Button,
  Card,
  Descriptions,
  Drawer,
  Flex,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import {
  EditOutlined,
  HistoryOutlined,
  PlusOutlined,
  WalletOutlined,
} from "@ant-design/icons";
import { PageContainer } from "../../components/PageContainer";
import { DeleteAction } from "../../components/DeleteAction";
import { customerInUse } from "../../lib/partyLinks.js";
import { DataTable } from "../../components/DataTable";
import { FilterBar } from "../../components/FilterBar";
import { useLayoutMode } from "../../layouts/useLayoutMode";
import { PaymentsModal } from "../../components/PaymentsModal";
import { fmtRp, fmtDate, fmtDateTime, fmtNone } from "../../lib/format.js";
import {
  customerLabel,
  customerWithPhone,
  hasContact,
} from "../../lib/customers.js";
import {
  billAfterReturns,
  customerBalance,
  isSettled,
  orderBalance,
  paymentsOf,
  refundedOf,
  type SalePayment,
} from "../../lib/salePayments.js";
import { diffPayments } from "../../lib/paymentEdits.js";
import { isSaleLocked } from "../../lib/bookClose.js";
import { TYPE } from "../../theme/tokens";
import { RP_SYMBOL, moneyFormatter, moneyParser } from "../../components/money";
import { useDb, mutate, nextId, currentStaffName } from "../../mock/store.js";
import { openingOwed } from "../../lib/debtPayments.js";
import type { Customer, Order } from "../../mock/seed.js";
import { useTranslation } from "react-i18next";

export function CustomersPage() {
  const { t } = useTranslation();
  const db = useDb();
  const { message } = App.useApp();
  const { compact } = useLayoutMode();
  const [form] = Form.useForm();
  const [viewing, setViewing] = useState<Customer | null>(null);
  const [editing, setEditing] = useState<Customer | "new" | null>(null);
  /** The sale whose money is being recorded or corrected. */
  const [paying, setPaying] = useState<Order | null>(null);
  const [q, setQ] = useState("");

  const rows = db.customers.filter((c) =>
    `${c.name} ${c.phone}`.toLowerCase().includes(q.toLowerCase()),
  );
  const ordersOf = (id: string) => db.orders.filter((o) => o.customerId === id);
  /** What one customer owes across every sale of theirs. */
  const balanceOf = (c: Customer) =>
    // Net of what has been paid off it since (2026-09-22): the figure is
    // what they owed on the day, and `owed` is what they owe now.
    customerBalance(c.id, db.orders, openingOwed(c));
  const refName = (id?: string) =>
    db.referralSources.find((r) => r.id === id)?.name;

  const save = () =>
    form.validateFields().then((v) => {
      const { openingBalance, name, phone, ...rest } = v;
      const opening =
        typeof openingBalance === "number" && openingBalance > 0
          ? openingBalance
          : undefined;
      const now = new Date().toISOString();
      // Either may be empty, never both (owner ask 2026-09-24; the form's
      // rule): the phone since the B2Soft customers arrived without one
      // (owner answer 2026-09-13), the name since a debt at the till may be
      // recorded against a number alone.
      const contact = {
        name: (name ?? "").trim(),
        phone: (phone ?? "").trim(),
      };
      mutate((d) => {
        if (editing === "new") {
          d.customers.unshift({
            id: nextId("c"),
            createdAt: now,
            ...rest,
            ...contact,
            ...(opening === undefined
              ? {}
              : { openingBalance: opening, openingBalanceAt: now }),
          });
        } else if (editing) {
          const c = d.customers.find((x) => x.id === editing.id)!;
          Object.assign(c, rest, contact);
          // The date says when the old debt was stated, so it moves only when
          // the figure does — fixing a phone number is not a new statement.
          if (opening === undefined) {
            delete c.openingBalance;
            delete c.openingBalanceAt;
          } else if (opening !== c.openingBalance) {
            c.openingBalance = opening;
            c.openingBalanceAt = now;
          }
        }
      });
      message.success("Customer saved.");
      setEditing(null);
    });

  /**
   * Write one sale's money back, with a log row per change.
   *
   * The same three steps Transaction History takes, and for the same reasons:
   * `Order.settled` is a PROJECTION over the payments and is rewritten in the
   * same `mutate` that changes them — the rule `Unit.status` follows — and
   * `diffPayments` turns the before and after into the log rows that make an
   * edit safe to allow at all. See `lib/paymentEdits.ts`.
   */
  const savePayments = (order: Order, next: SalePayment[]) => {
    const rows = diffPayments(paymentsOf(order), next, {
      at: new Date().toISOString(),
      staff: currentStaffName(),
    });
    mutate((d) => {
      const o = d.orders.find((x) => x.id === order.id);
      if (!o) return;
      o.payments = next;
      // Against the bill AFTER returns, net of what was handed back.
      o.settled = isSettled(billAfterReturns(o), next, refundedOf(o));
      for (const row of rows) {
        d.paymentLog.push({ id: nextId("plog"), ...row });
      }
    });
    setPaying(null);
    message.success(
      rows.length === 0
        ? t("customers.payUnchanged", "Nothing changed.")
        : t("customers.payLogged", "{{n}} change(s) recorded.", {
            n: rows.length,
          }),
    );
  };

  return (
    <PageContainer
      title={t("customers.customers", "Customers")}
      actions={[
        {
          key: "add",
          label: t("customers.addCustomer", "Add customer"),
          icon: <PlusOutlined />,
          type: "primary",
          onClick: () => {
            setEditing("new");
            form.resetFields();
          },
        },
      ]}
    >
      <Card>
        <FilterBar>
          <Input.Search
            placeholder={t(
              "customers.searchNameOrPhone",
              "Search name or phone",
            )}
            style={{ width: 320 }}
            allowClear
            onChange={(e) => setQ(e.target.value)}
          />
        </FilterBar>
        <DataTable
          rowKey="id"
          dataSource={rows}
          // A new search is a new question: send the window back to the first
          // page rather than answering it with 200 rows already loaded.
          resetKey={q}
          columns={[
            { title: t("customers.name", "Name"), dataIndex: "name" },
            { title: t("customers.phone", "Phone"), dataIndex: "phone" },
            {
              title: t("customers.address", "Address"),
              dataIndex: "address",
              ellipsis: true,
              render: (v) => v || fmtNone(),
            },
            {
              title: t("customers.knowsUsFrom", "Knows us from"),
              render: (_, c) =>
                refName(c.referralSourceId) ? (
                  <Tag>{refName(c.referralSourceId)}</Tag>
                ) : (
                  fmtNone()
                ),
            },
            {
              title: t("customers.orders", "Orders"),
              render: (_, c) => ordersOf(c.id).length,
            },
            {
              title: t("customers.totalSpend", "Total spend"),
              align: "right",
              render: (_, c) =>
                fmtRp(ordersOf(c.id).reduce((t, o) => t + o.total, 0)),
            },
            {
              /*
               * What this person still owes, and what a marketplace is still
               * holding for their sales (owner ask 2026-09-08).
               *
               * *"In customer management, we know how much a customer still
               * owes us, the pending from tokopedia/shopee, from split
               * payment."* The two are shown apart and only the first is red:
               * a platform sitting on a payout is not this person failing to
               * pay, and a shop that rings them about it loses the customer.
               */
              title: t("customers.owes", "Owes"),
              align: "right",
              width: 190,
              render: (_, c) => {
                const b = balanceOf(c);
                // Money in a Shopee or Tokopedia balance is the shop's, not a
                // debt (2026-11-13), so it is not shown here at all.
                if (b.owed === 0) {
                  return (
                    <Typography.Text type="secondary">
                      {fmtRp(0)}
                    </Typography.Text>
                  );
                }
                return (
                  <Flex vertical align="flex-end" gap={0}>
                    {b.owed > 0 && (
                      <Typography.Text type="danger" strong>
                        {fmtRp(b.owed)}
                      </Typography.Text>
                    )}
                    {b.nextDueAt && (
                      <Typography.Text
                        type="secondary"
                        style={{ fontSize: TYPE.sm }}
                      >
                        {t("customers.dueOn", "due {{date}}", {
                          date: fmtDate(b.nextDueAt),
                        })}
                      </Typography.Text>
                    )}
                  </Flex>
                );
              },
            },
            {
              // Icons, not words (owner decision 2026-08-26). Two labelled
              // buttons repeated down every row is a column of the same two
              // words over and over; the tooltip and the `aria-label` say more
              // than the text did, because they name the customer.
              title: "",
              width: 136,
              render: (_, c) => (
                <Flex gap={4} justify="end">
                  <Tooltip title={t("customers.history", "History")}>
                    <Button
                      size="small"
                      type="text"
                      icon={<HistoryOutlined />}
                      aria-label={t(
                        "customers.historyAria",
                        "Purchase history for {{name}}",
                        { name: customerLabel(c) },
                      )}
                      onClick={() => setViewing(c)}
                    />
                  </Tooltip>
                  <Tooltip title={t("customers.edit", "Edit")}>
                    <Button
                      size="small"
                      type="text"
                      icon={<EditOutlined />}
                      aria-label={t("customers.editAria", "Edit {{name}}", {
                        name: customerLabel(c),
                      })}
                      onClick={() => {
                        setEditing(c);
                        form.setFieldsValue(c);
                      }}
                    />
                  </Tooltip>
                  <DeleteAction
                    size="small"
                    entityLabel={customerLabel(c)}
                    blockedReason={
                      customerInUse(db, c.id)
                        ? t(
                            "customers.deleteBlocked",
                            "This customer has transactions and cannot be deleted.",
                          )
                        : undefined
                    }
                    onConfirm={async () => {
                      mutate((d) => {
                        d.customers = d.customers.filter((x) => x.id !== c.id);
                      });
                    }}
                  />
                </Flex>
              ),
            },
          ]}
        />
      </Card>

      <Drawer
        title={viewing?.name}
        open={viewing !== null}
        // A 560px drawer over a 375px screen is a drawer with 185px of it off
        // the edge. Full width on a phone; the header's close button is the
        // way back, since there is no page left beside it to tap.
        width={compact ? "100%" : 560}
        onClose={() => setViewing(null)}
      >
        {viewing && (
          <>
            <Descriptions
              column={1}
              items={[
                {
                  key: "p",
                  label: t("customers.phone", "Phone"),
                  children: viewing.phone,
                },
                {
                  key: "a",
                  label: t("customers.address", "Address"),
                  children: viewing.address || fmtNone(),
                },
                {
                  key: "r",
                  label: t("customers.referral", "Referral"),
                  children: refName(viewing.referralSourceId) ?? fmtNone(),
                },
                ...(viewing.openingBalance
                  ? [
                      {
                        key: "o",
                        label: t(
                          "customers.oldDebt",
                          "Owed from before this app",
                        ),
                        children: t(
                          "customers.oldDebtSince",
                          "{{amount}} as of {{date}}",
                          {
                            amount: fmtRp(viewing.openingBalance),
                            date: fmtDate(
                              viewing.openingBalanceAt ?? viewing.createdAt,
                            ),
                          },
                        ),
                      },
                    ]
                  : []),
              ]}
            />
            <DataTable
              rowKey="id"
              size="small"
              style={{ marginTop: 16 }}
              dataSource={ordersOf(viewing.id)}
              columns={[
                { title: t("customers.order", "Order"), dataIndex: "code" },
                {
                  title: t("customers.when", "When"),
                  dataIndex: "ts",
                  render: fmtDateTime,
                },
                {
                  title: t("customers.serials", "Serials"),
                  render: (_, o) =>
                    [...o.serials, ...countedLineLabels(db.skus, o.lines)].join(
                      ", ",
                    ),
                },
                {
                  title: t("customers.total", "Total"),
                  align: "right",
                  render: (_, o) => fmtRp(o.total),
                },
                {
                  /*
                   * Three answers, not two. The old pair could not tell a
                   * marketplace holding a payout from a customer who has not
                   * paid — which is the only distinction this drawer is for.
                   */
                  title: t("customers.money", "Money"),
                  render: (_, o) => {
                    const b = orderBalance(o);
                    // A sale paid into a Shopee or Tokopedia balance is paid
                    // (2026-11-13): only a debt is anything else.
                    if (b.fullySettled || b.customerOwes === 0) {
                      return (
                        <Tag color="green">
                          {t("customers.moneySettled", "Settled")}
                        </Tag>
                      );
                    }
                    return (
                      <Flex vertical gap={2} align="flex-start">
                        {b.customerOwes > 0 && (
                          <Tag color="red">
                            {t("customers.moneyOwed", "Owes {{amount}}", {
                              amount: fmtRp(b.customerOwes),
                            })}
                          </Tag>
                        )}
                        {/*
                         * When they promised to pay, on the row of the sale
                         * they promised it for (owner ask 2026-09-09). A due
                         * date against the PERSON would be unchaseable the
                         * moment they owe for two things.
                         */}
                        {b.nextDueAt && (
                          <Typography.Text
                            type="secondary"
                            style={{ fontSize: TYPE.sm }}
                          >
                            {t("customers.dueOn", "due {{date}}", {
                              date: fmtDate(b.nextDueAt),
                            })}
                          </Typography.Text>
                        )}
                      </Flex>
                    );
                  },
                },
                {
                  /*
                   * Taking a payment for THIS sale (owner ask 2026-09-09).
                   *
                   * On the row rather than in the drawer's header, because
                   * which sale the money is for is the fact being recorded.
                   * Offered on a settled sale too: correcting a figure
                   * somebody typed wrong is the other half of what the dialog
                   * is for, and a button that disappears once a bill is paid
                   * is a button nobody can use to fix it.
                   */
                  title: "",
                  width: 56,
                  render: (_, o) => (
                    <Tooltip
                      title={t("customers.recordPayment", "Record a payment")}
                    >
                      <Button
                        size="small"
                        type="text"
                        icon={<WalletOutlined />}
                        aria-label={t(
                          "customers.recordPaymentAria",
                          "Record a payment for {{code}}",
                          { code: o.code },
                        )}
                        onClick={() => setPaying(o)}
                      />
                    </Tooltip>
                  ),
                },
              ]}
            />
          </>
        )}
      </Drawer>

      <PaymentsModal
        open={paying !== null}
        locked={isSaleLocked(paying ?? undefined, db.settings)}
        orderId={paying?.id ?? ""}
        code={paying?.code ?? ""}
        total={paying ? billAfterReturns(paying) : 0}
        payments={paying ? paymentsOf(paying) : []}
        log={
          paying
            ? db.paymentLog
                .filter((e) =>
                  paymentsOf(paying).some((p) => p.id === e.paymentId),
                )
                .slice()
                .sort((a, b) => b.at.localeCompare(a.at))
            : []
        }
        onClose={() => setPaying(null)}
        onSave={(next) => paying && savePayments(paying, next)}
      />

      <Modal
        title={editing === "new" ? "Add customer" : "Edit customer"}
        open={editing !== null}
        onCancel={() => setEditing(null)}
        onOk={save}
      >
        {/* A name OR a phone number — either is enough (owner ask 2026-09-24,
            the same rule the till's Add customer follows). The rule sits on
            the name box and re-runs when the number changes. */}
        <Form form={form} layout="vertical">
          <Form.Item
            name="name"
            label={t("customers.name", "Name")}
            dependencies={["phone"]}
            rules={[
              {
                validator: (_, value: string | undefined) =>
                  hasContact({
                    name: value,
                    phone: form.getFieldValue("phone"),
                  })
                    ? Promise.resolve()
                    : Promise.reject(
                        new Error(
                          t(
                            "customers.nameOrPhone",
                            "A name or a phone number — either is enough.",
                          ),
                        ),
                      ),
              },
            ]}
          >
            <Input />
          </Form.Item>
          <Form.Item
            name="phone"
            label={t("customers.phoneNumber", "Phone number")}
            rules={[
              {
                // One number, one customer (owner report 2026-12-01):
                // PostgreSQL refuses a second record under a number, and
                // the toast it raised named a column, not the customer. A
                // number left as it was is not re-judged, so a record saved
                // before this rule can still have its name corrected.
                validator: (_, value: string | undefined) => {
                  const self = editing === "new" ? undefined : editing;
                  if (
                    self &&
                    (value ?? "").trim() === (self.phone ?? "").trim()
                  )
                    return Promise.resolve();
                  const other = customerWithPhone(
                    db.customers,
                    value,
                    self?.id,
                  );
                  return other
                    ? Promise.reject(
                        new Error(
                          t(
                            "customers.phoneTaken",
                            "This number is already saved as {{name}}.",
                            { name: customerLabel(other) },
                          ),
                        ),
                      )
                    : Promise.resolve();
                },
              },
            ]}
          >
            <Input placeholder="+62…" />
          </Form.Item>
          <Form.Item name="address" label={t("customers.address", "Address")}>
            <Input.TextArea rows={2} />
          </Form.Item>
          <Form.Item
            name="referralSourceId"
            label={t(
              "customers.whereDoTheyKnowThe",
              "Where do they know the store from?",
            )}
          >
            <Select
              allowClear
              options={db.referralSources
                .filter((r) => r.active)
                .map((r) => ({ value: r.id, label: r.name }))}
            />
          </Form.Item>
          <Form.Item
            name="openingBalance"
            label={t("customers.oldDebtLabel", "What they already owe us")}
            tooltip={t(
              "customers.oldDebtHint",
              "A debt from before this app, with no sale here to show for it. It is stated once and added to what their sales still owe.",
            )}
          >
            <InputNumber
              min={0}
              precision={0}
              prefix={RP_SYMBOL}
              formatter={moneyFormatter}
              parser={moneyParser}
              style={{ width: "100%" }}
            />
          </Form.Item>
        </Form>
      </Modal>
    </PageContainer>
  );
}
