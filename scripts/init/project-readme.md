# Lugsail

A web app on Cloudflare. One Worker serves the API and the client on one origin.

## Start

`mise.toml` pins Node.js, pnpm and `vp`. With [mise](https://mise.jdx.dev):

1. Run `mise install`, then `vp install`.
2. Run `docker compose up -d --wait`. It starts the local Postgres. You need Docker.
3. Run `vp run check`.

With no mise, run `pnpm install`, and put `pnpm exec` in front of each `vp`.

The browser tests need Chromium once: in `apps/app`, run `vp exec playwright install chromium`.

## Commands

| Command                       | Does                                                           |
| ----------------------------- | -------------------------------------------------------------- |
| `vp run check`                | The full check: types, format, lint, tests, migrations, unused |
| `vp check`                    | Only format, lint and types                                    |
| `vp run lint:fix`             | Apply safe format and lint fixes                               |
| `vp run @lugsail/app#dev`     | Local dev server                                               |
| `vp run @lugsail/app#e2e`     | Build in e2e mode and run the browser tests                    |
| `vp run @lugsail/app#migrate` | Apply new migrations to the production database                |
| `vp run @lugsail/app#routes`  | Generate the route tree                                        |

## Database

Postgres, through Hyperdrive. Production needs two roles. The owner role runs the migrations, with its direct connection string in `DATABASE_OWNER_URL`. The app role is `lugsail_app`, owns nothing and has `NOBYPASSRLS`.

D1. It has no row-level security, so the `WHERE` filter of each query and the tests keep tenants apart. It runs one query at a time and holds 10 GB at most. The migrations of the production database need its ID in `D1_DATABASE_ID`.

## Layout

- `apps/app/cloudflare.config.ts`: the Worker, its bindings and limits
- `apps/app/database/`: the database adapter and its local setup
- `apps/app/migrations/`: SQL files. Later files only add
- `apps/app/src/server/app/`: HTTP
- `apps/app/src/server/business/`: one folder for each feature
- `apps/app/src/server/foundation/`: plumbing that imports nothing from the project
- `apps/app/src/client/`: routes, styles and UI
- `apps/app/test/` and `apps/app/e2e/`: tests

The rules for changes are in `AGENTS.md`.
