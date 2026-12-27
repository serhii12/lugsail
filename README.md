# lugsail

A template for a secure web app in TypeScript, on Cloudflare Workers or on your own server. One server gives the API and the client on one origin.

It is for people who build apps with coding agents. Each feature has one interface file that a person reads. Lint and checks hold the rules, so an agent cannot skip them.

It is a foundation, not a product. It has no sample feature, no component set and no product screens.

## What is in it

- Sign-in with OpenID Connect, and sessions.
- Actions: one gate decides who is allowed, asks a person to confirm, stops a second run with an idempotency key, and runs a bot check on public actions that cost money.
- Postgres with row-level security, or D1.
- Five languages.
- Background jobs in steps, with retries, and mail through Resend. See `docs/modules.md`.
- Health checks, and one log line for each request.
- `docs/system.md`, a page made from the code that lists everything a caller can do.
- `GET /api/openapi.json` and `GET /api/actions.md`, the same actions for people and agents, and a command line in `apps/app/scripts/cli.ts` that calls them.
- A CI workflow with one required check, and a guide for the first deploy.

It is not finished. Tenants and roles, payments, public pages and an MCP door are not in it yet.

## Stack

Cloudflare Workers with Postgres through Hyperdrive (or D1), or Node.js in Docker with Postgres. Then Hono, Effect (server only), React, TanStack Router and Query, StyleX, Vite+, pnpm. All versions are in the `catalog` in `pnpm-workspace.yaml`.

## Make a project

You need Git and Node.js 26.15.1 or newer.

```sh
git clone https://github.com/serhii12/lugsail
lugsail/init.sh my-app
```

The script writes a new folder, `my-app`, next to the template. It never changes the template. It asks where the app runs and which database it has, and removes the files of the others. Then it prints the next steps. With flags it asks nothing: `node lugsail/scripts/init.ts my-app --on cloudflare --db postgres --yes`.

| Option              | Does                                                                               |
| ------------------- | ---------------------------------------------------------------------------------- |
| `--on <host>`       | `cloudflare` or `own-server`: where the app runs. Default: `cloudflare`            |
| `--db postgres\|d1` | The database to keep. Your own server runs Postgres                                |
| `--host <host>`     | `planetscale`, `supabase`, `neon`, `other` or `later`. Postgres on Cloudflare only |
| `--to <folder>`     | A new or empty folder for the project. Default: `../<name>`                        |
| `--yes`             | Ask nothing, and write                                                             |
| `--dry-run`         | Show what it would write, and write nothing                                        |

In a terminal and without `--yes`, it asks for what you leave out.

## Work on the template

