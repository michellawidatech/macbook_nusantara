/**
 * `staff --username <u> --stores main,store2 [--home main] [--manage-stores on|off]`
 * (2026-12-04): which stores an account may open, where it signs in to, and
 * whether it may change that for others — the switches the owner's screen
 * keeps for Ersen and Widatech, set from the Mac mini. On their own: no
 * password, nothing else about the account changes. The account is copied
 * into every other store's database afterwards.
 */
import {
  PrismaClient,
  STORES,
  configuredStores,
  resolveStoreDatabaseUrl,
  type StoreKey,
} from "@nusantara/db";
import { mirrorStaff } from "../auth/mirror.js";

const SWITCHES = ["--stores", "--home", "--manage-stores"];

function flag(argv: readonly string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i < 0 ? undefined : argv[i + 1];
}

/** True when argv asked for a store switch and it was applied; false when it did not ask. */
export async function setStoreAccess(
  stores: Partial<Record<StoreKey, PrismaClient>> & { main: PrismaClient },
  argv: readonly string[],
): Promise<boolean> {
  if (!SWITCHES.some((s) => argv.includes(s))) return false;
  const username = flag(argv, "--username");
  if (!username) throw new Error("--username wajib diisi");
  const known = STORES.map((s) => s.key) as string[];

  const main = stores.main;
  const staff = await main.staff.findUnique({ where: { username } });
  if (!staff) throw new Error(`akun ${username} tidak ada`);

  const listed = flag(argv, "--stores");
  const nextStores =
    listed === undefined
      ? staff.stores
      : known.filter((k) =>
          listed
            .split(",")
            .map((x) => x.trim())
            .includes(k),
        );
  if (listed !== undefined) {
    const unknown = listed.split(",").filter((x) => !known.includes(x.trim()));
    if (unknown.length > 0 || nextStores.length === 0)
      throw new Error(`--stores: pilih dari ${known.join(", ")}`);
  }
  const nextHome =
    flag(argv, "--home") ??
    (nextStores.includes(staff.homeStore) ? staff.homeStore : nextStores[0]!);
  if (!nextStores.includes(nextHome))
    throw new Error("--home harus salah satu dari --stores");
  const manage = flag(argv, "--manage-stores");
  if (manage !== undefined && manage !== "on" && manage !== "off")
    throw new Error("--manage-stores harus on atau off");
  const nextManage =
    manage === undefined ? staff.canManageStores : manage === "on";

  const now = new Date();
  await main.$transaction(async (tx) => {
    await tx.staff.update({
      where: { id: staff.id },
      data: {
        stores: nextStores,
        homeStore: nextHome,
        canManageStores: nextManage,
      },
    });
    const moved = [
      ["stores", staff.stores.join(","), nextStores.join(",")],
      ["homeStore", staff.homeStore, nextHome],
      ["canManageStores", String(staff.canManageStores), String(nextManage)],
    ].filter(([, a, b]) => a !== b);
    for (const [field, before, after] of moved) {
      // From a terminal, not a session: no actor is invented.
      await tx.auditLog.create({
        data: {
          at: now,
          staffId: null,
          entity: "Staff",
          entityId: staff.id,
          action: "UPDATE",
          field,
          before,
          after,
        },
      });
    }
  });
  await mirrorStaff(main, stores, [staff.id]);
  console.log(
    `diperbarui: ${username} stores=${nextStores.join(",")} homeStore=${nextHome} canManageStores=${String(nextManage)}`,
  );
  return true;
}

/**
 * The CLI's store clients: the main one it already has, and Pagedangan's
 * when STORE2_DATABASE_URL is set (checked by the same guard as the API).
 */
export function cliStores(
  main: PrismaClient,
  env: Record<string, string | undefined> = process.env,
): Partial<Record<StoreKey, PrismaClient>> & { main: PrismaClient } {
  return configuredStores(env).includes("store2")
    ? {
        main,
        store2: new PrismaClient({
          datasourceUrl: resolveStoreDatabaseUrl(env, "store2").url,
        }),
      }
    : { main };
}
