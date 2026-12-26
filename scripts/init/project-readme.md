# Lugsail

A web app on Cloudflare. One Worker serves the API and the client on one origin.

## Start

`mise.toml` pins Node.js, pnpm and `vp`. With [mise](https://mise.jdx.dev), run `mise install` and then `vp install`. Without it, run `pnpm install`, and put `pnpm exec` in front of each `vp`.

<!-- only: postgres -->

Start the local Postgres. You need Docker:

```sh
docker compose up -d --wait
```

<!-- end -->

Then run `vp run dev` and open http://localhost:5173. Sign-in uses a fake identity provider, so it needs no account.

The browser tests need Chromium once: in `apps/app`, run `vp exec playwright install chromium`.

## Commands

| Command               | Does                                                           |
| --------------------- | -------------------------------------------------------------- |
| `vp run dev`          | Local dev server                                               |
| `vp run check`        | The full check: types, format, lint, tests, migrations, unused |
| `vp check`            | Only format, lint and types                                    |
| `vp run lint:fix`     | Apply safe format and lint fixes                               |
| `vp run deploy:check` | Say what is missing for a production deploy                    |

In `apps/app`, `vp run e2e` runs the browser tests, `vp run routes` generates the route tree, and `vp run migrate` applies new migrations to the production database.

For the first deploy and for a rollback, follow `docs/deploy.md`.

## Database

<!-- only: postgres -->

Postgres, through Hyperdrive. Production needs two roles. The owner role runs the migrations, with its direct connection string in `DATABASE_OWNER_URL`. The app role is `lugsail_app`, owns nothing and has `NOBYPASSRLS`.

<!-- end -->

<!-- only: d1 -->

D1. Only the `WHERE` filter of each query and the tests keep tenants apart, because the database itself does not. It runs one query at a time and holds 10 GB at most.

<!-- end -->

## Layout

- `apps/app/cloudflare.config.ts`: the Worker, its bindings and limits
- `apps/app/database/`: the database adapter and its local setup
- `apps/app/migrations/`: SQL files. Later files only add
- `apps/app/hosting/`: what a host has to do with the built files
- `apps/app/src/site/`: public pages, with their rules in `docs/rules/public-pages.md`
- `apps/app/src/server/app/`: HTTP
- `apps/app/src/server/business/`: one folder for each feature
- `apps/app/src/server/foundation/`: plumbing that imports nothing from the project
- `apps/app/src/client/`: routes, styles and UI
- `apps/app/test/` and `apps/app/e2e/`: tests

The rules for changes are in `AGENTS.md`.

## License

`LICENSE` came with the template. It covers the code that came from it.
