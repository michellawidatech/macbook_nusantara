# Environments

Two of them — `dev` and `prod` — and each one is a trigger that promotes code
into it. Each is ONE database holding both stores, Gading Serpong and
Pagedangan, as rows (`storeId`, `docs/stores.md`) — `DATABASE_URL`, and
nothing else. `stage` and the same day's `dashboard` environment were retired
on 2026-12-04; Pagedangan's own database of the two-database days
(`nusantara_pos_store2`) is retired at the cutover and kept, renamed
`nusantara_pos_store2_retired`.

| | dev | prod |
|---|---|---|
| Database (both stores) | `nusantara_pos_rebuild` | `nusantara_pos_prod` |
| Enters on | any push | a `v*` tag |
| GitHub Environment | `dev` | `prod` |
| Refs allowed in | any | `v*` tags only |
| Lives on | your laptop | the Mac mini, `/opt/nusantara` |

`dev` keeps the name it was built under rather than being renamed for symmetry:
every note in `docs/rebuild` and every developer's shell already points at
`nusantara_pos_rebuild`, and a rename breaks all of them at once for no gain.

## The database that is not here

`nusantara_pos_app` is the **previous build's** database. It is still live and
the old system is still writing to it, so this build never opens it — not in
dev, not in a test, not with an override (CLAUDE.md; `08-data-integrity.md` §8
keeps it readable for a quarter).

That used to be a rule you had to remember. It is now a rule that stops the
process: `resolveDatabaseUrl` in `packages/db/src/environment.ts` refuses it in
every environment, before a connection is opened. The same function refuses a
missing `DATABASE_URL`, a DSN it cannot parse, and — the wrong deploy that is
easiest to make — an `APP_ENV` that disagrees with the database the DSN names.
And Pagedangan's old databases — `nusantara_pos_store2`,
`nusantara_pos_store2_retired`, `nusantara_pos_rebuild_store2`
(`RETIRED_STORE_DATABASES`) — are refused as `DATABASE_URL` in every
environment: a process opening one would serve a frozen copy of the shop. The
move reads its source directly and never through this guard.

## Configuring one

`APP_ENV` and `DATABASE_URL` come from the **process environment**, never from a
file the apps parse. `secrets/webhook-credentials.env` carries a `DATABASE_URL`
aimed at the retired database, which is exactly why `API_ENV_KEYS` and
`WORKER_ENV_KEYS` refuse to copy that key out of a file at all.

Copy the example for the environment you want and source it:

```bash
cp secrets/dev.env.example secrets/dev.env && set -a && . secrets/dev.env && set +a
```

`secrets/*.env` is gitignored; `secrets/*.env.example` is not.

## Creating one from nothing

Roles are cluster-wide and only need doing once:

```bash
psql -U postgres -h localhost -d postgres -f packages/db/prisma/roles.sql
```

Then, per environment:

```bash
psql -U nusantara -h localhost -d postgres -c 'CREATE DATABASE "nusantara_pos_stage" OWNER nusantara'
DATABASE_URL=postgresql://nusantara@localhost:5432/nusantara_pos_stage pnpm --filter @nusantara/db exec prisma migrate deploy
```

Do not trust the result. `prisma migrate status` lies in this project — a
recorded-but-unapplied migration reports clean while the table is missing — so
ask the database what it actually holds:

```bash
psql "postgresql://nusantara@localhost:5432/nusantara_pos_stage" -tAc "select count(*) from _prisma_migrations where finished_at is not null"
```

## What CI does with them

`.github/workflows/ci.yml` runs the same two jobs on every push to every
branch — format/lint/types/build, and the suites against a real PostgreSQL 16.
Only `prod` goes further: a `v*` tag builds the release and deploys it to the
Mac mini (`docs/deploy-pipeline.md`), and the deploy job runs in the GitHub
Environment `prod`, which is where its credentials live and which admits only
`v*` tags.

## What is deliberately missing

**Only `monitor` still has no hosting target.** The other four ship to the
shop's Mac mini as one compiled release (`docs/deploy-macmini.md`): the SPA
behind Caddy, `api` under launchd, and `worker` and `whatsapp-webhook` beside
it, switched on when WhatsApp moves there. Render and Netlify hosted them from
2026-09-02 until they were retired on 2026-09-18.
`monitor` is a package with a typecheck and no server to start.

**CI deploys `prod`** — the one database, both stores in it (`docs/stores.md`); staging,
2026-10-06 to 2026-12-04, is gone. Until 2026-09-18 it deployed
nothing, for a reason that still stands: `prisma migrate status` lies in this
project, so the step that would report a bad deploy was the one that could not
be trusted. The pipeline never asks it. After `prisma migrate deploy` it asks
the database — every migration the tag carries is applied and finished, none is
half-done, and `nusantara_app`'s grants still read `t|f|t|f|t` — and it
switches no code on until all three hold — of `nusantara_pos_prod`.
`dev` has no host, so a push to any
other branch is checked and goes no further.

**`prod` has no required-reviewer gate.** That protection rule needs a paid plan
on a private repository, and this one is GitHub Free. What stands in for it is
the deployment branch policy: only a `v*` tag can enter `prod`, and cutting a
tag is already a deliberate act. If the repo moves to Pro or Team, add the
reviewer gate in Settings → Environments → prod.

Both stores live in the one install on the shop's Mac mini (`docs/stores.md`).
