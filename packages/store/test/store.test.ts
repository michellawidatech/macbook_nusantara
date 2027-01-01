import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  applyRows,
  comparable,
  decodeRow,
  diffStore,
  encodeChangeset,
  encodeRow,
  isEmptyChangeset,
  isProvisionalCode,
  provisionalCodesIn,
  replaceStrings,
  serverSchemas,
} from "../src/index.js";

const unit = (serial: string, extra: Record<string, unknown> = {}) => ({
  serial,
  skuId: "sku-1",
  status: "TERSEDIA",
  locationId: "wh-1",
  buy: 4_000_000,
  description: "Mulus",
  poId: null,
  ...extra,
});

describe("diffStore", () => {
  it("sees nothing when the mutation changed nothing", () => {
    const units = [unit("SC02AAA11111")];
    const before = { units };
    expect(isEmptyChangeset(diffStore(before, { units }))).toBe(true);
    // A new array holding the same rows is still no change.
    expect(isEmptyChangeset(diffStore(before, { units: [...units] }))).toBe(
      true,
    );
  });

  it("carries the base with a change, and nothing with an insert", () => {
    const a = unit("SC02AAA11111");
    const b = unit("SC02BBB22222");
    const change = diffStore(
      { units: [a] },
      { units: [{ ...a, status: "TERJUAL" }, b] },
    );
    const rows = change.collections.units!.rows;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ key: a.serial, base: a });
    expect(rows[0]!.next).toMatchObject({ status: "TERJUAL" });
    expect(rows[1]).toEqual({ key: b.serial, next: b, index: 1 });
  });

  it("reports a removal with its base and no next", () => {
    const a = unit("SC02AAA11111");
    const change = diffStore({ units: [a] }, { units: [] });
    expect(change.collections.units!.rows).toEqual([
      { key: a.serial, base: a },
    ]);
  });

  it("does not call an identical copy a change", () => {
    const a = unit("SC02AAA11111");
    const change = diffStore({ units: [a] }, { units: [{ ...a }] });
    expect(isEmptyChangeset(change)).toBe(true);
  });

  it("records a new order for an ordered list even when no row changed", () => {
    const r1 = {
      id: "r1",
      category: "MacBook Air",
      grade: "A",
      conditions: [],
    };
    const r2 = {
      id: "r2",
      category: "MacBook Air",
      grade: "C",
      conditions: [],
    };
    const change = diffStore(
      { gradingRules: [r1, r2] },
      { gradingRules: [r2, r1] },
    );
    expect(change.collections.gradingRules).toEqual({
      rows: [],
      order: ["r2", "r1"],
    });
  });

  it("refuses two rows with one key", () => {
    const a = unit("SC02AAA11111");
    expect(() => diffStore({ units: [] }, { units: [a, { ...a }] })).toThrow(
      /share the key/,
    );
  });

  it("diffs singletons by value", () => {
    const settings = { batteryGoodMin: 80, batteryFairMin: 76 };
    const same = diffStore({ settings }, { settings: { ...settings } });
    expect(isEmptyChangeset(same)).toBe(true);
    const moved = diffStore(
      { settings, myWarehouseId: "wh-1" },
      { settings, myWarehouseId: "wh-2" },
    );
    expect(moved.singletons).toEqual({
      myWarehouseId: { base: "wh-1", next: "wh-2" },
    });
  });
});

