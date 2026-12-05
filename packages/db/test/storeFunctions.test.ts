/**
 * The business functions outside the sync engine take the store
 * (docs/superpowers/specs/2026-12-04-one-database-stores-design.md): holds,
 * intake, transfers, the tracker, invoices and change requests. A serial,
 * location, invoice or request of the OTHER store is "not found", and a
 * document made through one of them is numbered with ITS store's mark.
 *
 *   TEST_DATABASE_URL=postgresql://nusantara@localhost:5432/nus_od_test \
 *     pnpm --filter @nusantara/db exec vitest run test/storeFunctions.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "../src/client.js";
import { seed, SYSTEM_STAFF_ID } from "../src/seed.js";
import { acceptUnits, receiveUnit } from "../src/inbound.js";
import { appendUnitEvent } from "../src/appendUnitEvent.js";
import { searchUnits, unitTimeline } from "../src/units.js";
import { NotFoundError } from "../src/errors.js";
import { UnknownSerialError } from "../src/withUnitLocks.js";
import { createHold, listHolds, getHold } from "../src/reservations.js";
import {
  listPurchaseOrders,
  purchaseOrderDetail,
  setPurchaseOrderClosed,
} from "../src/purchaseOrders.js";
import {
  ChangeRequestError,
  approveChangeRequest,
  createChangeRequest,
  listChangeRequests,
} from "../src/changeRequests.js";
import type { StoreKey } from "../src/stores.js";

const URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";

const GS: StoreKey = "main";
const PGD: StoreKey = "store2";
const NOW = new Date("2026-12-04T03:00:00.000Z");

let db: PrismaClient;
let gsSku: string;
let gsLocation: string;
let pgdSku: string;
let pgdLocation: string;
let supplierId: string;
let seq = 0;

beforeAll(async () => {
  db = new PrismaClient({ datasourceUrl: URL });
  await db.$connect();
  await seed(db, { referenceOnly: true });
  gsSku = (await db.sku.findFirstOrThrow({ select: { id: true } })).id;
  gsLocation = (
    await db.location.findFirstOrThrow({
      where: { code: "02" },
      select: { id: true },
    })
  ).id;
  supplierId = (
    await db.supplier.create({
      data: { name: "Test Supplier", active: true, createdAt: NOW },
    })
  ).id;

  // Pagedangan's numbers count from 000001 in a fresh month: forget what an
  // earlier run of this file counted.
  const sequences = await db.$queryRaw<{ sequencename: string }[]>`
    SELECT sequencename FROM pg_sequences WHERE sequencename LIKE 'doccode\_pgd\_%'`;
  for (const { sequencename } of sequences) {
    await db.$executeRawUnsafe(`DROP SEQUENCE "${sequencename}"`);
  }

  // Pagedangan's own location, model and variant.
  const categoryId = (
    await db.category.findFirstOrThrow({ select: { id: true } })
  ).id;
  pgdLocation = (
    await db.location.create({
      data: {
        storeId: PGD,
        code: "PGD-W1",
        name: "Pagedangan",
        kind: "TOKO",
        active: true,
        sortOrder: 1,
      },
    })
  ).id;
  const model = await db.catalogModel.create({
    data: {
      storeId: PGD,
      categoryId,
      name: "Pagedangan Model",
      archived: false,
      createdAt: NOW,
    },
  });
  pgdSku = (
    await db.sku.create({
      data: {
        storeId: PGD,
        modelId: model.id,
        code: "PGD-SKU-1",
        name: "Pagedangan Mac",
        price: 10_000_000n,
        landed: 9_000_000n,
        archived: false,
        createdAt: NOW,
      },
    })
  ).id;
}, 120_000);

afterAll(async () => {
  await db.$disconnect();
});

beforeEach(async () => {
  for (const t of [
    "ChangeRequest",
    "ManualIncome",
    "UnitEvent",
    "ReservationItem",
    "Reservation",
    "Customer",
    "UnitNotePhoto",
    "UnitNote",
    "UnitAttribute",
    "Unit",
    "PurchaseOrderItem",
    "PurchaseOrder",
    "AuditLog",
  ]) {
    await db.$executeRawUnsafe(`DELETE FROM "${t}"`);
  }
});

const serial = () => `SC9${String(++seq).padStart(8, "0")}ZZ`;

/** A unit received and accepted into a store: on sale (TERSEDIA). */
async function stocked(store: StoreKey): Promise<string> {
  const s = serial();
  await db.$transaction(async (tx) => {
    await receiveUnit(tx, {
      store,
      serial: s,
      skuId: store === GS ? gsSku : pgdSku,
      buy: 1_000_000n,
      landed: 1_000_000n,
      locationId: store === GS ? gsLocation : pgdLocation,
      staffId: SYSTEM_STAFF_ID,
    });
    await acceptUnits(tx, {
      store,
      units: [{ serial: s, grade: "A", description: "ok" }],
      staffId: SYSTEM_STAFF_ID,
    });
  });
  return s;
}

