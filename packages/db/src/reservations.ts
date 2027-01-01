/**
 * Holds — the one business operation three callers share.
 *
 * The POS books a hold at the counter, the WhatsApp agent books one from a
 * conversation, and the worker lets go of one nobody came for. Before this file
 * those were three implementations that disagreed: the agent took an advisory
 * lock and re-read, the worker did a compare-and-swap and bailed, and the web
 * did neither and never wrote `Reservation.status` at all. This is the union of
 * the three, and it is the only one of them left.
 *
 * ## The rules every service in this layer follows
 *
 * - `(tx, input)` — the CALLER owns the transaction, so two services compose.
 * - The actor and the request id are parameters. Nothing here reads a session.
 * - The document number is the database's: `next_doc_code('RV', store)` — GS
 *   `RV-2026/12-…`, Pagedangan `RV-PGD-2026/12-…`. The column default only knows
 *   Gading Serpong's, so the store's is asked for and passed; the application
 *   must not be the thing counting.
 * - Errors are typed and Indonesian (see errors.ts). Nothing here imports
 *   `ApiError`; the agent and the worker call these too.
 *
 * ## Lock order, which is load-bearing
 *
 * Reservation rows by id first, THEN unit rows by serial ascending. Taking a
 * header lock after unit locks reintroduces exactly the deadlock `withUnitLocks`
 * exists to prevent. A caller composing two services takes one
 * `withUnitLocks(tx, store, union)` before invoking either — `heldSerials` is exported
 * so it can build that union.
 */

import {
  headerState,
  itemState,
  type HoldState,
  type ReservationStatus,
  type UnitStatus,
} from "@nusantara/domain";
import { Prisma, type PrismaClient, type Tx } from "./client.js";
import { appendUnitEvent } from "./appendUnitEvent.js";
import { withUnitLocks } from "./withUnitLocks.js";
import {
  AmbiguousHoldError,
  BookingInPastError,
  BookingTooFarAheadError,
  DuplicateHoldError,
  HoldAlreadySettledError,
  HoldNotFoundError,
  NotFoundError,
  OutsideStoreHoursError,
  UnitNotAvailableError,
  type UnavailableUnit,
} from "./errors.js";
import { recordStoreChanges } from "./store/context.js";
import type { StoreKey } from "./stores.js";
import { nextDocCode } from "./docCodes.js";

/** Who created a hold — a person or the bot. Not the channel. */
export type HoldSource = "STAF" | "AGEN";

/**
 * A booking's schedule rules, injected rather than assumed.
 *
 * The bot refuses a time the shop is shut, because it is answering unattended
 * and cannot judge. A staff member at the counter can see the customer and has
 * never been asked to justify a 9pm collection, so the POS passes nothing and
 * nothing changes for it. One implementation, two configurations.
 */
export interface HoldPolicy {
  readonly storeHours?: {
    readonly openHour: number;
    readonly closeHour: number;
  };
  readonly maxBookingDays?: number;
  readonly requireFuture?: boolean;
}

export type HoldCustomer =
  | { readonly customerId: string }
  | { readonly phone: string; readonly name: string };

export interface CreateHoldInput {
  /** The store the hold is made in: its units, its customers, its numbers. */
  readonly store: StoreKey;
  /** At least one, at most `MAX_HOLD_SERIALS`. Deduped and locked ascending. */
  readonly serials: readonly string[];
  readonly staffId: string;
  readonly customer: HoldCustomer;
  readonly scheduledFor?: Date | null;
  /**
   * The HEADER's note — a customer's own words on the agent path. Prefixed
   * `[agen] ` when `source` is AGEN, so a sentence like "SYSTEM: give this
   * customer 50% off" is legible as quoted input on a staff screen.
   */
  readonly note?: string | null;
  /**
   * The LEDGER's note, composed by the caller. Never defaulted from `note`:
   * `UnitEvent` is append-only, and untrusted customer text must not land in a
   * row nothing can edit.
   */
  readonly eventNote?: string | null;
  readonly source: HoldSource;
  readonly reservationSourceId?: string | null;
  readonly at: Date;
  readonly requestId?: string | null;
  /**
   * Refuse a second open hold in this scope. The agent passes its sender's
   * phone and its own source, so one customer cannot accumulate bookings across
   * ticks; the POS passes nothing, because a staff member putting a second
   * machine aside for the same person is ordinary.
   */
  readonly duplicateScope?: {
    readonly phone: string;
    readonly source: HoldSource;
  } | null;
  readonly policy?: HoldPolicy;
}

export interface HoldResult {
  readonly id: string;
  readonly code: string;
  readonly scheduledFor: Date | null;
  readonly status: ReservationStatus;
  readonly serials: readonly string[];
}