describe("the wire", () => {
  it("sends money as strings and brings it back as numbers", () => {
    const row = unit("SC02AAA11111", { price: 5_750_000 });
    const wire = encodeRow("units", row);
    expect(wire).toMatchObject({ buy: "4000000", price: "5750000" });
    expect(decodeRow("units", wire)).toEqual(row);
  });

  it("gives the server BigInt", () => {
    const wire = encodeRow("units", unit("SC02AAA11111"));
    const onServer = z.decode(serverSchemas.rows.units, wire as never);
    expect(onServer.buy).toBe(4_000_000n);
  });

  it("refuses a field nobody mapped, rather than dropping it", () => {
    expect(() =>
      encodeRow("units", unit("SC02AAA11111", { colour: "gold" })),
    ).toThrow();
  });

  it("carries a purchase line whose product has not been picked yet", () => {
    // Owner report 2026-09-15: refusing this row refused the whole commit,
    // and every edit queued behind it.
    const po = {
      id: "po-1",
      code: "PI-2026/09-000001",
      supplierId: "sup-1",
      invoice: "",
      date: "2026-09-15",
      locationId: "wh-1",
      items: [{ id: "poi-1", skuId: "", serial: null, qty: 1, unitCost: 0 }],
      payments: [],
      fees: [],
      discount: 0,
      status: "ORDERED",
    };
    expect(encodeRow("pos", po)).toMatchObject({
      items: [{ skuId: "", unitCost: "0" }],
    });
  });

  it("carries an invoice's expenses and the payment that settled one", () => {
    // Owner ask 2026-09-18: an expense can be left out of COGS, and marking it
    // paid records a payment that names it.
    const po = {
      id: "po-1",
      code: "PI-2026/09-000001",
      supplierId: "sup-1",
      invoice: "INV-1",
      date: "2026-09-18",
      locationId: "wh-1",
      items: [],
      payments: [
        {
          id: "pp-1",
          method: "TUNAI",
          amount: 150_000,
          at: "2026-09-18T03:00:00.000Z",
          appliedTo: "SHIPPING",
          feeId: "fee-1",
        },
      ],
      fees: [
        {
          id: "fee-1",
          kind: "SHIPPING",
          label: "JNE",
          amount: 150_000,
          inCogs: true,
        },
        {
          id: "fee-2",
          kind: "OTHER",
          label: "Packing",
          amount: 25_000,
          inCogs: false,
        },
      ],
      discount: 0,
      status: "RECEIVED",
    };
    const wire = encodeRow("pos", po);
    expect(wire).toMatchObject({
      fees: [{ amount: "150000" }, { amount: "25000", inCogs: false }],
      payments: [{ feeId: "fee-1" }],
    });
    expect(decodeRow("pos", wire)).toEqual(po);
  });

  it("refuses an expense of a kind the schema has no word for", () => {
    expect(() =>
      encodeRow("pos", {
        id: "po-1",
        code: "PI-2026/09-000001",
        supplierId: "sup-1",
        invoice: "",
        date: "2026-09-18",
        locationId: "wh-1",
        items: [],
        payments: [],
        fees: [
          { id: "f", kind: "INSURANCE", label: "", amount: 1, inCogs: true },
        ],
        discount: 0,
        status: "ORDERED",
      }),
    ).toThrow();
  });

  it("encodes every row of a changeset, base and next", () => {
    const a = unit("SC02AAA11111");
    const change = encodeChangeset(
      diffStore({ units: [a] }, { units: [{ ...a, buy: 4_100_000 }] }),
    );
    const row = change.collections.units!.rows[0]!;
    expect(row.base).toMatchObject({ buy: "4000000" });
    expect(row.next).toMatchObject({ buy: "4100000" });
  });
});

describe("comparable", () => {
  it("treats an absent flag and a false one as the same row", () => {
    expect(comparable({ id: "p", noInvoice: false, items: [] })).toBe(
      comparable({ id: "p" }),
    );
  });

  it("still sees a real change", () => {
    expect(comparable({ active: true })).not.toBe(
      comparable({ active: false }),
    );
    expect(comparable({ total: "10" })).not.toBe(comparable({ total: "11" }));
  });
});

describe("rows back into a list", () => {
  it("replaces in place, appends the new, drops the removed", () => {
    const a = unit("A0000000001");
    const b = unit("B0000000002");
    const c = unit("C0000000003");
    const out = applyRows(
      "units",
      [a, b],
      [{ ...a, status: "TERJUAL" }, c],
      [b.serial],
    );
    expect(out.map((u) => u["serial"])).toEqual([a.serial, c.serial]);
    expect(out[0]).toMatchObject({ status: "TERJUAL" });
  });
});