async function purchaseOrder(store: StoreKey, code: string): Promise<string> {
  return (
    await db.purchaseOrder.create({
      data: {
        storeId: store,
        code,
        supplierId,
        noInvoice: true,
        status: "DIPESAN",
        orderedAt: NOW,
        subtotal: 0n,
        feesTaxPct: 0,
        feesTotal: 0n,
        total: 0n,
        locationId: store === GS ? gsLocation : pgdLocation,
        staffId: SYSTEM_STAFF_ID,
        createdAt: NOW,
      },
      select: { id: true },
    })
  ).id;
}

/** A request about a manual income of the store, with the changeset it needs. */
async function request(store: StoreKey) {
  const method = await db.paymentMethod.findFirstOrThrow({
    select: { id: true },
  });
  const income = await db.manualIncome.create({
    data: {
      storeId: store,
      reason: "SALES",
      amount: 1000n,
      date: "2026-12-04",
      methodId: method.id,
      staffId: SYSTEM_STAFF_ID,
      createdAt: NOW,
    },
    select: { id: true },
  });
  return createChangeRequest(db, {
    store,
    staffId: SYSTEM_STAFF_ID,
    kind: "DELETE",
    target: { manualIncomeId: income.id },
    label: "income",
    summary: "delete",
    note: "why",
    changeset: {
      collections: { incomes: { rows: [{ key: income.id, base: {} }] } },
    },
    now: NOW,
  });
}

describe("one store's serial from the other", () => {
  it("does not find a Gading Serpong serial from Pagedangan", async () => {
    const gs = await stocked(GS);
    const before = await db.unitEvent.count({ where: { serial: gs } });

    const attempt = db.$transaction((tx) =>
      appendUnitEvent(tx, {
        store: PGD,
        serial: gs,
        type: "DICATAT",
        staffId: SYSTEM_STAFF_ID,
      }),
    );
    await expect(attempt).rejects.toThrow(UnknownSerialError);
    await expect(attempt).rejects.toThrow(NotFoundError);
    expect(await db.unitEvent.count({ where: { serial: gs } })).toBe(before);
  });

  it("searches and shows only the store's units", async () => {
    const gs = await stocked(GS);
    const pgd = await stocked(PGD);

    expect(await searchUnits(db, PGD, { q: gs })).toEqual([]);
    expect((await searchUnits(db, GS, { q: gs })).map((u) => u.serial)).toEqual(
      [gs],
    );
    expect(
      (await searchUnits(db, PGD, { q: pgd })).map((u) => u.serial),
    ).toEqual([pgd]);
    await expect(unitTimeline(db, PGD, gs)).rejects.toThrow(NotFoundError);
    expect((await unitTimeline(db, GS, gs)).unit.serial).toBe(gs);
  });
});

