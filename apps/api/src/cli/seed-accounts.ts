/**
 * `pnpm --filter @nusantara/api accounts` — give the shop's people their
 * first sign-in (owner ask 2026-09-18: "seed the account and the password,
 * initially all will be 'password', then in the first time login need to
 * change their password and Ersen can manage all the password account").
 *
 *   pnpm --filter @nusantara/api accounts --owner ersen [--dry-run]
 *   sudo -u _nusantara /opt/nusantara/current/ops/run accounts --owner ersen
 *
 * What it does, in order, and nothing else:
 *
 *  1. Every active salesperson with no account of the same name gets one:
 *     username from their first name (`usernameFor`: "Ersen" → `ersen`),
 *     an ADMIN of the salesperson's store — Gading Serpong, for every one of
 *     today's. The salesperson list is the staff master data the B2Soft
 *     import brings; the two lists are the same humans (fixture/shop.ts says
 *     the same about the demo shop).
 *  2. Every human account that has never had a password — the seed's
 *     placeholder hash — is given one, and a Gading Serpong ADMIN row when it
 *     has no store (it could not sign in without one). The seed stays locked
 *     on purpose; this is the deliberate step that opens it.
 *  3. `--owner <username>` makes that account a SUPERADMIN of every store
 *     with Finance, creating it if no salesperson produced it (`--owner-name`
 *     names it). Approve stays widatech's to give (2026-11-13) — unless the
 *     owner is widatech; one widatech already gave is kept where it was.
 *
 * Everything it creates or opens is on the shop's initial password with
 * `mustChangePassword`, so each person chooses their own at first sign-in and
 * nobody — the owner included — ever learns it.
 *
 * What it never does: touch an account that already has a password (use the
 * Account tab, or `staff`, to reset one), touch a service account,
 * or delete anything. Run it twice and the second run changes nothing.
 */

import {
  accessOf,
  db,
  disconnect,
  isServiceAccount,
  isStoreKey,
  MAIN_STORE,
  setStoreAccess,
  syncLegacyColumns,
  UNUSABLE_PASSWORD_HASH,
  type PrismaClient,
  type StoreKey,
  type StoreRole,
  type Tx,
} from "@nusantara/db";
import {
  APPROVAL_ADMIN_USERNAME,
  INITIAL_PASSWORD,
  USERNAME_PATTERN,
  usernameFor,
} from "@nusantara/domain";
import { hashPassword } from "../auth/credentials.js";
import { auditAccess } from "../auth/storeAccounts.js";

const USAGE = `usage: accounts [--owner <username>] [--owner-name <name>] [--dry-run]`;

interface Args {
  readonly owner?: string;
  readonly ownerName?: string;
  readonly dryRun: boolean;
}

function parseArgs(argv: readonly string[]): Args {
  let owner: string | undefined;
  let ownerName: string | undefined;
  let dryRun = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    const value = argv[i + 1];
    if (arg !== "--owner" && arg !== "--owner-name")
      throw new Error(`argumen asing: ${arg}`);
    if (value === undefined || value.startsWith("--"))
      throw new Error(`${arg} butuh nilai`);
    if (arg === "--owner") owner = value.trim().toLowerCase();
    else ownerName = value.trim();
    i += 1;
  }
  if (owner !== undefined && !USERNAME_PATTERN.test(owner))
    throw new Error(`--owner ${owner} bukan nama pengguna yang valid`);
  if (owner !== undefined && isServiceAccount(owner))
    throw new Error(`${owner} adalah akun sistem`);
  return { owner, ownerName, dryRun };
}

type Action =
  | "dibuat"
  | "diberi kata sandi awal"
  | "dijadikan superadmin"
  | "tetap";

interface Line {
  username: string;
  name: string;
  /** The account's role — SUPERADMIN in any store wins; "-" with no store. */
  role: StoreRole | "-";
  action: Action;
}

function titleCase(username: string): string {
  return username.charAt(0).toUpperCase() + username.slice(1);
}