describe("provisional document codes", () => {
  it("recognises one and never a real number", () => {
    expect(isProvisionalCode("SI-2026/09-Tk3x9q2a")).toBe(true);
    expect(isProvisionalCode("SI-2026/09-000031")).toBe(false);
  });

  it("finds them inside notes, and replaces every occurrence", () => {
    const row = {
      code: "SI-2026/09-Tk3x9q2a",
      note: "Bargain on SI-2026/09-Tk3x9q2a: Rp5.000.000 → Rp4.800.000",
    };
    expect([...provisionalCodesIn(row)]).toEqual(["SI-2026/09-Tk3x9q2a"]);
    expect(
      replaceStrings(row, { "SI-2026/09-Tk3x9q2a": "SI-2026/09-000031" }),
    ).toEqual({
      code: "SI-2026/09-000031",
      note: "Bargain on SI-2026/09-000031: Rp5.000.000 → Rp4.800.000",
    });
  });
});

describe("a customer is a name or a phone number (owner ask 2026-09-24)", () => {
  const customer = (extra: Record<string, unknown>) => ({
    id: "cus-1",
    createdAt: "2026-09-24T03:00:00.000Z",
    ...extra,
  });

  it("carries one recorded by number alone, and one by name alone", () => {
    expect(
      encodeRow("customers", customer({ name: "", phone: "+62811223344" })),
    ).toMatchObject({ name: "", phone: "+62811223344" });
    // The B2Soft customers: a name and no number (2026-09-13).
    expect(
      encodeRow("customers", customer({ name: "Budi", phone: "" })),
    ).toMatchObject({ name: "Budi", phone: "" });
  });

  it("refuses one with neither", () => {
    expect(() =>
      encodeRow("customers", customer({ name: " ", phone: "" })),
    ).toThrow();
  });
});

describe("service charges and supplier-return money (2026-10-26)", () => {
  const visit = {
    id: "svc-1",
    serial: "SC02AAA11111",
    fromLocationId: "wh-1",
    openedAt: "2026-10-26T03:00:00.000Z",
    arrivedAt: "2026-10-26T03:00:00.000Z",
    fees: [
      {
        id: "sf-1",
        kind: "LABOUR",
        label: "Keyboard",
        amount: 800_000,
        at: "2026-10-26T03:00:00.000Z",
        staff: "Dimas",
      },
      {
        id: "sf-2",
        kind: "SHIPPING",
        amount: 25_000,
        at: "2026-10-26T03:05:00.000Z",
        staff: "Dimas",
      },
    ],
    raisedBy: "QC",
    staff: "Dimas",
  };

  it("carries an expense's service charge, an income's and a payment's return", () => {
    const expense = {
      id: "exp-1",
      kind: "UNIT",
      amount: 800_000,
      date: "2026-10-26",
      method: "TRANSFER",
      serviceFeeId: "sf-1",
    };
    expect(decodeRow("expenses", encodeRow("expenses", expense))).toEqual(
      expense,
    );
    const income = {
      id: "inc-1",
      reason: "REFUND",
      amount: 1_000_000,
      date: "2026-10-26",
      method: "TUNAI",
      returnId: "ret-1",
    };
    expect(decodeRow("incomes", encodeRow("incomes", income))).toEqual(income);
    const po = {
      id: "po-1",
      code: "PI-2026/10-000001",
      supplierId: "sup-1",
      invoice: "",
      date: "2026-10-26",
      locationId: "wh-1",
      items: [],
      payments: [
        {
          id: "pp-1",
          method: "RETUR_SUPPLIER",
          amount: 4_000_000,
          at: "2026-10-26T03:00:00.000Z",
          inBalance: false,
          returnId: "ret-1",
        },
      ],
      fees: [],
      discount: 0,
      status: "RECEIVED",
    };
    expect(decodeRow("pos", encodeRow("pos", po))).toEqual(po);
  });

  it("diffs a charge taken off a visit as a change, and a whole visit as a removal", () => {
    const less = { ...visit, fees: [visit.fees[1]!] };
    const one = diffStore({ services: [visit] }, { services: [less] });
    expect(one.collections.services!.rows).toEqual([
      { key: "svc-1", base: visit, next: less },
    ]);
    const gone = diffStore({ services: [visit] }, { services: [] });
    expect(gone.collections.services!.rows).toEqual([
      { key: "svc-1", base: visit },
    ]);
    // Both survive the wire.
    expect(encodeChangeset(one).collections.services!.rows[0]!.next).toEqual(
      encodeRow("services", less),
    );
  });
});