describe("documents numbered with the store's mark", () => {
  it("numbers a Pagedangan hold made from the Reservations page RV-PGD-…", async () => {
    const unit = await stocked(PGD);
    const hold = await db.$transaction((tx) =>
      createHold(tx, {
        store: PGD,
        serials: [unit],
        staffId: SYSTEM_STAFF_ID,
        customer: { phone: "+6281200000001", name: "Budi" },
        source: "STAF",
        at: NOW,
      }),
    );
    expect(hold.code).toMatch(/^RV-PGD-\d{4}\/\d{2}-000001$/);
    const row = await db.reservation.findUniqueOrThrow({
      where: { id: hold.id },
      select: { storeId: true, customer: { select: { storeId: true } } },
    });
    expect(row.storeId).toBe(PGD);
    expect(row.customer?.storeId).toBe(PGD);

    const gsUnit = await stocked(GS);
    const gsHold = await db.$transaction((tx) =>
      createHold(tx, {
        store: GS,
        serials: [gsUnit],
        staffId: SYSTEM_STAFF_ID,
        customer: { phone: "+6281200000002", name: "Sari" },
        source: "STAF",
        at: NOW,
      }),
    );
    expect(gsHold.code).toMatch(/^RV-\d{4}\/\d{2}-\d{6}$/);
  });

  it("books a hold for the same phone in each store as two customers", async () => {
    const phone = "+6281200000009";
    const hold = async (store: StoreKey, name: string) => {
      const unit = await stocked(store);
      return db.$transaction((tx) =>
        createHold(tx, {
          store,
          serials: [unit],
          staffId: SYSTEM_STAFF_ID,
          customer: { phone, name },
          source: "STAF",
          at: NOW,
        }),
      );
    };
    const gs = await hold(GS, "Sari");
    const pgd = await hold(PGD, "Sari P");
    // A second hold in Pagedangan finds Pagedangan's customer again.
    const pgdAgain = await hold(PGD, "Sari P");

    const customers = await db.customer.findMany({
      where: { phone },
      orderBy: { storeId: "asc" },
      select: { id: true, storeId: true, name: true },
    });
    expect(customers.map((c) => [c.storeId, c.name])).toEqual([
      [GS, "Sari"],
      [PGD, "Sari P"],
    ]);
    const customerOf = async (id: string) =>
      (
        await db.reservation.findUniqueOrThrow({
          where: { id },
          select: { customerId: true },
        })
      ).customerId;
    expect(await customerOf(gs.id)).toBe(customers[0]!.id);
    expect(await customerOf(pgd.id)).toBe(customers[1]!.id);
    expect(await customerOf(pgdAgain.id)).toBe(customers[1]!.id);
  });

  it("numbers a Pagedangan change request CR-PGD-…, and the database refuses a Gading Serpong number on it", async () => {
    const pgd = await request(PGD);
    expect(pgd.code).toMatch(/^CR-PGD-/);
    expect((await request(GS)).code).toMatch(/^CR-\d{4}\/\d{2}-/);

    await expect(
      db.$executeRawUnsafe(
        `INSERT INTO "ChangeRequest" (id, "storeId", code, kind, label, summary, note, changeset, "requestedById", "requestedAt")
         VALUES ('cr_bad', 'store2', 'CR-2026/12-000001', 'EDIT', 'l', 's', 'n', '{}', '${SYSTEM_STAFF_ID}', now())`,
      ),
    ).rejects.toThrow(/code_store_mark/);
  });

  it("numbers a Pagedangan transfer TX-PGD-…", async () => {
    const unit = await stocked(PGD);
    const second = (
      await db.location.create({
        data: {
          storeId: PGD,
          code: "PGD-W2",
          name: "Pagedangan 2",
          kind: "GUDANG",
          active: true,
          sortOrder: 2,
        },
      })
    ).id;
    const moved = await db.$transaction((tx) =>
      appendUnitEvent(tx, {
        store: PGD,
        serial: unit,
        type: "DIPINDAH",
        staffId: SYSTEM_STAFF_ID,
        toLocationId: second,
      }),
    );
    expect(moved.code).toMatch(/^TX-PGD-\d{4}\/\d{2}-000001$/);

    const gs = await stocked(GS);
    const gsOther = (
      await db.location.findFirstOrThrow({
        where: { storeId: GS, id: { not: gsLocation } },
        select: { id: true },
      })
    ).id;
    const gsMoved = await db.$transaction((tx) =>
      appendUnitEvent(tx, {
        store: GS,
        serial: gs,
        type: "DIPINDAH",
        staffId: SYSTEM_STAFF_ID,
        toLocationId: gsOther,
      }),
    );
    expect(gsMoved.code).toMatch(/^TX-\d{4}\/\d{2}-\d{6}$/);
  });
});