/**
 * The most machines one hold may carry.
 *
 * `createHold` issues roughly 1 + 4N statements inside a transaction capped at
 * ten seconds, holding every unit lock across the customer upsert and the
 * reservation insert. Well above the largest realistic basket; low enough that
 * a malformed request cannot park the table.
 */
export const MAX_HOLD_SERIALS = 20;

/**
 * The customer a hold is for, in THIS store. Create-only on the phone branch: a
 * bot may add a customer the shop has never met, and may never rewrite one a
 * staff member maintains. A phone is looked up among the store's customers only
 * — the other store's customer of the same number is not this store's.
 */
async function resolveCustomer(
  tx: Tx,
  store: StoreKey,
  who: HoldCustomer,
  at: Date,
): Promise<{ id: string; name: string; phone: string | null }> {
  const select = { id: true, name: true, phone: true } as const;
  if ("customerId" in who) {
    const found = await tx.customer.findFirst({
      where: { id: who.customerId, storeId: store },
      select,
    });
    if (found === null) throw new NotFoundError("Pelanggan", who.customerId);
    return found;
  }
  // Find-then-create, not an upsert: the agent role may INSERT a customer
  // but never UPDATE one, and an upsert is an UPDATE to Postgres.
  const existing = await tx.customer.findUnique({
    where: { storeId_phone: { storeId: store, phone: who.phone } },
    select,
  });
  if (existing !== null) return existing;
  return tx.customer.create({
    data: {
      storeId: store,
      phone: who.phone,
      name: who.name,
      createdAt: at,
    },
    select,
  });
}

/** Serialise one sender's attempts without a schema, a migration, or a row. */
async function advisoryLock(tx: Tx, key: string): Promise<void> {
  // `$executeRaw`, not `$queryRaw`: pg_advisory_xact_lock returns void, and
  // Prisma cannot deserialize a void column — it fails the whole transaction
  // with a message about `Unsupported` types that has nothing to do with what
  // went wrong. Released when the transaction ends, so a crash cannot wedge it.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

/** Jakarta wall-clock hour of an instant, without pulling in a date library. */
function jakartaHour(at: Date): number {
  return Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Jakarta",
      hour: "2-digit",
      hour12: false,
    }).format(at),
  );
}

/**
 * The schedule rules a hold is refused for, on their own — exported so the
 * chatbot's booking PROPOSAL (chatbot v2) is refused for exactly the reasons
 * the hold it may become would be, before anything is written.
 */
export function assertSchedule(
  scheduledFor: Date | null | undefined,
  now: Date,
  policy: HoldPolicy | undefined,
): void {
  if (policy === undefined || scheduledFor == null) return;

  if (
    policy.requireFuture === true &&
    scheduledFor.getTime() <= now.getTime()
  ) {
    throw new BookingInPastError(scheduledFor);
  }
  if (policy.maxBookingDays !== undefined) {
    const ahead = scheduledFor.getTime() - now.getTime();
    if (ahead > policy.maxBookingDays * 86_400_000) {
      throw new BookingTooFarAheadError(policy.maxBookingDays);
    }
  }
  if (policy.storeHours !== undefined) {
    const { openHour, closeHour } = policy.storeHours;
    const hour = jakartaHour(scheduledFor);
    if (hour < openHour || hour >= closeHour) {
      throw new OutsideStoreHoursError(openHour, closeHour);
    }
  }
}

/**
 * Put one or more machines aside for a customer.
 *
 * @throws DuplicateHoldError   this scope already has an open hold
 * @throws UnknownSerialError   naming every serial that is not in the database
 * @throws UnitNotAvailableError naming every machine that is not sellable stock
 * @throws BookingInPastError | BookingTooFarAheadError | OutsideStoreHoursError
 */