describe("money outside Profit & Loss (owner 2026-12-07)", () => {
  // An old-system (B2Soft) debt settled, and the owner's own capital in or
  // out: real cash and bank movements, never income or expense.
  it.each(["SISTEM_LAMA", "MODAL"])("carries %s both ways", (category) => {
    const income = {
      id: `inc-${category}`,
      reason: category,
      amount: 50_000_000,
      date: "2026-12-07",
      method: "TRANSFER",
    };
    expect(decodeRow("incomes", encodeRow("incomes", income))).toEqual(income);
    const expense = {
      id: `exp-${category}`,
      kind: category,
      amount: 20_000_000,
      date: "2026-12-07",
      method: "TUNAI",
    };
    expect(decodeRow("expenses", encodeRow("expenses", expense))).toEqual(
      expense,
    );
  });
});

describe("a POS entry set aside on a month (owner-approved 2026-10-27)", () => {
  const month = (asides: Record<string, unknown>[]) => ({
    id: "rc-1",
    kind: "MONTHLY",
    pot: "BANK",
    periodStart: "2026-09-01",
    periodEnd: "2026-09-30",
    posBalance: 1_000_000,
    actualBalance: 1_000_000,
    status: "OPEN",
    staff: "Dina",
    createdAt: "2026-10-27T03:00:00.000Z",
    updatedAt: "2026-10-27T03:00:00.000Z",
    edits: [],
    asides,
  });
  const aside = (extra: Record<string, unknown> = {}) => ({
    id: "ra-1",
    paymentId: "pay-1",
    note: "Paid into the owner's account",
    staff: "Dina",
    at: "2026-10-27T03:00:00.000Z",
    ...extra,
  });

  it("carries one, active or withdrawn, nested on the reconciliation", () => {
    const row = month([
      aside(),
      aside({ id: "ra-2", withdrawnAt: "2026-10-27T04:00:00.000Z" }),
    ]);
    expect(
      decodeRow("reconciliations", encodeRow("reconciliations", row)),
    ).toEqual(row);
  });

  it("refuses a blank note, two money rows or none", () => {
    expect(() =>
      encodeRow("reconciliations", month([aside({ note: "  " })])),
    ).toThrow();
    expect(() =>
      encodeRow("reconciliations", month([aside({ expenseId: "e-1" })])),
    ).toThrow();
    expect(() =>
      encodeRow("reconciliations", month([aside({ paymentId: undefined })])),
    ).toThrow();
  });

  it("diffs a deleted month as the reconciliation and its lines removed (2026-10-27)", () => {
    const rec = month([aside()]);
    const line = {
      id: "sl-1",
      reconciliationId: "rc-1",
      lineNo: 1,
      date: "2026-09-02",
      description: "TRSF CR",
      amount: 1_000_000,
      status: "MATCHED",
      matches: [{ id: "sm-1", paymentId: "pay-1", reason: "EXACT" }],
    };
    const gone = encodeChangeset(
      diffStore(
        { reconciliations: [rec], statementLines: [line] },
        { reconciliations: [], statementLines: [] },
      ),
    );
    expect(gone.collections.reconciliations!.rows).toEqual([
      { key: "rc-1", base: encodeRow("reconciliations", rec) },
    ]);
    expect(gone.collections.statementLines!.rows).toEqual([
      { key: "sl-1", base: encodeRow("statementLines", line) },
    ]);
  });
});
