# Two stores — Gading Serpong and Pagedangan

One POS, one address (`pos.macbooknusantara.com`), two stores, each with its
own database (owner, 2026-12-04). Design:
`docs/superpowers/specs/2026-12-04-store-switcher-design.md`.

| | Gading Serpong | Pagedangan |
|---|---|---|
| Key | `main` | `store2` |
| Database (prod) | `nusantara_pos_prod` (`DATABASE_URL`) | `nusantara_pos_store2` (`STORE2_DATABASE_URL`) |
| Chatbot | yes | no |

- **Sign-in** is always against Gading Serpong's database, where every account
  lives. An account opens straight into its **home store**
  (`Staff.homeStore`). One with more than one store (`Staff.stores`) gets a
  dropdown under the logo; picking a store switches the session and reloads.
- **Every business request** goes to the session's store's database. Chatbot
  routes exist only in Gading Serpong. A tab still on the old store after a
  switch is refused (409 `TOKO_BERUBAH`) and asks for a reload.
- **Who may open which store** is set by an account with
  `Staff.canManageStores` (Ersen and Widatech) — in Settings → Staff accounts,
  or on the Mac mini:
  `sudo -u _nusantara /opt/nusantara/current/ops/run staff --username ersen --stores main,store2 --home main --manage-stores on`
- **Accounts are copied** into Pagedangan's database on every change (its rows
  name staff by foreign key). The copy is never read for sign-in.
- **Deploy** backs up, migrates and verifies both databases before any code
  switches; the nightly backup dumps both (`ops/backup`).
- **Rollback** (installer 5) refuses to go back to a release from before
  stores while any active account's home is Pagedangan — that release would
  sign them into Gading Serpong.

## One-time setup (done once, 2026-12-04)

On the Mac mini, before the first release with stores — it retires the
dashboard install, renames its database to `nusantara_pos_store2`, adds
`STORE2_DATABASE_URL` to `common.env`, and installs installer 5:

```bash
scp deploy/macmini/ops/{setup-stores,nusantara-deploy} mac@nusantara-mini:/tmp/ && ssh -t mac@nusantara-mini "sudo zsh /tmp/setup-stores"
```

Then tag a release. Then:

1. Give Ersen and Widatech both stores (the `staff` command above).
2. Clear what Pagedangan copied from Gading Serpong — customers, suppliers and
   the chatbot's conversations (owner, 2026-12-04); one transaction, refused on
   any other database. Back it up first:

   ```bash
   ssh mac@nusantara-mini '/opt/homebrew/opt/postgresql@16/bin/pg_dump --host=/tmp -Fc -d nusantara_pos_store2 -f ~/pagedangan-before-clear.dump'
   scp deploy/macmini/ops/store2-clear-copied.sql mac@nusantara-mini:/tmp/ && ssh mac@nusantara-mini '/opt/homebrew/opt/postgresql@16/bin/psql -X --host=/tmp -d nusantara_pos_store2 -f /tmp/store2-clear-copied.sql'
   ```

3. Run `ops/run accounts --owner ersen` once if accounts were added between
   the copy and the release — it copies every account into Pagedangan. GitHub: the `DASHBOARD_DEPLOY_SSH_KEY` secret is no longer
used and can be deleted.

## Without Pagedangan

Without `STORE2_DATABASE_URL` the app is single-store: no dropdown, and an
account whose home is Pagedangan cannot sign in (403 `TOKO_TIDAK_ADA`) rather
than landing in Gading Serpong. That is dev and CI by default.