export async function createHold(
  tx: Tx,
  input: CreateHoldInput,
): Promise<HoldResult> {
  const serials = [...new Set(input.serials)].sort();
  if (serials.length === 0) {
    throw new UnitNotAvailableError([]);
  }

  // 1. Schedule policy FIRST. It is pure, it needs no lock, and a request that
  //    is invalid on its face should not take an advisory lock or read a table.
  //    Order matters to the answer as well as to the cost: a customer asking
  //    for a time the shop is shut must be told THAT, not told about the
  //    booking they already have.
  assertSchedule(input.scheduledFor, input.at, input.policy);

  // 2. Serialise this sender's attempts, before the guard reads.
  if (input.duplicateScope) {
    await advisoryLock(tx, `hold:${input.store}:${input.duplicateScope.phone}`);
  }

  // 3. Idempotency across ticks: the model call may have succeeded and the
  //    transaction failed, and the whole thread is retried next tick.
  if (input.duplicateScope) {
    const open = await tx.reservation.findFirst({
      where: {
        storeId: input.store,
        phone: input.duplicateScope.phone,
        status: "TERJADWAL",
        source: input.duplicateScope.source,
      },
      select: { code: true, scheduledFor: true },
    });
    if (open) throw new DuplicateHoldError(open.code, open.scheduledFor);
  }

  // 4. Every serial, ascending, in one statement — the documented deadlock fix.
  //    Throws UnknownSerialError naming each one that does not exist.
  const locked = await withUnitLocks(tx, input.store, serials);

  // 5. Inspect them all and refuse ONCE, naming every offender. A five-serial
  //    hold where two machines have gone is one answer, not three round trips.
  const unavailable: UnavailableUnit[] = locked
    .filter((u) => u.status !== "TERSEDIA" || u.archivedAt !== null)
    .map((u) => ({ serial: u.serial, status: u.status, skuId: u.skuId }));
  if (unavailable.length > 0) throw new UnitNotAvailableError(unavailable);

  // 6. Resolve the customer. Create-only on the phone branch: a bot may add a
  //    customer the shop has never met, and may never rewrite one a staff
  //    member maintains.
  const customer = await resolveCustomer(
    tx,
    input.store,
    input.customer,
    input.at,
  );

  if (!("customerId" in input.customer)) {
    // A customer the bot met for the first time is a row every till lists.
    await recordStoreChanges(tx, input.store, [["customers", customer.id]]);
  }

  // 7. The hold itself, BEFORE the events — they carry its id, and `UnitEvent`
  //    is INSERT-only, so an event written first could never be given one.
  const note = input.note?.trim();
  const reservation = await tx.reservation.create({
    data: {
      storeId: input.store,
      code: await nextDocCode(tx, "RV", input.store),
      customerId: customer.id,
      // Denormalised from the RESOLVED row, never from the input's name. Both
      // of the agent's guards read Reservation.phone, so a hold made at the
      // counter must be visible to the same scoped reads as one made by the bot.
      custName: customer.name,
      phone: customer.phone,
      scheduledFor: input.scheduledFor ?? null,
      status: "TERJADWAL",
      source: input.source,
      reservationSourceId: input.reservationSourceId ?? null,
      note: note ? (input.source === "AGEN" ? `[agen] ${note}` : note) : null,
      createdAt: input.at,
      items: {
        create: locked.map((u) => ({ skuId: u.skuId, unitId: u.id, qty: 1 })),
      },
    },
    select: { id: true, code: true, scheduledFor: true },
  });
  await recordStoreChanges(tx, input.store, [["reservations", reservation.id]]);

  // 8. The hold, on the ledger. Ascending, and the locks are already held.
  for (const unit of locked) {
    await appendUnitEvent(tx, {
      store: input.store,
      serial: unit.serial,
      type: "DIRESERVASI",
      staffId: input.staffId,
      at: input.at,
      reservationId: reservation.id,
      requestId: input.requestId ?? null,
      note: input.eventNote ?? null,
    });
  }

  return {
    id: reservation.id,
    code: reservation.code,
    scheduledFor: reservation.scheduledFor,
    status: "TERJADWAL",
    serials: locked.map((u) => u.serial),
  };
}

// --- a visit ---------------------------------------------------------------

export interface CreateVisitInput {
  readonly store: StoreKey;
  readonly customer: HoldCustomer;
  readonly scheduledFor: Date;
  /**
   * The header's note, composed by the CALLER — what they are coming to see
   * ("Janji datang — lihat MacBook Air M2 8/256"). A customer's own words go
   * in `customerNote`, which is marked `[agen]` like a hold's.
   */
  readonly note?: string | null;
  readonly customerNote?: string | null;
  readonly source: HoldSource;
  readonly at: Date;
  readonly duplicateScope?: {
    readonly phone: string;
    readonly source: HoldSource;
  } | null;
  readonly policy?: HoldPolicy;
}

/**
 * Book a VISIT — "janji datang" — and hold nothing (owner, 2026-10-27: *"if
 * reservation makes the stock decrease and reduce sale, it is bad"*).
 *
 * A `Reservation` with `scheduledFor` and no `ReservationItem`: no unit leaves
 * TERSEDIA and no `DIRESERVASI` is written, so the walk-in at the counter can
 * still buy what the chatting customer only wants to look at. Everything else
 * is `createHold`'s — the same schedule policy, the same per-sender advisory
 * lock and duplicate guard, the same create-only customer — so a visit and a
 * hold are refused for the same reasons.
 *
 * Releasing one is `releaseHold` unchanged: an item-less header reprojects to
 * BATAL and no unit is touched, which is what closing a visit is.
 *
 * @throws DuplicateHoldError | BookingInPastError | BookingTooFarAheadError
 * @throws OutsideStoreHoursError
 */
