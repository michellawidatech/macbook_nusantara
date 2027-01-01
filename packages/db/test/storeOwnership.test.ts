/**
 * One database, two stores (docs/superpowers/specs/2026-12-04-one-database-stores-design.md):
 * the ownership table — which store a row of every Prisma model belongs to —
 * checked against the schema itself, and the lookup the sync engine's gate
 * uses to refuse an id of the other store.
 *
 * Runs against a real, migrated database (TEST_DATABASE_URL).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Prisma, PrismaClient } from "../src/client.js";
import { truncateAll } from "../src/seed.js";
import {
  OWNERSHIP,
  countRowsInStore,
  idsInOtherStore,
  storeModels,
  storeOwnedModels,
} from "../src/storeOwnership.js";

const URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://nusantara@localhost:5432/nusantara_pos_test";

let db: PrismaClient;

beforeAll(async () => {
  db = new PrismaClient({ datasourceUrl: URL });
  await db.$connect();
});

afterAll(async () => {
  await db.$disconnect();
});

const models = Prisma.dmmf.datamodel.models;
const modelOf = (name: string) => models.find((m) => m.name === name);

describe("the ownership table", () => {
  it("places every Prisma model exactly once", () => {
    expect(Object.keys(OWNERSHIP).sort()).toEqual(
      models.map((m) => m.name).sort(),
    );
  });

  it("gives every store table a storeId and every child a required foreign key to a store-owned parent", () => {
    const problems: string[] = [];
    for (const [name, own] of Object.entries(OWNERSHIP)) {
      const model = modelOf(name);
      if (model === undefined) {
        problems.push(`${name}: not a model`);
        continue;
      }
      const storeId = model.fields.find((f) => f.name === "storeId");
      if (own.kind === "store") {
        if (
          storeId === undefined ||
          storeId.kind !== "scalar" ||
          storeId.type !== "String" ||
          !storeId.isRequired ||
          storeId.isList ||
          storeId.default !== "main"
        ) {
          problems.push(
            `${name}: store, but no required storeId defaulting to "main"`,
          );
        }
        continue;
      }
      if (storeId !== undefined) {
        problems.push(`${name}: ${own.kind}, but has a storeId`);
      }
      if (own.kind !== "child") continue;
      const fk = model.fields.find((f) => f.name === own.fk);
      if (fk === undefined || fk.kind !== "scalar" || !fk.isRequired) {
        problems.push(`${name}: ${own.fk} is not a required scalar`);
      }
      const relation = model.fields.find(
        (f) =>
          f.kind === "object" &&
          f.type === own.parent &&
          (f.relationFromFields ?? []).length === 1 &&
          f.relationFromFields?.[0] === own.fk,
      );
      if (relation === undefined) {
        problems.push(`${name}: ${own.fk} is not a relation to ${own.parent}`);
      }
      const parentKind = OWNERSHIP[own.parent].kind;
      if (parentKind !== "store" && parentKind !== "child") {
        problems.push(`${name}: parent ${own.parent} is ${parentKind}`);
      }
    }
    expect(problems).toEqual([]);
    // Every chain of children ends at a store table.
    for (const name of storeOwnedModels()) {
      let at: Prisma.ModelName = name;
      for (let hops = 0; OWNERSHIP[at].kind === "child"; hops++) {
        expect(hops).toBeLessThan(10);
        const own = OWNERSHIP[at];
        if (own.kind === "child") at = own.parent;
      }
      expect(storeModels()).toContain(at);
    }
  });
});

describe("idsInOtherStore", () => {
  const LOC = "own_loc";
  const STAFF = "own_staff";
  const CAT = "own_cat";
  const MODEL = "own_model";
  const SKU = "own_sku";
  const UNIT = "own_unit";
  const EVENT = "own_event";
  const NOTE = "own_note";
  const PHOTO = "own_photo";

  beforeEach(async () => {
    await truncateAll(db);
    // All of Gading Serpong's (`main`, the column default).
    await db.$executeRawUnsafe(
      `INSERT INTO "Location" (id, code, name, kind, active, "sortOrder")
       VALUES ($1,'TOKO-1','Toko Utama','TOKO',true,1)`,
      LOC,
    );
    await db.$executeRawUnsafe(
      `INSERT INTO "Staff" (id, username, name, role, "canApprove", active, "passwordHash", "createdAt")
       VALUES ($1,'kasir','Kasir','STAFF',false,true,'x',now())`,
      STAFF,
    );
    await db.$executeRawUnsafe(
      `INSERT INTO "Category" (id, name, "sortOrder", "marginMode", "marginMin", "marginMax", "createdAt")
       VALUES ($1,'Laptop',1,'PCT',10,50,now())`,
      CAT,
    );
    await db.$executeRawUnsafe(
      `INSERT INTO "CatalogModel" (id, "categoryId", name, archived, "createdAt")
       VALUES ($1,$2,'MacBook Air M1',false,now())`,
      MODEL,
      CAT,
    );
    await db.$executeRawUnsafe(
      `INSERT INTO "Sku" (id, "modelId", code, name, price, landed, archived, "createdAt")
       VALUES ($1,$2,'SKU-1','MacBook Air M1 8/256',12000000,9000000,false,now())`,
      SKU,
      MODEL,
    );
    await db.$executeRawUnsafe(
      `INSERT INTO "Unit" (id, serial, "skuId", status, "locationId", buy, landed, "intakeAt", version)
       VALUES ($1,'SER-001',$2,'TERSEDIA',$3,9000000,9000000,now(),1)`,
      UNIT,
      SKU,
      LOC,
    );
    await db.$executeRawUnsafe(
      `INSERT INTO "UnitEvent" (id, "unitId", serial, seq, type, at, "toStatus", "costDelta", "staffId")
       VALUES ($1,$2,'SER-001',1,'DITERIMA',now(),'TERSEDIA',0,$3)`,
      EVENT,
      UNIT,
      STAFF,
    );
    await db.$executeRawUnsafe(
      `INSERT INTO "UnitNote" (id, "unitId", serial, body, "staffId", at)
       VALUES ($1,$2,'SER-001','lecet di sudut',$3,now())`,
      NOTE,
      UNIT,
      STAFF,
    );
    await db.$executeRawUnsafe(
      `INSERT INTO "UnitNotePhoto" (id, "noteId", url, "sortOrder")
       VALUES ($1,$2,'/photos/a.jpg',1)`,
      PHOTO,
      NOTE,
    );
  });

  it("finds a row of the other store by id, through its parents", async () => {
    const ids = [UNIT, EVENT, PHOTO];
    const found = await idsInOtherStore(db, "store2", ids);
    expect(found).toEqual(
      expect.arrayContaining([
        { model: "Unit", id: UNIT },
        { model: "UnitEvent", id: EVENT },
        { model: "UnitNotePhoto", id: PHOTO },
      ]),
    );
    expect(found).toHaveLength(3);
    expect(await idsInOtherStore(db, "main", ids)).toEqual([]);
    expect(await idsInOtherStore(db, "store2", [])).toEqual([]);

    // The same chains count a store's rows.
    const main = await countRowsInStore(db, "main");
    expect(Object.keys(main).sort()).toEqual(storeOwnedModels().sort());
    expect(main).toMatchObject({
      Location: 1,
      Sku: 1,
      Unit: 1,
      UnitEvent: 1,
      UnitNotePhoto: 1,
      Order: 0,
    });
    const pgd = await countRowsInStore(db, "store2");
    expect(Object.values(pgd).every((n) => n === 0)).toBe(true);
  });
});
