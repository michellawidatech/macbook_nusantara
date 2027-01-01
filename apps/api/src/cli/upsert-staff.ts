/**
 * `pnpm --filter @nusantara/api staff` — create an account, set its password,
 * and its role in a store (one database, two stores, 2026-12-04).
 *
 * The door that needs no session: the first superadmin of a fresh database,
 * a superadmin who has forgotten their own password, and the people a
 * superadmin wants in place before anybody signs in. Everything else — adding
 * people, resetting theirs, the switches — is the Account tab
 * (routes/staff.ts), and giving every salesperson a first password is
 * `accounts` (seed-accounts.ts).
 *
 *   staff --username <u> --name '<n>' --role SUPERADMIN|ADMIN [--store main|store2]
 *         [--finance on|off] [--approve on|off] (--initial | password on stdin)
 *   staff --username <u>                    (password on stdin: nothing else changes)
 *   staff --list
 *   staff --username <u> --audit on|off
 *
 * Yopi and Alex, Pagedangan's admins, on the initial password:
 *
 *   staff --username yopi --name 'Yopi' --role ADMIN --store store2 --initial
 *   staff --username alex --name 'Alex' --role ADMIN --store store2 --initial
 *
 * - `--role ADMIN` needs `--store`: the store the person runs. `SUPERADMIN`
 *   is every store; `--store` (default `main`) then says which store's
 *   Finance / Approve the switches are for.
 * - `--finance` / `--approve` left out keep what the account has in that
 *   store (off for a new row).
 * - `--approve on` is refused for anybody but `widatech`: who may approve is
 *   widatech's to decide (2026-11-13), and a terminal has no actor to check —
 *   widatech switches it on for others in the app. A promotion that would
 *   carry an approval into the other store is refused the same way.
 * - The password is read from stdin, never from argv: an argument is visible
 *   in `ps` and lands in shell history. `--initial` instead gives the shop's
 *   initial password (`INITIAL_PASSWORD`), changed at the next sign-in.
 *
 * Either way every session of the account ends: whoever was signed in as it
 * before this ran is signed in with a password that no longer exists.
 */

import { createInterface } from "node:readline/promises";
import {
  accessOf,
  db,
  disconnect,
  isServiceAccount,
  isStoreKey,
  MAIN_STORE,
  setStoreAccess,
  STORES,
  type PrismaClient,
  type StoreKey,
  type StoreRole,
} from "@nusantara/db";
import { APPROVAL_ADMIN_USERNAME, INITIAL_PASSWORD } from "@nusantara/domain";
import { hashPassword } from "../auth/credentials.js";
import { approvalGranted, auditAccess } from "../auth/storeAccounts.js";

const STORE_KEYS = STORES.map((s) => s.key).join("|");

export const USAGE = `usage: staff --username <u> --name '<n>' --role SUPERADMIN|ADMIN [--store ${STORE_KEYS}] [--finance on|off] [--approve on|off] (--initial | password on stdin)
       staff --username <u>            a new password (stdin) or --initial; nothing else changes
       staff --list                    every account's role per store
       staff --username <u> --audit on|off
       --role ADMIN needs --store. --finance/--approve left out keep what the
       account has in that store. --approve on is for widatech alone; the
       others are switched on by widatech on the Account tab.`;

interface Args {
  readonly username: string;
  readonly name?: string;
  readonly role?: StoreRole;
  readonly store?: StoreKey;
  readonly finance?: boolean;
  readonly approve?: boolean;
  /** Use the shop's initial password and require a change at next sign-in. */
  readonly initial: boolean;
}

const VALUED = [
  "--username",
  "--name",
  "--role",
  "--store",
  "--finance",
  "--approve",
];

function onOff(flag: string, value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  if (value !== "on" && value !== "off")
    throw new Error(`${flag} harus on atau off`);
  return value === "on";
}