You need Node.js 26.15.1 or newer, pnpm, and Docker for the local Postgres. `mise.toml` pins Node.js, pnpm and `vp` (Vite+). With [mise](https://mise.jdx.dev), run `mise install` first.

1. Run `pnpm install`. It switches to the pnpm version in `package.json`, installs `vp` in the project and adds the pre-commit hook.
2. Run `docker compose up -d --wait`. It starts Postgres 18 on port 15432 and a pooler on 16432.
3. Run `vp run dev` and open http://localhost:5173. Sign-in uses a fake identity provider, so it needs no account.
4. Run `vp run check`.
5. Run `vp run @lugsail/app#e2e`. The first time, install the browser: `cd apps/app`, then `vp exec playwright install chromium`.

`vp` is in `node_modules/.bin`. If your shell does not find it, put `pnpm exec` in front: `pnpm exec vp run check`.

The fake provider is in the dev and e2e modes only. A test holds it out of production builds.

For the first deploy on Cloudflare and for a rollback, follow `docs/deploy.md`. For your own server, follow `own-server/docs/deploy.md`.

## Where it runs

Everything that differs between the hosts is behind `apps/app/hosting/host.ts`: how the build is made and its files are sent, the limits on calls, the caller's address and the traces. Lint keeps a host's packages out of `src/`.

- **Cloudflare**: a Worker, with `cloudflare.config.ts`.
- **Your own server**: a container on Node.js with Postgres next to it. The deploy files are from [Slipway](https://github.com/serhii12/slipway), which uses Docker and Kamal. `own-server/` holds what a project gets at its root.

To try the other host here, change `cloudflare` to `own-server` in the `#hosting/*` line in `apps/app/package.json`, and run `vp run @lugsail/app#e2e`.

## Database

Postgres is the default. D1 fits small, internal or single-tenant apps, on Cloudflare only. It has no row-level security, runs one query at a time, and holds 10 GB at most.

To switch, change `postgres` to `d1` in the `#database/*` line in `apps/app/package.json`. The config, the Worker, the scripts and the browser tests all follow that line. The tests always cover every adapter that is present.

The setup script removes the database that you do not keep.

In production, Postgres needs two roles. The owner role runs `vp run @lugsail/app#migrate` with its direct connection string in `DATABASE_OWNER_URL`, which must have `sslmode=verify-full`. The app role is named `lugsail_app`, owns nothing and has `NOBYPASSRLS`. Hyperdrive connects as the app role, with query caching off. `/api/health/ready` answers 503 when the database does not have the newest migration, when a setting is empty, or when the Worker connects as a role that can do more than read and write rows, or that signed in as another role. `/up` says the same for a deploy kit, without the settings.

## Languages

The app speaks English, Spanish, German, French and Japanese. No native speaker has read the last four yet. One more language is one more file in `apps/app/messages`, and the check says what is missing. See `docs/rules/languages.md`.

## Public pages

The landing page, a blog from Markdown files and pages made from data are finished HTML, in every language, with a sitemap, link previews and Markdown for agents. See `docs/rules/public-pages.md`.

## Commands

| Command                        | Does                                                                                                     |
| ------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `vp run test --since-last-run` | Only the tests that your change affects                                                                  |
| `vp run check`                 | The full check: types, format, lint, `tsc`, Effect diagnostics, tests, messages, migrations, unused code |
| `vp check`                     | Only format, lint and types                                                                              |
| `vp run lint:fix`              | Apply safe format and lint fixes                                                                         |
| `vp run @lugsail/app#migrate`  | Apply new migrations to the production database                                                          |
| `vp run dev`                   | Local dev server, with a fake identity provider                                                          |
| `vp run deploy:check`          | Say what is missing for a production deploy                                                              |
| `vp run @lugsail/app#e2e`      | Build in e2e mode and run Playwright                                                                     |
| `vp run @lugsail/app#routes`   | Generate the route tree                                                                                  |
| `vp run @lugsail/app#messages` | Check the message files and list the languages                                                           |
| `vp run template:check`        | Make a project, on Cloudflare with Postgres if you give no flag, and run its checks                      |

## Layout

```
compose.yaml              Local Postgres and pooler.
init.sh                   Makes a project from the template, with scripts/init.ts.
own-server/               What a project on your own server has at its root: Dockerfile, deploy files, guide.
docs/                     The first deploy, the rules by area, and the generated system page.
.github/                  The CI workflow, and the rules for the main branch.
vite.config.ts            Lint, format and pre-commit rules for the whole repo.
apps/app/
  cloudflare.config.ts    Worker, bindings, assets and limits. Modes: production, dev, e2e.
  database/               One folder for each database adapter. package.json picks one.
  migrations/             SQL for each database. Later files only add.
  messages/               The text of the app, one file for each language.
  hosting/                host.ts says what a host gives the app. One folder for each host.
  src/site/               Public pages. site.ts says how to declare one.
  src/language/           Picks the language, loads its text, writes numbers and dates.
  src/server/app/         HTTP: middleware, routes, error bodies, sign-in, cookies.
  src/server/business/    One folder for each feature. <feature>.ts says what it offers.
                          internal/ has the logic and the stores. No HTTP.
  src/server/foundation/  Plumbing that imports nothing from the project.
  src/server/e2e/         dev and e2e modes only: the app with a fake identity provider.
  src/client/             Typed client, routes, styles and UI primitives.
  test/                   Server, store and UI tests.
  e2e/                    Playwright tests against the built server.
tools/oxlint/anti-slop/   Vendored lint plugin (MIT).
```

The rules for changes are in `AGENTS.md`.

## License

Apache-2.0. See `LICENSE`. The lint rules in `tools/oxlint/anti-slop` come from other projects and keep their own MIT license files. The deploy files in `own-server/` come from Slipway, with its license in `own-server/LICENSE-slipway`.