describe("intake", () => {
  it("receives a unit into Pagedangan and refuses a Gading Serpong warehouse for it", async () => {
    const s = serial();
    await db.$transaction((tx) =>
      receiveUnit(tx, {
        store: PGD,
        serial: s,
        skuId: pgdSku,
        buy: 1n,
        landed: 1n,
        locationId: pgdLocation,
        staffId: SYSTEM_STAFF_ID,
      }),
    );
    expect(
      (await db.unit.findFirstOrThrow({ where: { serial: s } })).storeId,
    ).toBe(PGD);

    const other = serial();
    await expect(
      db.$transaction((tx) =>
        receiveUnit(tx, {
          store: PGD,
          serial: other,
          skuId: pgdSku,
          buy: 1n,
          landed: 1n,
          locationId: gsLocation,
          staffId: SYSTEM_STAFF_ID,
        }),
      ),
    ).rejects.toThrow(NotFoundError);
    await expect(
      db.$transaction((tx) =>
        receiveUnit(tx, {
          store: PGD,
          serial: other,
          skuId: gsSku,
          buy: 1n,
          landed: 1n,
          locationId: pgdLocation,
          staffId: SYSTEM_STAFF_ID,
        }),
      ),
    ).rejects.toThrow(NotFoundError);
    expect(await db.unit.count({ where: { serial: other } })).toBe(0);
  });

  it("refuses an invoice line of the other store on a received unit, and writes nothing", async () => {
    const gsPo = await purchaseOrder(GS, "PI-2026/12-000001");
    const gsLine = await db.purchaseOrderItem.create({
      data: {
        poId: gsPo,
        skuId: gsSku,
        produk: "x",
        qty: 1,
        unitCost: 1n,
        lineTotal: 1n,
        allocatedFee: 0n,
      },
      select: { id: true },
    });
    const pgdPo = await purchaseOrder(PGD, "PI-PGD-2026/12-000001");
    const s = serial();
    const receive = (poItemId: string, purchaseOrderId: string) =>
      db.$transaction((tx) =>
        receiveUnit(tx, {
          store: PGD,
          serial: s,
          skuId: pgdSku,
          buy: 1n,
          landed: 1n,
          locationId: pgdLocation,
          staffId: SYSTEM_STAFF_ID,
          poItemId,
          purchaseOrderId,
        }),
      );
    // Gading Serpong's line, with and without naming Pagedangan's invoice.
    await expect(receive(gsLine.id, pgdPo)).rejects.toThrow(NotFoundError);
    await expect(
      db.$transaction((tx) =>
        receiveUnit(tx, {
          store: PGD,
          serial: s,
          skuId: pgdSku,
          buy: 1n,
          landed: 1n,
          locationId: pgdLocation,
          staffId: SYSTEM_STAFF_ID,
          poItemId: gsLine.id,
        }),
      ),
    ).rejects.toThrow(NotFoundError);
    expect(await db.unit.count({ where: { serial: s } })).toBe(0);
    expect(await db.unitEvent.count({ where: { serial: s } })).toBe(0);
  });

  it("refuses a purchase order of the other store on accept", async () => {
    const gsPo = await purchaseOrder(GS, "PI-2026/12-000001");
    const pgd = await stocked(PGD);
    const before = await db.unitEvent.count({ where: { serial: pgd } });
    await expect(
      db.$transaction((tx) =>
        acceptUnits(tx, {
          store: PGD,
          units: [{ serial: pgd, grade: "B" }],
          staffId: SYSTEM_STAFF_ID,
          purchaseOrderId: gsPo,
        }),
      ),
    ).rejects.toThrow(NotFoundError);
    expect(await db.unitEvent.count({ where: { serial: pgd } })).toBe(before);
  });

  it("accepts only the store's units", async () => {
    const gs = await stocked(GS);
    await expect(
      db.$transaction((tx) =>
        acceptUnits(tx, {
          store: PGD,
          units: [{ serial: gs, grade: "B" }],
          staffId: SYSTEM_STAFF_ID,
        }),
      ),
    ).rejects.toThrow(NotFoundError);
  });
});

