# Lugsail

<!-- only: cloudflare -->

A web app on Cloudflare. One Worker serves the API and the client on one origin.

<!-- end -->

<!-- only: own-server -->

A web app on your own server. One container serves the API and the client on one origin.

<!-- end -->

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

## Guides

- `docs/build-an-app.md`: read this first. How to go from here to a product, with one example
- `docs/system.md`: everything a caller can do, made from the code
- `docs/database.md`: the database, its backups, and how to design a table
- `docs/modules.md`: jobs, mails, and how to build what is not here
- `docs/cli.md`: how a script or an agent calls the app
- `docs/agents.md`: what the token of a script or an agent needs, and what it can do
- `docs/accounts.md`: when a person leaves, and how to change the sign-in provider
- `docs/deploy.md`: the first deploy, and how to roll back
- `docs/launch.md`: the list to go through before you go live
- `docs/operations.md`: once it is live. Change a secret, a leak, a question about data, a buyer who got nothing
- `docs/adr/`: why it is like this

## Commands

| Command               | Does                                                                 |
| --------------------- | -------------------------------------------------------------------- |
| `vp run dev`          | Local dev server                                                     |
| `vp run check`        | The full check: types, format, lint, tests, migrations, docs, unused |
| `vp run check:docs`   | Only that each link, path, command and name in the docs exists       |
| `vp check`            | Only format, lint and types                                          |
| `vp run lint:fix`     | Apply safe format and lint fixes                                     |
| `vp run deploy:check` | Say what is missing for a production deploy                          |

In `apps/app`, `vp run e2e` runs the browser tests, and `vp run routes` generates the route tree.

<!-- only: cloudflare -->

`vp run migrate`, also there, applies new migrations to the production database. `vp run deploy` deploys the checked out commit. The pipeline runs it on `main`, and a person can run it by hand. `vp run deploy:github` sets up the repo on GitHub, and `vp run deploy:token` makes the token that the pipeline deploys with. `vp run edge` compares the rules against scanners with your zone, as `docs/deploy.md` says. `vp run rollback <commit>` puts an older commit back.

`vp run operator` is for a bad day, as `docs/operations.md` says.

<!-- end -->

<!-- only: own-server -->

`node apps/app/hosting/own-server/check-image.ts` builds the image and starts it on an empty Postgres. It needs Docker.

<!-- end -->

## Database

<!-- only: cloudflare, postgres -->

Postgres, through Hyperdrive. Production needs two roles. The owner role runs the migrations, with its direct connection string in `DATABASE_OWNER_URL`. The app role is `lugsail_app`, owns nothing and has `NOBYPASSRLS`.

<!-- end -->

<!-- only: own-server -->

Postgres, on the same server. The deploy applies the migrations as the role `lugsail_owner`. The app connects as `lugsail_app`, which owns nothing and has `NOBYPASSRLS`, with one pool of 10 connections.

<!-- end -->

<!-- only: d1 -->

D1. Only the `WHERE` filter of each query and the tests keep tenants apart, because the database itself does not. It runs one query at a time and holds 10 GB at most.

<!-- end -->

## Layout

- `apps/app/settings.ts`: the address of the app, sign-in and the bot check
- `apps/app/database/`: the database adapter and its local setup
- `apps/app/migrations/`: SQL files. Later files only add
- `apps/app/hosting/`: `host.ts` says what a host gives the app, and the folder in it is the host
- `apps/app/src/site/`: public pages, with their rules in `docs/rules/public-pages.md`
- `apps/app/src/server/app/`: HTTP
- `apps/app/src/server/business/`: one folder for each feature
- `apps/app/src/server/foundation/`: plumbing that imports nothing from the project
- `apps/app/src/client/`: routes, styles and UI
- `apps/app/test/` and `apps/app/e2e/`: tests

<!-- only: cloudflare -->

The Worker, its bindings and its limits are in `apps/app/cloudflare.config.ts`.

<!-- end -->

<!-- only: own-server -->

`Dockerfile`, `config/deploy.yml`, `.kamal/` and `deploy-workflows/` are for the deploy, which `docs/deploy.md` explains.

<!-- end -->

The rules for changes are in `AGENTS.md`.

## License

`LICENSE` came with the template. It covers the code that came from it.

<!-- only: own-server -->

The deploy files come from Slipway, with its license in `LICENSE-slipway`.

<!-- end -->
