/**
 * Counted products — accessories — as quantities (owner decision 2026-09-19).
 *
 * A category with `tracksSerial = false` has no `Unit` rows: what a location
 * holds of one of its variants is SUM(`StockMove.qty`), and this collection is
 * that ledger. The rules it enforces, the counted half of the unit ledger's:
 *
 * - a move is only ever NEW, with one correction allowed since 2026-09-24: a
 *   `KOREKSI`'s when, why and note — the Stock Movement History's row. The
 *   app role's UPDATE on the table is those three columns and nothing else,
 *   so a quantity, a variant, a shelf or a cost is never rewritten, and the
 *   commit refuses a removal before it gets this far (`CORRECTABLE`);
 * - a move is of a COUNTED variant. A tracked one is a unit with a serial,
 *   and a quantity of it would be stock no serial accounts for;
 * - on a till, no shelf goes below zero. Every commit holds the store lock,
 *   so this is checked against everything committed before it;
 * - a sale's `TERJUAL` carries the cost the pieces left at, and that cost is
 *   added to its `OrderItem.cogs` and `Order.cogs` here, in the same
 *   transaction — the order row was written earlier in this commit, before
 *   the moves naming it existed.
 */
import type { Prisma } from "../../client.js";
import { StoreValidationError } from "../errors.js";
import {
  type Adapter,
  type RowOf,
  type WriteContext,
  blankToNull,
  instantOf,
  isoOf,
  lockRows,
  refuseRemoval,
  sameApartFrom,
} from "../context.js";
import { scopeWhere, stampOf } from "../scope.js";

const byId = (keys?: readonly string[]) =>
  keys === undefined ? {} : { id: { in: [...keys] } };

/**
 * The three things a correction to a `KOREKSI` may change (owner ask
 * 2026-09-24: *"make the movement log editable … each row is editable"*):
 * when, why and the note. The quantity is the ledger — a wrong one is put
 * right by another move, in the history like the first — and the variant,
 * the shelf and the cost are what the row IS. A move of any other type is not
 * a row of that history and takes no correction at all.
 */
const MOVE_CORRECTABLE: ReadonlySet<keyof RowOf<"stockMoves">> = new Set<
  keyof RowOf<"stockMoves">
>(["at", "reasonId", "note"]);

async function correctMove(
  ctx: WriteContext,
  base: RowOf<"stockMoves">,
  next: RowOf<"stockMoves">,
): Promise<void> {
  if (base.type !== "KOREKSI" || !sameApartFrom(base, next, MOVE_CORRECTABLE)) {
    throw new StoreValidationError(
      "Pergerakan stok hanya bisa dikoreksi waktu, alasan dan catatannya — jumlah yang salah dicatat lewat penyesuaian baru.",
      "stockMoves",
      next.id,
    );
  }
  await ctx.tx.stockMove.update({
    where: { id: next.id, storeId: ctx.store },
    data: {
      at: instantOf(next.at),
      reasonId: next.reasonId ?? null,
      note: blankToNull(next.note),
    },
  });
  ctx.touch("stockMoves", next.id);
}