describe("decisions and lists", () => {
  it("decides a change request only in its own store", async () => {
    const pgd = await request(PGD);
    await expect(
      approveChangeRequest(db, {
        store: GS,
        id: pgd.id,
        staffId: SYSTEM_STAFF_ID,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      approveChangeRequest(db, {
        store: GS,
        id: pgd.id,
        staffId: SYSTEM_STAFF_ID,
      }),
    ).rejects.toBeInstanceOf(ChangeRequestError);
    expect(
      (await db.changeRequest.findUniqueOrThrow({ where: { id: pgd.id } }))
        .status,
    ).toBe("PENDING");

    // A request of the store is listed there and nowhere else.
    expect(
      (await listChangeRequests(db, { store: PGD, scope: "pending" })).map(
        (r) => r.id,
      ),
    ).toEqual([pgd.id]);
    expect(
      await listChangeRequests(db, { store: GS, scope: "pending" }),
    ).toEqual([]);
  });

  it("refuses a change request about the other store's record", async () => {
    const gsRequest = await request(GS);
    const gsIncome = gsRequest.manualIncomeId!;
    await expect(
      createChangeRequest(db, {
        store: PGD,
        staffId: SYSTEM_STAFF_ID,
        kind: "DELETE",
        target: { manualIncomeId: gsIncome },
        label: "income",
        summary: "delete",
        note: "why",
        changeset: {
          collections: { incomes: { rows: [{ key: gsIncome, base: {} }] } },
        },
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("lists only the store's purchase orders and holds", async () => {
    const gsPo = await purchaseOrder(GS, "PI-2026/12-000001");
    const pgdPo = await purchaseOrder(PGD, "PI-PGD-2026/12-000001");
    expect((await listPurchaseOrders(db, GS)).rows.map((r) => r.id)).toEqual([
      gsPo,
    ]);
    expect((await listPurchaseOrders(db, PGD)).rows.map((r) => r.id)).toEqual([
      pgdPo,
    ]);
    expect(await purchaseOrderDetail(db, PGD, gsPo)).toBeNull();
    expect((await purchaseOrderDetail(db, PGD, pgdPo))?.id).toBe(pgdPo);
    await expect(
      db.$transaction((tx) =>
        setPurchaseOrderClosed(tx, PGD, { id: gsPo, closed: true }),
      ),
    ).rejects.toThrow(NotFoundError);
    expect(
      (await db.purchaseOrder.findUniqueOrThrow({ where: { id: gsPo } }))
        .closedAt,
    ).toBeNull();

    const [a, b] = [await stocked(GS), await stocked(PGD)];
    const make = (store: StoreKey, unit: string, phone: string) =>
      db.$transaction((tx) =>
        createHold(tx, {
          store,
          serials: [unit],
          staffId: SYSTEM_STAFF_ID,
          customer: { phone, name: "X" },
          source: "STAF",
          at: NOW,
        }),
      );
    const gsHold = await make(GS, a, "+6281200000010");
    const pgdHold = await make(PGD, b, "+6281200000011");
    expect((await listHolds(db, GS)).rows.map((r) => r.id)).toEqual([
      gsHold.id,
    ]);
    expect((await listHolds(db, PGD)).rows.map((r) => r.id)).toEqual([
      pgdHold.id,
    ]);
    expect((await listHolds(db, PGD)).totalUnfiltered).toBe(1);
    await expect(getHold(db, PGD, gsHold.id)).rejects.toThrow(NotFoundError);
    expect((await getHold(db, PGD, pgdHold.id)).code).toBe(pgdHold.code);
  });
});

describe("seed into a store", () => {
  // Last in the file: the seed empties the database, fixtures included.
  it("writes the whole demo shop into Pagedangan, its documents marked", async () => {
    await seed(db, { now: NOW.getTime(), store: PGD });
    for (const [model, count] of [
      ["unit", await db.unit.count()],
      ["order", await db.order.count()],
      ["purchaseOrder", await db.purchaseOrder.count()],
      ["customer", await db.customer.count()],
      ["location", await db.location.count()],
    ] as const) {
      expect(count, model).toBeGreaterThan(0);
    }
    const rows = (
      await db.$queryRaw<{ n: bigint }[]>`
      SELECT (SELECT count(*) FROM "Unit" WHERE "storeId" <> 'store2')
           + (SELECT count(*) FROM "Order" WHERE "storeId" <> 'store2')
           + (SELECT count(*) FROM "Sku" WHERE "storeId" <> 'store2')
           + (SELECT count(*) FROM "PurchaseOrder" WHERE "storeId" <> 'store2') AS n`
    )[0]!;
    expect(rows.n).toBe(0n);
    for (const po of await db.purchaseOrder.findMany({
      select: { code: true },
    })) {
      expect(po.code).toMatch(/^PI-PGD-\d{4}\/\d{2}-\d{6}$/);
    }
    // Every machine's ledger replayed in the store.
    expect(await db.unitEvent.count()).toBeGreaterThan(0);
  }, 120_000);
});
