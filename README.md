# lugsail

A template for a secure web app on Cloudflare. One Worker serves the API and the client on one origin.

The base has sign-in with OpenID Connect, sessions, health checks, one log line per request, and idempotency keys. It has no sample feature.

## Stack

Cloudflare Workers, Postgres through Hyperdrive (or D1), Hono, Effect (server only), React, TanStack Router and Query, StyleX, Vite+, pnpm. All versions are in the `catalog` in `pnpm-workspace.yaml`.

## Start

You need Node.js 26.15.1 or newer, pnpm, and Docker for the local Postgres.

1. Run `pnpm install`. It switches to the pnpm version in `package.json`, installs `vp` (Vite+) in the project and adds the pre-commit hook.
2. Run `docker compose up -d --wait`. It starts Postgres 18 on port 15432 and a pooler on 16432.
3. Run `vp run check`.
4. Run `vp run @lugsail/app#e2e`. The first time, install the browser: `cd apps/app`, then `vp exec playwright install chromium`.

`vp` is in `node_modules/.bin`. If your shell does not find it, put `pnpm exec` in front: `pnpm exec vp run check`.

To sign in without an identity provider, use the e2e mode. It has a fake one:

```
cd apps/app
node scripts/database.ts prepare e2e
vp run build:e2e
vp preview --mode e2e --port 4173
```

## Database

Postgres is the default. D1 fits small, internal or single-tenant apps. It has no row-level security, runs one query at a time, and holds 10 GB at most.

To switch, change `postgres` to `d1` in the `#database/*` line in `apps/app/package.json`. The config, the Worker, the scripts and the browser tests all follow that line. The tests always cover every adapter that is present.

To remove an adapter:

| Remove   | Delete these                                                                                                                                                 | Then                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| D1       | `database/d1`, `migrations/d1`, `src/server/foundation/d1.ts`, every `internal/stores/d1.ts`, `test/**/d1*.ts`                                               | Nothing                                                                                |
| Postgres | `compose.yaml`, `database/postgres`, `migrations/postgres`, `src/server/foundation/postgres.ts`, every `internal/stores/postgres.ts`, `test/**/postgres*.ts` | Switch to D1, and remove `@effect/sql-pg` from `apps/app/package.json` and the catalog |

In production, Postgres needs two roles. The owner role runs `vp run @lugsail/app#migrate` with its direct connection string in `DATABASE_OWNER_URL`. The app role is named `lugsail_app`, owns nothing and has `NOBYPASSRLS`. Hyperdrive connects as the app role, with query caching off. `/api/health/ready` answers 503 when the Worker connects as a role that can skip row-level security.

## Commands

| Command                       | Does                                                                                           |
| ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `vp run check`                | The full check: types, format, lint, `tsc`, Effect diagnostics, tests, migrations, unused code |
| `vp check`                    | Only format, lint and types                                                                    |
| `vp run lint:fix`             | Apply safe format and lint fixes                                                               |
| `vp run @lugsail/app#migrate` | Apply new migrations to the production database                                                |
| `vp run @lugsail/app#dev`     | Local dev server. Set your identity provider in `cloudflare.config.ts` first                   |
| `vp run @lugsail/app#e2e`     | Build in e2e mode and run Playwright                                                           |
| `vp run @lugsail/app#routes`  | Generate the route tree                                                                        |

## Layout

```
compose.yaml              Local Postgres and pooler.
vite.config.ts            Lint, format and pre-commit rules for the whole repo.
apps/app/
  cloudflare.config.ts    Worker, bindings, assets and limits. Modes: production, dev, e2e.
  database/               One folder for each database adapter. package.json picks one.
  migrations/             SQL for each database. Later files only add.
  src/server/app/         HTTP: middleware, routes, error bodies, sign-in, cookies.
  src/server/business/    One folder for each feature. <feature>.ts says what it offers.
                          internal/ has the logic and the stores. No HTTP.
  src/server/foundation/  Plumbing that imports nothing from the project.
  src/server/e2e/         e2e mode only: entry and fake identity provider.
  src/client/             Typed client, routes, styles and UI primitives.
  test/                   Server, store and UI tests.
  e2e/                    Playwright tests against the built Worker.
tools/oxlint/anti-slop/   Vendored lint plugin (MIT).
```

The rules for changes are in `AGENTS.md`.