function roleOf(rows: ReadonlyArray<{ role: StoreRole }>): StoreRole | "-" {
  if (rows.some((r) => r.role === "SUPERADMIN")) return "SUPERADMIN";
  return rows.length > 0 ? "ADMIN" : "-";
}

/**
 * The owner as a superadmin of every store, with the money. Approve only
 * for widatech (2026-11-13: who approves is widatech's to decide); an
 * approval widatech already gave in a store is kept, and never carried into
 * a store the account did not have.
 */
async function promote(
  tx: Tx,
  staffId: string,
  username: string,
): Promise<void> {
  const before = await accessOf(tx, staffId);
  const approvalAdmin = username === APPROVAL_ADMIN_USERNAME;
  const main = before.find((a) => a.store === MAIN_STORE);
  await setStoreAccess(tx, {
    staffId,
    store: MAIN_STORE,
    role: "SUPERADMIN",
    canApprove: approvalAdmin || (main?.canApprove ?? false),
    canViewFinance: true,
  });
  if (!approvalAdmin) {
    const had = before.map((a) => a.store);
    await tx.staffStore.updateMany({
      where: { staffId, store: { notIn: had } },
      data: { canApprove: false },
    });
    await syncLegacyColumns(tx, staffId);
  }
}

export async function seedAccounts(
  client: PrismaClient,
  args: Args,
  passwordHash: string,
): Promise<Line[]> {
  const now = new Date();
  const staff = await client.staff.findMany({
    select: {
      id: true,
      username: true,
      name: true,
      active: true,
      passwordHash: true,
      storeAccess: { select: { role: true } },
    },
  });
  const humans = staff.filter((s) => !isServiceAccount(s.username));
  const taken = new Set(staff.map((s) => s.username));
  const names = new Set(humans.map((s) => s.name.trim().toLowerCase()));

  const salespeople = await client.salesperson.findMany({
    where: { active: true },
    select: { name: true, storeId: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });

  const lines: Line[] = [];
  const toCreate: Array<{
    username: string;
    name: string;
    role: StoreRole;
    store: StoreKey;
  }> = [];

  // 1. A login for every salesperson who has none: an admin of the
  //    salesperson's store (today, every one of them is Gading Serpong's).
  for (const sp of salespeople) {
    const name = sp.name.trim();
    if (name === "" || names.has(name.toLowerCase())) continue;
    const username = usernameFor(name, taken);
    taken.add(username);
    names.add(name.toLowerCase());
    toCreate.push({
      username,
      name,
      role: username === args.owner ? "SUPERADMIN" : "ADMIN",
      store: isStoreKey(sp.storeId) ? sp.storeId : MAIN_STORE,
    });
  }

  // 3a. The owner, when no salesperson produced the account.
  if (
    args.owner !== undefined &&
    !humans.some((h) => h.username === args.owner) &&
    !toCreate.some((c) => c.username === args.owner)
  ) {
    toCreate.push({
      username: args.owner,
      name: args.ownerName ?? titleCase(args.owner),
      role: "SUPERADMIN",
      store: MAIN_STORE,
    });
    taken.add(args.owner);
  }

  // 2. Human accounts that never had a password.
  const toOpen = humans.filter(
    (h) => h.active && h.passwordHash === UNUSABLE_PASSWORD_HASH,
  );

  // 3b. An existing account named as the owner.
  const toPromote = humans.filter(
    (h) => h.username === args.owner && roleOf(h.storeAccess) !== "SUPERADMIN",
  );

  if (!args.dryRun) {
    await client.$transaction(async (tx) => {
      for (const c of toCreate) {
        const row = await tx.staff.create({
          data: {
            username: c.username,
            name: c.name,
            // The legacy columns: written in step by setStoreAccess.
            role: "STAFF",
            canApprove: false,
            active: true,
            passwordHash,
            mustChangePassword: true,
            createdAt: now,
          },
          select: { id: true },
        });
        if (c.role === "SUPERADMIN") await promote(tx, row.id, c.username);
        else
          await setStoreAccess(tx, {
            staffId: row.id,
            store: c.store,
            role: "ADMIN",
            canApprove: false,
            canViewFinance: false,
          });
        // staffId null: this ran from a terminal, not a session, and inventing
        // an actor would be a lie in the one table that exists to be believed.
        await tx.auditLog.create({
          data: {
            at: now,
            staffId: null,
            entity: "Staff",
            entityId: row.id,
            action: "CREATE",
            after: `${c.username} ${c.role}`,
          },
        });
        await auditAccess(tx, {
          staffId: row.id,
          before: [],
          after: await accessOf(tx, row.id),
          actorId: null,
          at: now,
        });
      }
      for (const h of toOpen) {
        await tx.staff.update({
          where: { id: h.id },
          data: { passwordHash, mustChangePassword: true },
        });
        await tx.auditLog.create({
          data: {
            at: now,
            staffId: null,
            entity: "Staff",
            entityId: h.id,
            action: "UPDATE",
            field: "passwordHash",
            after: "INITIAL",
          },
        });
        // Opened with no store, it could not sign in: Gading Serpong's, as
        // an admin (the owner is promoted below).
        if (h.storeAccess.length === 0 && !toPromote.includes(h)) {
          await setStoreAccess(tx, {
            staffId: h.id,
            store: MAIN_STORE,
            role: "ADMIN",
            canApprove: false,
            canViewFinance: false,
          });
          await auditAccess(tx, {
            staffId: h.id,
            before: [],
            after: await accessOf(tx, h.id),
            actorId: null,
            at: now,
          });
        }
      }
      for (const h of toPromote) {
        const before = await accessOf(tx, h.id);
        await promote(tx, h.id, h.username);
        await auditAccess(tx, {
          staffId: h.id,
          before,
          after: await accessOf(tx, h.id),
          actorId: null,
          at: now,
        });
      }
    });
  }

  for (const c of toCreate)
    lines.push({
      username: c.username,
      name: c.name,
      role: c.role,
      action: "dibuat",
    });
  for (const h of humans) {
    if (toCreate.some((c) => c.username === h.username)) continue;
    const opened = toOpen.includes(h);
    const promoted = toPromote.includes(h);
    lines.push({
      username: h.username,
      name: h.name,
      role: promoted
        ? "SUPERADMIN"
        : opened && h.storeAccess.length === 0
          ? "ADMIN"
          : roleOf(h.storeAccess),
      action: promoted
        ? "dijadikan superadmin"
        : opened
          ? "diberi kata sandi awal"
          : "tetap",
    });
  }
  return lines;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const client = db();

  const superadmins = await client.staff.count({
    where: { active: true, storeAccess: { some: { role: "SUPERADMIN" } } },
  });
  if (superadmins === 0 && args.owner === undefined) {
    throw new Error(
      "belum ada superadmin yang aktif — sebutkan siapa dengan --owner <username>, " +
        "atau tidak ada yang bisa mengelola akun",
    );
  }

  // One hash for the whole run, hashed with a fresh salt: every account opened
  // here must replace it at first sign-in anyway.
  const passwordHash = await hashPassword(INITIAL_PASSWORD);
  const lines = await seedAccounts(client, args, passwordHash);

  const width = Math.max(8, ...lines.map((l) => l.username.length));
  for (const l of lines) {
    console.log(
      `${l.username.padEnd(width)}  ${l.role.padEnd(10)}  ${l.action.padEnd(22)}  ${l.name}`,
    );
  }
  const changed = lines.filter((l) => l.action !== "tetap").length;
  console.log(
    args.dryRun
      ? `\n(dry run) ${changed} akun akan diubah. Tidak ada yang ditulis.`
      : `\n${changed} akun diubah. Kata sandi awal: "${INITIAL_PASSWORD}" — ` +
          "wajib diganti saat pertama masuk.",
  );
}

// Run only as a script, so a test can import `seedAccounts`.
if (
  process.argv[1]?.includes("seed-accounts") ||
  process.argv[1]?.endsWith("accounts.mjs")
) {
  main()
    .catch((e: unknown) => {
      console.error(e instanceof Error ? e.message : e);
      console.error(USAGE);
      process.exitCode = 1;
    })
    .finally(() => void disconnect());
}