export const stockMoves: Adapter<"stockMoves"> = {
  collection: "stockMoves",
  async project(tx, ctx, keys) {
    const rows = await tx.stockMove.findMany({
      where: { ...byId(keys), ...scopeWhere(ctx, "stockMoves") },
      orderBy: [{ at: "asc" }, { id: "asc" }],
      include: { staff: { select: { name: true } } },
    });
    return rows.map((m) => ({
      id: m.id,
      skuId: m.skuId,
      locationId: m.locationId,
      qty: m.qty,
      cost: m.unitCost,
      type: m.type,
      at: isoOf(m.at),
      refCode: m.refCode ?? undefined,
      poId: m.purchaseOrderId ?? undefined,
      poItemId: m.poItemId ?? undefined,
      orderId: m.orderId ?? undefined,
      orderLineId: m.orderItemId ?? undefined,
      opnameId: m.opnameSessionId ?? undefined,
      reasonId: m.reasonId ?? undefined,
      note: m.note ?? undefined,
      staff: m.staff.name,
    }));
  },
  lock: (tx, keys) => lockRows(tx, "StockMove", "id", keys),
  async write(ctx, rows) {
    const { tx } = ctx;
    const fresh: RowOf<"stockMoves">[] = [];
    const undone: RowOf<"stockMoves">[] = [];
    for (const r of rows) {
      if (r.next === undefined) {
        // An adjustment undone (2026-10-29). `stock_move_drop_adjustment` is
        // the one door, and refuses anything but a KOREKSI with a reason and
        // no order, invoice or stock-take link.
        if (r.base === undefined) throw refuseRemoval("stockMoves", r.key);
        undone.push(r.base);
        continue;
      }
      if (r.base !== undefined) {
        await correctMove(ctx, r.base, r.next);
        continue;
      }
      fresh.push(r.next);
    }
    if (undone.length > 0) {
      // Every id is a key of the changeset, which the commit's gate has
      // already refused if it named a move of the other store.
      const ids = undone.map((m) => m.id);
      const [res] = await tx.$queryRaw<{ n: number }[]>`
        SELECT stock_move_drop_adjustment(${ids}::text[]) AS n`;
      if (Number(res?.n ?? 0) !== ids.length) {
        throw refuseRemoval("stockMoves", ids[0]!);
      }
      for (const id of ids) ctx.touch("stockMoves", id);
    }
    if (fresh.length === 0 && undone.length === 0) return;

    // Counted variants only.
    const skuIds = [...new Set([...fresh, ...undone].map((m) => m.skuId))];
    const skus = await tx.sku.findMany({
      where: { id: { in: skuIds }, storeId: ctx.store },
      select: {
        id: true,
        code: true,
        model: { select: { category: { select: { tracksSerial: true } } } },
      },
    });
    const byIdSku = new Map(skus.map((s) => [s.id, s]));
    for (const m of fresh) {
      const sku = byIdSku.get(m.skuId);
      if (sku === undefined) {
        throw new StoreValidationError(
          `Produk ${m.skuId} tidak ditemukan.`,
          "stockMoves",
          m.id,
        );
      }
      // Pieces go back to a supplier; a return never brings stock in.
      if (m.type === "RETUR_SUPPLIER" && m.qty > 0) {
        throw new StoreValidationError(
          `Retur ke supplier ${sku.code} harus mengurangi stok.`,
          "stockMoves",
          m.id,
        );
      }
      if (sku.model.category?.tracksSerial !== false) {
        throw new StoreValidationError(
          `${sku.code} dicatat per serial, bukan per jumlah.`,
          "stockMoves",
          m.id,
        );
      }
    }

    const data: Prisma.StockMoveCreateManyInput[] = [];
    for (const m of fresh) {
      data.push({
        id: m.id,
        ...stampOf(ctx, "stockMoves"),
        skuId: m.skuId,
        locationId: m.locationId,
        qty: m.qty,
        unitCost: m.cost,
        type: m.type,
        at: instantOf(m.at),
        refCode: blankToNull(m.refCode),
        purchaseOrderId: m.poId ?? null,
        poItemId: m.poItemId ?? null,
        orderId: m.orderId ?? null,
        orderItemId: m.orderLineId ?? null,
        opnameSessionId: m.opnameId ?? null,
        reasonId: m.reasonId ?? null,
        note: blankToNull(m.note),
        staffId: await ctx.staffFor(m.staff),
      });
      ctx.touch("stockMoves", m.id);
    }
    await tx.stockMove.createMany({ data });

    // What a sale's pieces cost, onto its line and its order.
    const cogs = new Map<string, { orderId: string; amount: bigint }>();
    for (const m of fresh) {
      // A sold piece adds its cost to the sale; a KOREKSI naming the line
      // (Edit transaction putting pieces back, 2026-10-22) takes it off.
      if (
        (m.type !== "TERJUAL" && !(m.type === "KOREKSI" && m.qty > 0)) ||
        !m.orderLineId ||
        !m.orderId
      )
        continue;
      const held = cogs.get(m.orderLineId) ?? {
        orderId: m.orderId,
        amount: 0n,
      };
      held.amount += BigInt(-m.qty) * m.cost;
      cogs.set(m.orderLineId, held);
    }
    for (const [itemId, { orderId, amount }] of cogs) {
      await tx.orderItem.update({
        where: { id: itemId },
        data: { cogs: { increment: amount } },
      });
      await tx.order.update({
        where: { id: orderId },
        data: { cogs: { increment: amount } },
      });
    }

    // No shelf below zero — on a till. The B2Soft history is replayed a month
    // at a time and a sale can precede the purchase it came off.
    if (ctx.mode === "live") {
      const pairs = [
        ...new Set(
          [...fresh, ...undone].map((m) => `${m.skuId} ${m.locationId}`),
        ),
      ].map((k) => k.split(" ") as [string, string]);
      for (const [skuId, locationId] of pairs) {
        const held = await tx.stockMove.aggregate({
          where: { skuId, locationId, storeId: ctx.store },
          _sum: { qty: true },
        });
        if ((held._sum.qty ?? 0) < 0) {
          throw new StoreValidationError(
            `Stok ${byIdSku.get(skuId)?.code ?? skuId} tidak cukup.`,
            "stockMoves",
          );
        }
      }
    }
  },
};