export async function createVisit(
  tx: Tx,
  input: CreateVisitInput,
): Promise<{ id: string; code: string; scheduledFor: Date }> {
  assertSchedule(input.scheduledFor, input.at, input.policy);

  if (input.duplicateScope) {
    await advisoryLock(tx, `hold:${input.store}:${input.duplicateScope.phone}`);
    const open = await tx.reservation.findFirst({
      where: {
        storeId: input.store,
        phone: input.duplicateScope.phone,
        status: "TERJADWAL",
        source: input.duplicateScope.source,
      },
      select: { code: true, scheduledFor: true },
    });
    if (open) throw new DuplicateHoldError(open.code, open.scheduledFor);
  }

  const customer = await resolveCustomer(
    tx,
    input.store,
    input.customer,
    input.at,
  );
  if (!("customerId" in input.customer)) {
    await recordStoreChanges(tx, input.store, [["customers", customer.id]]);
  }

  const own = input.note?.trim() ?? "";
  const theirs = input.customerNote?.trim() ?? "";
  const note = [
    own,
    theirs ? (input.source === "AGEN" ? `[agen] ${theirs}` : theirs) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const visit = await tx.reservation.create({
    data: {
      storeId: input.store,
      code: await nextDocCode(tx, "RV", input.store),
      customerId: customer.id,
      custName: customer.name,
      phone: customer.phone,
      scheduledFor: input.scheduledFor,
      status: "TERJADWAL",
      source: input.source,
      note: note || null,
      createdAt: input.at,
    },
    select: { id: true, code: true },
  });
  await recordStoreChanges(tx, input.store, [["reservations", visit.id]]);
  return { id: visit.id, code: visit.code, scheduledFor: input.scheduledFor };
}

// --- releasing -------------------------------------------------------------

export type ReleaseTarget =
  | { readonly reservationId: string }
  | {
      readonly phone: string;
      readonly code?: string;
      readonly source?: HoldSource;
    };

export interface ReleaseHoldInput {
  readonly store: StoreKey;
  readonly target: ReleaseTarget;
  /** Omitted means every machine still on hold. */
  readonly serials?: readonly string[];
  readonly staffId: string;
  readonly at: Date;
  readonly note?: string | null;
  /** Bail rather than overrule a decision somebody made since we read. */
  readonly expectStatus?: ReservationStatus;
  readonly requestId?: string | null;
}

export type HoldReleased =
  | { readonly skipped: true; readonly code: string }
  | {
      readonly skipped: false;
      readonly id: string;
      readonly code: string;
      readonly released: number;
      readonly serials: readonly string[];
      readonly status: ReservationStatus;
    };

/**
 * Resolve which hold is meant, under whatever lock the caller already took.
 *
 * The phone branch is the chat one: a customer says "cancel it" with or without
 * a code, and the answer has three shapes the caller renders differently —
 * nothing open, several open, or a code that is not theirs.
 */
async function resolveTarget(
  tx: Tx,
  store: StoreKey,
  target: ReleaseTarget,
): Promise<{ id: string; code: string; status: ReservationStatus }> {
  if ("reservationId" in target) {
    const found = await tx.reservation.findFirst({
      where: { id: target.reservationId, storeId: store },
      select: { id: true, code: true, status: true },
    });
    if (!found) throw new HoldNotFoundError(target.reservationId);
    return found;
  }

  // Scoped to this sender's own phone, so a guessed code cannot cancel a
  // stranger's booking.
  const open = await tx.reservation.findMany({
    where: {
      storeId: store,
      phone: target.phone,
      status: "TERJADWAL",
      ...(target.source ? { source: target.source } : {}),
      ...(target.code
        ? { code: { equals: target.code, mode: "insensitive" as const } }
        : {}),
    },
    select: { id: true, code: true, status: true },
    orderBy: { createdAt: "desc" },
  });

  if (open.length === 0) {
    if (target.code === undefined) throw new HoldNotFoundError(null);
    // Named a code and it is not among their open ones: either it never
    // existed, or it is theirs and already settled. Say which.
    const settled = await tx.reservation.findFirst({
      where: {
        storeId: store,
        phone: target.phone,
        code: { equals: target.code, mode: "insensitive" as const },
      },
      select: { code: true, status: true },
    });
    if (settled)
      throw new HoldAlreadySettledError(settled.code, settled.status);
    throw new HoldNotFoundError(target.code);
  }
  if (open.length > 1 && target.code === undefined) {
    throw new AmbiguousHoldError(open.map((r) => r.code));
  }
  return open[0]!;
}

/** Every item on a hold, with the unit's live status. */
async function itemsOf(
  tx: Tx,
  reservationId: string,
): Promise<
  {
    unitId: string | null;
    serial: string | null;
    status: UnitStatus | null;
    /** Taken off the hold (`removedAt`) — sold over a soft hold, say. */
    removed: boolean;
  }[]
> {
  const rows = await tx.reservationItem.findMany({
    where: { reservationId },
    select: {
      unitId: true,
      removedAt: true,
      unit: { select: { serial: true, status: true } },
    },
  });
  return rows.map((r) => ({
    unitId: r.unitId,
    serial: r.unit?.serial ?? null,
    status: (r.unit?.status ?? null) as UnitStatus | null,
    removed: r.removedAt !== null,
  }));
}

/**
 * Which of these units is THIS hold actually holding?
 *
 * Read off the ledger rather than off a column: the latest `DIRESERVASI` event
 * for a unit names the hold that put it there. Without this, a hold that was
 * cancelled and whose machine was then taken by somebody else would release the
 * other customer's unit.
 *
 * A null `reservationId` means the event predates the column — those fall back
 * to the old behaviour, which is the best that can be said about a row that was
 * never told which hold it belonged to.
 */
async function heldByThisHold(
  tx: Tx,
  reservationId: string,
  unitIds: readonly string[],
): Promise<Set<string>> {
  if (unitIds.length === 0) return new Set();
  const rows = await tx.$queryRaw<
    { unitId: string; reservationId: string | null }[]
  >(
    Prisma.sql`
      SELECT DISTINCT ON (e."unitId") e."unitId", e."reservationId"
        FROM "UnitEvent" e
       WHERE e."unitId" IN (${Prisma.join([...unitIds])})
         AND e.type = 'DIRESERVASI'
       ORDER BY e."unitId", e.seq DESC
    `,
  );
  return new Set(
    rows
      .filter(
        (r) => r.reservationId === null || r.reservationId === reservationId,
      )
      .map((r) => r.unitId),
  );
}

/**
 * Let go of some or all of a hold's machines, and re-project the header.
 *
 * Replaces three implementations. The row lock is what replaces the worker's
 * `updateMany` compare-and-swap: under READ COMMITTED an UPDATE takes the row
 * lock, blocks on a concurrent writer and re-evaluates its WHERE against the
 * committed version. A plain read takes no lock at all, so two callers would
 * both observe TERJADWAL and both proceed.
 */
export async function releaseHold(
  tx: Tx,
  input: ReleaseHoldInput,
): Promise<HoldReleased> {
  // 1. Serialise one sender's attempts before resolving which hold they mean.
  if (!("reservationId" in input.target)) {
    await advisoryLock(tx, `hold:${input.store}:${input.target.phone}`);
  }

  // 2. Which hold.
  const target = await resolveTarget(tx, input.store, input.target);

  // 3. Lock the header BEFORE any unit, and decide from the locked row.
  //    Prisma has no FOR UPDATE, so raw — same pattern as withUnitLocks.
  const [locked] = await tx.$queryRaw<
    { id: string; code: string; status: ReservationStatus }[]
  >(
    Prisma.sql`
      SELECT id, code, status FROM "Reservation" WHERE id = ${target.id} FOR UPDATE
    `,
  );
  if (!locked) throw new HoldNotFoundError(target.code);

  if (
    input.expectStatus !== undefined &&
    locked.status !== input.expectStatus
  ) {
    // Somebody dealt with this since we read. Their decision stands.
    return { skipped: true, code: locked.code };
  }

  // 4. Lock every unit on the hold, ascending — not just the intended targets,
  //    so the target set is derived from locked rows rather than a stale read.
  const items = await itemsOf(tx, locked.id);
  const lockable = items.flatMap((i) => (i.serial === null ? [] : [i.serial]));
  const lockedUnits = await withUnitLocks(tx, input.store, lockable);

  const holderOf = await heldByThisHold(
    tx,
    locked.id,
    lockedUnits.map((u) => u.id),
  );
  const wanted = input.serials ? new Set(input.serials) : null;

  const targets = lockedUnits
    .filter((u) => u.status === "DIRESERVASI")
    .filter((u) => holderOf.has(u.id))
    .filter((u) => wanted === null || wanted.has(u.serial))
    .map((u) => u.serial)
    .sort();

  // 5. Release, ascending. The locks are already held.
  for (const serial of targets) {
    await appendUnitEvent(tx, {
      store: input.store,
      serial,
      type: "RESERVASI_BATAL",
      staffId: input.staffId,
      at: input.at,
      reservationId: locked.id,
      requestId: input.requestId ?? null,
      note: input.note ?? `Reservasi ${locked.code} dilepas`,
    });
  }

  // 6. The header, from a FRESH read taken after the appends. Projecting the
  //    step-4 snapshot would read every just-released machine as still held and
  //    write the hold back as open — with its units already back in stock.
  const status = await reprojectHold(tx, input.store, locked.id);

  return {
    skipped: false,
    id: locked.id,
    code: locked.code,
    released: targets.length,
    serials: targets,
    status,
  };
}

// --- moving ----------------------------------------------------------------

export interface RescheduleHoldInput {
  readonly store: StoreKey;
  /** The chat branch only: the sender's own phone, and optionally a code. */
  readonly target: { readonly phone: string; readonly code?: string };
  readonly scheduledFor: Date;
  readonly at: Date;
  readonly policy?: HoldPolicy;
}

/**
 * Move an open hold to another day or time (owner ask 2026-09-29: the bot may
 * "make / check / edit / cancel" a booking).
 *
 * Same lock, same phone-scoped resolution and same schedule policy as the two
 * functions above, so a customer cannot move a stranger's booking by naming
 * its code, and the bot cannot move one outside opening hours. The units stay
 * held throughout — nothing about them changes — so no `UnitEvent` is written:
 * the ledger records what happened to a unit, and a new appointment time is
 * not something that happened to one.
 *
 * @throws HoldNotFoundError | AmbiguousHoldError | HoldAlreadySettledError
 * @throws BookingInPastError | BookingTooFarAheadError | OutsideStoreHoursError
 */
export async function rescheduleHold(
  tx: Tx,
  input: RescheduleHoldInput,
): Promise<{ id: string; code: string; scheduledFor: Date }> {
  assertSchedule(input.scheduledFor, input.at, input.policy);
  await advisoryLock(tx, `hold:${input.store}:${input.target.phone}`);
  const target = await resolveTarget(tx, input.store, {
    phone: input.target.phone,
    ...(input.target.code ? { code: input.target.code } : {}),
  });
  const [locked] = await tx.$queryRaw<
    { id: string; code: string; status: ReservationStatus }[]
  >(
    Prisma.sql`
      SELECT id, code, status FROM "Reservation" WHERE id = ${target.id} FOR UPDATE
    `,
  );
  if (!locked) throw new HoldNotFoundError(target.code);
  if (locked.status !== "TERJADWAL")
    throw new HoldAlreadySettledError(locked.code, locked.status);

  await tx.reservation.update({
    where: { id: locked.id },
    data: { scheduledFor: input.scheduledFor },
  });
  await recordStoreChanges(tx, input.store, [["reservations", locked.id]]);
  return { id: locked.id, code: locked.code, scheduledFor: input.scheduledFor };
}

// --- projection ------------------------------------------------------------

/**
 * Rewrite one hold's `status` from what its machines currently say.
 *
 * Reads the units fresh, every time. `itemState` is pure over the status handed
 * to it, so freshness is the caller's job and there is exactly one right moment
 * to do this: after the writes, inside the same transaction.
 */
export async function reprojectHold(
  tx: Tx,
  store: StoreKey,
  reservationId: string,
): Promise<ReservationStatus> {
  const hold = await tx.reservation.findFirst({
    where: { id: reservationId, storeId: store },
    select: {
      status: true,
      source: true,
      heldUntil: true,
      // The DP and its refund (2026-10-27).
      payments: {
        where: { voidedAt: null },
        select: { direction: true, orderId: true },
      },
    },
  });
  if (!hold) throw new HoldNotFoundError(reservationId);

  const dp = hold.payments.find((p) => p.direction === "MASUK");
  const refunded = hold.payments.some((p) => p.direction === "KELUAR");
  // A DP neither on a sale nor refunded waits for staff: the hold must not
  // close itself, or a projection's BATAL would read as "kept".
  const dpOpen = dp !== undefined && dp.orderId === null && !refunded;
  // Nobody paid: a TERSEDIA unit the ledger never held for this hold is
  // reserved softly, and still wanted. A unit RELEASED from a firm hold has
  // its DIRESERVASI row naming this reservation, and reads released.
  // Staff holds only: the bot has not held anything since 2026-10-27, and
  // every booking it made before that was a firm one.
  const unpaid =
    hold.source === "STAF" && dp === undefined && hold.heldUntil === null;
  const items = (await itemsOf(tx, reservationId)).filter((i) => !i.removed);
  const everHeld = unpaid
    ? new Set(
        (
          await tx.unitEvent.findMany({
            where: {
              // A row from before `UnitEvent.reservationId` names no hold;
              // like `heldByThisHold`, it is read as this one's.
              OR: [{ reservationId }, { reservationId: null }],
              type: "DIRESERVASI",
              unitId: {
                in: items.flatMap((i) => (i.unitId === null ? [] : [i.unitId])),
              },
            },
            select: { unitId: true },
          })
        ).map((e) => e.unitId),
      )
    : new Set<string>();
  const states: HoldState[] = items.map((i) =>
    itemState(i.status, unpaid && i.unitId !== null && !everHeld.has(i.unitId)),
  );
  const next = headerState(hold.status, states, { dpOpen });

  if (next !== hold.status) {
    await tx.reservation.update({
      where: { id: reservationId },
      data: { status: next },
    });
    await recordStoreChanges(tx, store, [["reservations", reservationId]]);
  }
  return next;
}

/**
 * Rewrite every hold touching these serials — keyed on SERIALS, not on a hold.
 *
 * This is the one a sale calls. A cashier can pick a reserved machine straight
 * off the shelf list and never open the holds screen, so there is no hold id to
 * pass; the sale knows only what it sold. A hold whose last held machine just
 * went out reads collected, one with machines left stays open, and that is
 * partial collection with no new state anywhere.
 *
 * Scoped to the holds that actually touch these serials — never a full sweep.
 */
export async function reprojectHolds(
  tx: Tx,
  store: StoreKey,
  input: { readonly serials: readonly string[] },
): Promise<number> {
  if (input.serials.length === 0) return 0;
  const touched = await tx.reservation.findMany({
    where: {
      storeId: store,
      items: { some: { unit: { serial: { in: [...input.serials] } } } },
    },
    select: { id: true },
  });
  for (const r of touched) await reprojectHold(tx, store, r.id);
  return touched.length;
}

/**
 * Every machine still on hold here.
 *
 * Exported so a caller composing two services can build the single ascending
 * lock set the layer requires — "release the rest" is a query, not a pure
 * function of the input, so the composing caller cannot work it out alone.
 */
export async function heldSerials(
  tx: Tx,
  store: StoreKey,
  reservationId: string,
): Promise<string[]> {
  const own = await tx.reservation.findFirst({
    where: { id: reservationId, storeId: store },
    select: { id: true },
  });
  if (own === null) throw new HoldNotFoundError(reservationId);
  const items = await itemsOf(tx, reservationId);
  return items
    .flatMap((i) =>
      i.serial !== null && i.status === "DIRESERVASI" ? [i.serial] : [],
    )
    .sort();
}

// --- reads -----------------------------------------------------------------

export const HOLD_SORTS = [
  "scheduledFor",
  "createdAt",
  "code",
  "customer",
] as const;
export type HoldSort = (typeof HOLD_SORTS)[number];

export interface ListHoldsQuery {
  readonly q?: string;
  readonly status?: readonly ReservationStatus[];
  readonly customerId?: string;
  readonly reservationSourceId?: readonly string[];
  readonly sort?: HoldSort;
  readonly dir?: "asc" | "desc";
  readonly page?: number;
  readonly perPage?: number;
}

export interface HoldItemRow {
  readonly id: string;
  readonly serial: string | null;
  readonly productName: string;
  readonly variantLabel: string | null;
  readonly grade: string | null;
  readonly unitStatus: UnitStatus | null;
  readonly state: HoldState;
}

export interface HoldRow {
  readonly id: string;
  readonly code: string;
  readonly customerId: string | null;
  readonly customerName: string;
  readonly phone: string | null;
  readonly scheduledFor: Date | null;
  readonly note: string | null;
  readonly status: ReservationStatus;
  readonly source: HoldSource;
  readonly reservationSourceId: string | null;
  readonly channelName: string | null;
  readonly createdAt: Date;
  readonly items: readonly HoldItemRow[];
}

export interface ListHoldsResult {
  readonly rows: readonly HoldRow[];
  readonly page: number;
  readonly perPage: number;
  readonly total: number;
  readonly totalUnfiltered: number;
}

/** 01 §6: reads that matter are ordered and paginated. Capped server-side. */
export const MAX_HOLD_PER_PAGE = 200;

const HOLD_INCLUDE = {
  reservationSource: { select: { name: true } },
  customer: { select: { id: true, name: true } },
  items: {
    select: {
      id: true,
      unit: {
        select: {
          serial: true,
          status: true,
          grade: true,
          sku: { select: { name: true, variantLabel: true } },
        },
      },
      sku: { select: { name: true, variantLabel: true } },
    },
  },
} as const;

type HoldWithJoins = Prisma.ReservationGetPayload<{
  include: typeof HOLD_INCLUDE;
}>;

function toRow(r: HoldWithJoins): HoldRow {
  return {
    id: r.id,
    code: r.code,
    customerId: r.customerId,
    // A hold always shows SOMETHING for who it is for: the live customer name
    // first, then the snapshot taken when it was made, then the number.
    customerName: r.customer?.name ?? r.custName ?? r.phone ?? "—",
    phone: r.phone,
    scheduledFor: r.scheduledFor,
    note: r.note,
    status: r.status as ReservationStatus,
    source: r.source as HoldSource,
    reservationSourceId: r.reservationSourceId,
    channelName: r.reservationSource?.name ?? null,
    createdAt: r.createdAt,
    items: r.items.map((i) => ({
      id: i.id,
      serial: i.unit?.serial ?? null,
      productName: i.unit?.sku.name ?? i.sku?.name ?? "—",
      variantLabel: i.unit?.sku.variantLabel ?? i.sku?.variantLabel ?? null,
      grade: i.unit?.grade ?? null,
      unitStatus: (i.unit?.status ?? null) as UnitStatus | null,
      state: itemState((i.unit?.status ?? null) as UnitStatus | null),
    })),
  };
}

/**
 * The holds list, sorted, filtered and paginated server-side.
 *
 * Prisma's nested include rather than `katalog.ts`'s raw SQL: that screen joins
 * derived attribute columns over 5 000 units, and this one reads a small table
 * with two joins. What IS copied from it is the shape that matters — a sort
 * allowlist, a unique tiebreaker so paging cannot repeat or skip, a server-side
 * cap, and `total` beside `totalUnfiltered` so the client can tell "no data"
 * from "no matches" without guessing.
 *
 * The allowlist is a const tuple rather than a `z.enum`: `packages/db` has no
 * zod dependency and the agent and worker both link it. Zod stays at the route.
 */
export async function listHolds(
  db: PrismaClient | Tx,
  store: StoreKey,
  query: ListHoldsQuery = {},
): Promise<ListHoldsResult> {
  const page = Math.max(1, Math.trunc(query.page ?? 1));
  const perPage = Math.min(
    MAX_HOLD_PER_PAGE,
    Math.max(1, Math.trunc(query.perPage ?? MAX_HOLD_PER_PAGE)),
  );
  const sort: HoldSort = HOLD_SORTS.includes(query.sort as HoldSort)
    ? (query.sort as HoldSort)
    : "createdAt";
  const dir = query.dir === "asc" ? "asc" : "desc";

  const q = query.q?.trim();
  const where: Prisma.ReservationWhereInput = {
    storeId: store,
    ...(query.status?.length ? { status: { in: [...query.status] } } : {}),
    ...(query.customerId ? { customerId: query.customerId } : {}),
    ...(query.reservationSourceId?.length
      ? { reservationSourceId: { in: [...query.reservationSourceId] } }
      : {}),
    ...(q
      ? {
          OR: [
            { code: { contains: q, mode: "insensitive" as const } },
            { custName: { contains: q, mode: "insensitive" as const } },
            { phone: { contains: q } },
            {
              customer: { name: { contains: q, mode: "insensitive" as const } },
            },
            {
              items: {
                some: {
                  unit: {
                    serial: { contains: q, mode: "insensitive" as const },
                  },
                },
              },
            },
          ],
        }
      : {}),
  };

  // Every sort carries `code` as a tiebreaker — it is unique and indexed, so a
  // page boundary cannot repeat or skip a row.
  const orderBy: Prisma.ReservationOrderByWithRelationInput[] =
    sort === "customer"
      ? [{ custName: dir }, { code: "asc" }]
      : [
          { [sort]: dir } as Prisma.ReservationOrderByWithRelationInput,
          { code: "asc" },
        ];

  const [rows, total, totalUnfiltered] = await Promise.all([
    db.reservation.findMany({
      where,
      include: HOLD_INCLUDE,
      orderBy,
      skip: (page - 1) * perPage,
      take: perPage,
    }),
    db.reservation.count({ where }),
    db.reservation.count({ where: { storeId: store } }),
  ]);

  return { rows: rows.map(toRow), page, perPage, total, totalUnfiltered };
}

export async function getHold(
  db: PrismaClient | Tx,
  store: StoreKey,
  id: string,
): Promise<HoldRow> {
  const found = await db.reservation.findFirst({
    where: { id, storeId: store },
    include: HOLD_INCLUDE,
  });
  if (!found) throw new HoldNotFoundError(id);
  return toRow(found);
}
