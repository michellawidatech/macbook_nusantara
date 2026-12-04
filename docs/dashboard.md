# The second shop — dashboard.macbooknusantara.com

**`https://dashboard.macbooknusantara.com`** is a second Macbook Nusantara
store's POS: the SAME release as `pos.macbooknusantara.com`, on the same Mac
mini, with its own database and **no chatbot** (owner, 2026-12-04: *"an exact
clone of the POS (without chatbot) … same hosting on mac mini and same domain,
but it is for a new store"*; *"if there are fixes and features, do to both"*).
It took staging's place, and staging's ports.

```
pos.macbooknusantara.com       ─▶ Cloudflare ─▶ tunnel ─▶ Caddy 127.0.0.1:8080 ─┬─ /     /opt/nusantara/current/web
                                                                                └─ /api  API :4000 ─▶ nusantara_pos_prod
dashboard.macbooknusantara.com ─▶ Cloudflare ─▶ tunnel ─▶ Caddy 127.0.0.1:8081 ─┬─ /     /opt/nusantara-dashboard/current/web
                                                          (gate, §1)            └─ /api  API :4001 ─▶ nusantara_pos_dashboard
```

| | the shop | the second shop |
|---|---|---|
| Address | `pos.macbooknusantara.com` | `dashboard.macbooknusantara.com` |
| Install | `/opt/nusantara` | `/opt/nusantara-dashboard` |
| API · Caddy | `:4000` · `:8080` | `:4001` · `:8081` |
| launchd | `local.nusantara.*` | `local.nusantara-dashboard.{api,caddy,backup}` |
| Database | `nusantara_pos_prod` | `nusantara_pos_dashboard` |
| `APP_ENV` | `prod` | `dashboard` |
| Chatbot | worker, webhook, gateway | **none** — `CHATBOT='off'` in api.env |
| Backups | nightly 22:30, and before every deploy | nightly 22:45, and before every deploy |
| Deployed by | a `v*` tag | the same tag, right after the shop |
| Deploy key | `DEPLOY_SSH_KEY` | `DASHBOARD_DEPLOY_SSH_KEY`, pinned to `--dashboard` |

## What is the same, and what is not

- **One codebase, one release.** A fix or a feature is built once and a tag
  deploys it to both shops, the shop first. If the shop's deploy fails, the
  dashboard's does not start and keeps the release it had.
- **The chatbot is off, not removed.** `CHATBOT='off'` makes the API say so on
  every staff answer (`chatbot: false`), and the web app hides the Chatbot
  menu, the phone's Chat tab, the waiting bell, the chatbot's health notice
  and the chatbot audit; `/chat` sends you to stock. No worker, webhook or
  WhatsApp gateway is installed for it, and `ops/run` refuses to start one
  anywhere `APP_ENV` is not `prod`.
- **Its data began as a copy of the shop's**, emptied of transactions
  (`ops/reset-transactions`): the same products and asking prices, categories,
  grading, suppliers, customers, warehouses, payment methods, settings and
  **staff logins** — and no stock, sales, inbound, payments, reservations or
  stock takes. From then on the two databases are separate: a product added
  on one is not on the other. The chatbot's tables came across too and are
  shown nowhere.
- **Same name, same logo** (owner): the header and the sign-in page say
  Macbook Nusantara on both. The address is how staff tell them apart.
- **Staging is gone.** A release is tried on a laptop, then tagged. Each shop
  rolls back on its own in seconds.

## One-time setup

Four parts: the Mac mini, GitHub, Cloudflare, the first deploy.

### 1. The Mac mini — one script

From the repository on your laptop, make the dashboard's deploy key:

```bash
ssh-keygen -t ed25519 -N '' -C github-actions-dashboard@nusantara -f ~/nusantara-dashboard-deploy-key
```

Then one line — it copies the five scripts to the Mac mini and runs
`setup-dashboard` there. It asks for the admin password once, for `sudo`,
and at the end for the database's name (`nusantara_pos_dashboard`) before it
empties the copy's transactions:

```bash
ssh -o ControlMaster=yes -o ControlPath=/tmp/nus-%C -o ControlPersist=300 -fN mac@nusantara-mini && scp -o ControlPath=/tmp/nus-%C deploy/macmini/ops/{nusantara-deploy,setup-deploy-access,setup-dashboard,reset-transactions,backup} mac@nusantara-mini:/tmp/ && ssh -t -o ControlPath=/tmp/nus-%C mac@nusantara-mini "sudo zsh /tmp/setup-dashboard '$(cat ~/nusantara-dashboard-deploy-key.pub)'"
```

What it does, in order (`deploy/macmini/ops/setup-dashboard`):

1. **Retires staging**: stops `local.nusantara-stage.{api,caddy}`, removes
   their plists, drops `nusantara_pos_stage`, deletes `/opt/nusantara-stage`.
2. Makes `/opt/nusantara-dashboard` and writes its `common.env` (FROM the
   shop's — `APP_ENV='dashboard'`, database `nusantara_pos_dashboard`),
   `api.env` (`:4001`, the address, `CHATBOT='off'`) and `pgpass`.
3. **The gate**: a copy of the shop's gate file, so staff type the same shop
   password at both addresses; a new password only if the shop has none. The
   installer refuses to put the dashboard up without one.
4. Creates `nusantara_pos_dashboard` as a copy of the shop's database — once.
   On a re-run an existing database is kept, always.
5. Pins the key with `setup-deploy-access --dashboard` and installs
   **installer 4**, which the shop's deploys use from then on. It drops the
   old staging key from the same file.
6. Empties the copy's transactions (`reset-transactions`, a backup first).

Re-runnable: what is already there is kept.

### 2. GitHub — one secret

The dashboard deploys from the `prod` environment, with prod's Tailscale
identity, host and owner password (roles belong to the cluster). It needs
only its own key:

```bash
gh secret set DASHBOARD_DEPLOY_SSH_KEY --env prod < ~/nusantara-dashboard-deploy-key
```

Then keep the private key in your password manager or delete it. The old
`stage` environment can go:
`gh api -X DELETE repos/michellawidatech/macbook_nusantara/environments/stage`
(and its Tailscale trust credential, *Settings → Trust credentials*).

### 3. Cloudflare — the address

**Networking → Tunnels → `macbook-nusantara` → Routes**: edit the
`staging-pos` route (or add one) to

| Subdomain | Domain | Path | Service URL |
|---|---|---|---|
| `dashboard` | `macbooknusantara.com` | *(empty)* | `http://localhost:8081` |

Cloudflare makes the DNS record; delete `staging-pos`'s under *DNS → Records*
if it stays. One level deep on purpose: the zone's free certificate is
`*.macbooknusantara.com`.

### 4. The first deploy

The next `v*` tag deploys both shops. The first install on the dashboard loads
`local.nusantara-dashboard.api`, `.caddy` and `.backup` by itself.

```bash
curl -sI https://dashboard.macbooknusantara.com | head -1
```

`HTTP/2 401` — the gate. In a browser: the gate, then the POS sign-in, then
your usual username and password.

## Day to day

| | |
|---|---|
| Deploy both shops | `git tag vYYYY.MM.DD && git push origin vYYYY.MM.DD` |
| What is live | `sudo /usr/local/libexec/nusantara-deploy --dashboard status` on the Mac mini |
| Roll back | `sudo /usr/local/libexec/nusantara-deploy --dashboard rollback` |
| Logs | `sudo tail -f /opt/nusantara-dashboard/logs/api.log` |
| A login on the second shop only | `sudo -u _nusantara /opt/nusantara-dashboard/current/ops/run staff --username <u> --name '<n>' --role OWNER --initial` |
| An ops script on it | `ops/check-consistency`, `fix-skus`, `void-sale`, `purge-unit`, `release-unit` take `NUSANTARA_HOME=/opt/nusantara-dashboard NUSANTARA_DB=nusantara_pos_dashboard` |

## When it fails

| | |
|---|---|
| *the prod environment has no secret DASHBOARD_DEPLOY_SSH_KEY* | §2 |
| *refused the dashboard key's status* / the usage line | the Mac mini runs installer 3 or older, or the key was pinned without `--dashboard` — §1 again |
| Migrate: `database "nusantara_pos_dashboard" does not exist` | §1 was not run |
| Install: *"holds no gate file"* | §1, step 3 |
| The address answers 502 | the dashboard's Caddy is not up, or the route points somewhere other than `localhost:8081` |