function parseArgs(argv: readonly string[]): Args {
  const flags = new Map<string, string>();
  let initial = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--initial") {
      initial = true;
      continue;
    }
    if (!VALUED.includes(arg)) throw new Error(`argumen asing: ${arg}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--"))
      throw new Error(`${arg} butuh nilai`);
    flags.set(arg, value);
    i += 1;
  }

  const username = flags.get("--username");
  if (username === undefined || username.length === 0)
    throw new Error("--username wajib diisi");
  if (isServiceAccount(username))
    throw new Error(
      `${username} adalah akun sistem — tidak bisa diberi kata sandi`,
    );

  const role = flags.get("--role");
  if (role !== undefined && role !== "SUPERADMIN" && role !== "ADMIN")
    throw new Error("--role harus SUPERADMIN atau ADMIN");
  const store = flags.get("--store");
  if (store !== undefined && !isStoreKey(store))
    throw new Error(`--store harus salah satu dari ${STORE_KEYS}`);
  if (role === "ADMIN" && store === undefined)
    throw new Error(`--role ADMIN butuh --store ${STORE_KEYS}`);
  const finance = onOff("--finance", flags.get("--finance"));
  const approve = onOff("--approve", flags.get("--approve"));
  if (
    role === undefined &&
    (store !== undefined || finance !== undefined || approve !== undefined)
  )
    throw new Error("--store, --finance dan --approve butuh --role");
  if (approve === true && username !== APPROVAL_ADMIN_USERNAME)
    throw new Error(
      `--approve on hanya untuk ${APPROVAL_ADMIN_USERNAME}; yang lain dinyalakan ${APPROVAL_ADMIN_USERNAME} di tab Akun`,
    );

  return {
    username,
    name: flags.get("--name"),
    role,
    store,
    finance,
    approve,
    initial,
  };
}

/**
 * Read the password from stdin. Piped input is taken whole (minus a trailing
 * newline the shell added); an interactive run prompts instead of hanging on a
 * pipe that will never close.
 */
async function readStdinPassword(): Promise<string> {
  if (process.stdin.isTTY) {
    const rl = createInterface({
      input: process.stdin,
      output: process.stderr,
    });
    try {
      return (await rl.question("kata sandi: ")).trim();
    } finally {
      rl.close();
    }
  }

  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks)
    .toString("utf8")
    .replace(/\r?\n$/, "");
}

const word = (on: boolean) => (on ? "on" : "off");

/** `username  store  role  finance  approve` per row, by username then store. */
async function list(client: PrismaClient): Promise<string[]> {
  const rows = await client.staffStore.findMany({
    include: { staff: { select: { username: true, active: true } } },
    orderBy: [{ staff: { username: "asc" } }, { store: "asc" }],
  });
  return rows
    .filter((r) => !isServiceAccount(r.staff.username))
    .map(
      (r) =>
        `${r.staff.username}  ${r.store}  ${r.role}  ${word(r.canViewFinance)}  ${word(r.canApprove)}` +
        (r.staff.active ? "" : "  nonaktif"),
    );
}

/**
 * `--audit on|off` (2026-11-18): the chatbot audit (/audit), the one switch
 * the Account tab does not show, so this is where it is set. On its own, it
 * changes nothing else about the account.
 */
async function setAudit(
  client: PrismaClient,
  argv: readonly string[],
): Promise<string[]> {
  const i = argv.indexOf("--audit");
  const value = argv[i + 1];
  if (value !== "on" && value !== "off")
    throw new Error("--audit harus on atau off");
  const u = argv.indexOf("--username");
  const username = u >= 0 ? argv[u + 1] : undefined;
  if (!username) throw new Error("--username wajib diisi");
  if (argv.length !== 4)
    throw new Error("--audit dipakai sendiri, hanya dengan --username");
  const staff = await client.staff.findUnique({
    where: { username },
    select: { id: true },
  });
  if (!staff) throw new Error(`akun ${username} tidak ada`);
  const now = new Date();
  await client.$transaction(async (tx) => {
    await tx.staff.update({
      where: { id: staff.id },
      data: { canViewAudit: value === "on" },
    });
    await tx.auditLog.create({
      data: {
        at: now,
        staffId: null,
        entity: "Staff",
        entityId: staff.id,
        action: "UPDATE",
        field: "canViewAudit",
      },
    });
  });
  return [`diperbarui: ${username} canViewAudit=${value === "on"}`];
}

/** The command, on a given client; returns what it prints. */
export async function staffCommand(
  client: PrismaClient,
  argv: readonly string[],
  readPassword: () => Promise<string> = readStdinPassword,
): Promise<string[]> {
  if (argv.length === 1 && argv[0] === "--list") return list(client);
  if (argv.includes("--audit")) return setAudit(client, argv);

  const args = parseArgs(argv);
  const existing = await client.staff.findUnique({
    where: { username: args.username },
    select: { id: true },
  });
  if (existing === null && args.role === undefined)
    throw new Error(
      `akun ${args.username} belum ada — akun baru butuh --role SUPERADMIN|ADMIN`,
    );

  const password = args.initial ? INITIAL_PASSWORD : await readPassword();
  // The API's own login schema is the floor; anything it would reject at the
  // form is not worth storing.
  if (password.length === 0) throw new Error("kata sandi kosong");
  if (password.length > 256) throw new Error("kata sandi terlalu panjang");

  // Hash outside the transaction: Argon2id is ~100 ms of deliberate work and
  // has no business holding a row lock.
  const passwordHash = await hashPassword(password);
  const now = new Date();

  const result = await client.$transaction(async (tx) => {
    const row =
      existing === null
        ? await tx.staff.create({
            data: {
              username: args.username,
              name: args.name ?? args.username,
              // The legacy columns: written in step by setStoreAccess.
              role: "STAFF",
              canApprove: false,
              active: true,
              passwordHash,
              mustChangePassword: args.initial,
              createdAt: now,
            },
          })
        : await tx.staff.update({
            where: { id: existing.id },
            data: {
              ...(args.name !== undefined ? { name: args.name } : {}),
              active: true,
              passwordHash,
              mustChangePassword: args.initial,
            },
          });

    // A new password ends every old session, whoever was holding it (08 §9:
    // rotate on a credential change).
    await tx.staffSession.updateMany({
      where: { staffId: row.id, revokedAt: null },
      data: { revokedAt: now },
    });

    // 08 §9: a credential change is auditable. staffId stays null — this ran
    // from a terminal, not from a session, and inventing an actor would be a
    // lie in the one table that exists to be believed. Never the hash itself.
    await tx.auditLog.create({
      data: {
        at: now,
        staffId: null,
        entity: "Staff",
        entityId: row.id,
        action: existing === null ? "CREATE" : "UPDATE",
        field: "passwordHash",
      },
    });

    const before = await accessOf(tx, row.id);
    if (args.role !== undefined) {
      const store = args.store ?? MAIN_STORE;
      const here = before.find((a) => a.store === store);
      await setStoreAccess(tx, {
        staffId: row.id,
        store,
        role: args.role,
        canApprove: args.approve ?? here?.canApprove ?? false,
        canViewFinance: args.finance ?? here?.canViewFinance ?? false,
      });
    }
    const after = await accessOf(tx, row.id);
    if (
      row.username !== APPROVAL_ADMIN_USERNAME &&
      approvalGranted(before, after)
    ) {
      throw new Error(
        `ini akan memberi ${row.username} hak menyetujui di toko lain — hanya ${APPROVAL_ADMIN_USERNAME} yang memberikannya, di tab Akun`,
      );
    }
    await auditAccess(tx, {
      staffId: row.id,
      before,
      after,
      actorId: null,
      at: now,
    });
    return { row, after };
  });

  const { row, after } = result;
  const access =
    after.length === 0
      ? "belum punya toko"
      : after
          .map(
            (a) =>
              `${a.store} ${a.role} finance=${word(a.canViewFinance)} approve=${word(a.canApprove)}`,
          )
          .join(", ");
  return [
    `${existing === null ? "dibuat" : "diperbarui"}: ${row.username} (${row.id}) — ${access}` +
      (args.initial
        ? ` — kata sandi awal "${INITIAL_PASSWORD}", wajib diganti saat masuk`
        : ""),
  ];
}

// Run only as a script, so a test can import `staffCommand`.
if (
  process.argv[1]?.includes("upsert-staff") ||
  process.argv[1]?.endsWith("staff.mjs")
) {
  staffCommand(db(), process.argv.slice(2))
    .then((lines) => {
      for (const line of lines) console.log(line);
    })
    .catch((e: unknown) => {
      console.error(e instanceof Error ? e.message : e);
      console.error(USAGE);
      process.exitCode = 1;
    })
    .finally(() => void disconnect());
}
