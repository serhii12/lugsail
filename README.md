# lugsail

A template for a web app that you can sell. Copy it, then build your product on top.

- **Who it is for:** people who build with coding agents. You read one short file for each feature. Checks hold the rules, so an agent cannot skip them.
- **What it is not:** a finished product, a library, or a set of pretty screens. It has one plain landing page and no sample feature.
- **How to start:** make a project with the two commands under "Make a project". Then give `docs/build-an-app.md` and your idea to your agent.

It is in TypeScript, and runs on Cloudflare Workers or on your own server. One server gives the API and the pages on one origin.

## What is in it

- Sign-in with OpenID Connect, and sessions. An app with no accounts turns it off with one setting.
- Actions: one gate decides who is allowed, asks a person to confirm, stops a second run with an idempotency key, runs a bot check on public actions that cost money, and asks for the payment.
- Tenants, members and roles, as an API. There are no screens for them.
- Postgres with row-level security, or D1.
- Background jobs in steps, with retries, and mail through Resend.
- One-time payments through Stripe Checkout, for a buyer with no account.
- Public pages: a landing page, a blog and pages made from data.
- Five languages.
- Health checks, traces, and one log line for each request.
- `GET /api/openapi.json` and `GET /api/actions.md`, the same actions for people and agents, and a command line in `apps/app/scripts/cli.ts` that calls them.
- A CI workflow with one required check, and a guide for the first deploy.

**It is not finished.** You cannot turn payments on yet: their settings and the webhook are still missing. There is no MCP door for agents. Nobody has run it yet with a real Stripe, Resend or Cloudflare account, or deployed it to a real server. `docs/launch.md` says what to try first.

## Guides

| Read                                                         | When                                                                  |
| ------------------------------------------------------------ | --------------------------------------------------------------------- |
| [Build an app](docs/build-an-app.md)                         | First. What to use, what to ignore, and one example from start to end |
| [What the system can do](docs/system.md)                     | You want to see every action. Made from the code                      |
| [Database](docs/database.md)                                 | You choose a database or a host, or you need data back                |
| [Jobs, mails, and parts to add](docs/modules.md)             | Work is slow, you send mail, or you need a part that is not here      |
| [Accounts](docs/accounts.md)                                 | A person leaves, or you change the sign-in provider                   |
| [First deploy on Cloudflare](docs/deploy.md)                 | You are ready to put it online, or to roll back                       |
| [First deploy on your own server](own-server/docs/deploy.md) | The same, for your own server                                         |
| [Before you go live](docs/launch.md)                         | Before you tell people about it                                       |
| [Decisions](docs/adr/)                                       | You ask "why is it like this?"                                        |

The rules for changes are in [AGENTS.md](AGENTS.md).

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

## Call it from a script or an agent

`apps/app/scripts/cli.ts` reads `/api/openapi.json` from a running app, and calls what is in there. It needs Node.js and no package.

```sh
export API_ORIGIN=https://app.example
node apps/app/scripts/cli.ts list
node apps/app/scripts/cli.ts describe create_tenant

# API_TOKEN is an access token of your sign-in provider. The input is one JSON object on stdin.
export API_IDEMPOTENCY_KEY=$(node -p 'crypto.randomUUID()')
echo '{"name":"Team"}' | node apps/app/scripts/cli.ts call create_tenant --key
```

- **Address:** `API_ORIGIN` is `https`, or `http` on this machine. The token and the key go nowhere else, and only from the environment.
- **Key:** `--key` sends `API_IDEMPOTENCY_KEY`. An action with `"once": true` needs one. Make a new key for each new call. If no answer came, run the same call again with the same key: it does the work once, and gives the first answer.
- **Exit 0:** done. The answer is JSON on stdout. `list` and `describe` print JSON too.
- **Exit 1:** the server refused. Its problem is on stderr: read `code`, and wait `retryAfterSeconds` if it is there.
- **Exit 2:** nothing was sent, or no answer came. `{ "code": "..." }` on stderr says why.

## Database

Postgres is the default. D1 fits a small app or an internal tool, on Cloudflare only. `docs/database.md` helps you choose. The setup script removes the one that you do not keep.

To try the other one in the template, change `postgres` to `d1` in the `#database/*` line in `apps/app/package.json`. The config, the Worker, the scripts and the browser tests all follow that line. The tests always cover every adapter that is present.

In production, Postgres needs two roles. `/api/health/ready` answers 503 when the newest migration did not run, when a setting is empty, or when the app connects as a role that can do too much. `/up` says the same for a deploy kit, without the settings.

## Commands

| Command                        | Does                                                                                                           |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `vp run test --since-last-run` | Only the tests that your change affects                                                                        |
| `vp run check`                 | The full check: types, format, lint, `tsc`, Effect diagnostics, tests, messages, migrations, docs, unused code |
| `vp check`                     | Only format, lint and types                                                                                    |
| `vp run lint:fix`              | Apply safe format and lint fixes                                                                               |
| `vp run @lugsail/app#migrate`  | Apply new migrations to the production database                                                                |
| `vp run dev`                   | Local dev server, with a fake identity provider                                                                |
| `vp run deploy:check`          | Say what is missing for a production deploy                                                                    |
| `vp run @lugsail/app#e2e`      | Build in e2e mode and run Playwright                                                                           |
| `vp run @lugsail/app#routes`   | Generate the route tree                                                                                        |
| `vp run @lugsail/app#messages` | Check the message files and list the languages                                                                 |
| `vp run template:check`        | Make a project, on Cloudflare with Postgres if you give no flag, and run its checks                            |

## Layout

- `init.sh`: makes a project from the template, with `scripts/init.ts`
- `own-server/`: what a project on your own server has at its root: the `Dockerfile`, the deploy files and its deploy guide
- `compose.yaml`: the local Postgres and pooler
- `docs/`: the guides, the rules by area, the decisions, and the generated system page
- `.github/`: the CI workflow, and the rules for the main branch
- `vite.config.ts`: lint, format and pre-commit rules for the whole repo
- `tools/oxlint/`: our lint rules, and some from other projects
- `apps/app/cloudflare.config.ts`: for Cloudflare: the Worker, its bindings and limits
- `apps/app/settings.ts`: what the app turns on
- `apps/app/database/`: one folder for each database. `package.json` picks one
- `apps/app/migrations/`: SQL for each database. Later files only add
- `apps/app/messages/`: the text of the app, one file for each language
- `apps/app/hosting/`: `host.ts` says what a host gives the app, with one folder for each host
- `apps/app/src/site/`: public pages. `site.ts` says how to declare one
- `apps/app/src/server/app/`: HTTP: routes, middleware, error bodies, sign-in
- `apps/app/src/server/business/`: one folder for each feature. `internal/` has the logic and the stores
- `apps/app/src/server/foundation/`: plumbing that imports nothing from the project
- `apps/app/src/server/e2e/`: for the dev and e2e modes only, with the fake services
- `apps/app/src/client/`: the typed client, routes, styles and UI parts
- `apps/app/test/` and `apps/app/e2e/`: tests

## License

Apache-2.0. See `LICENSE`. The lint rules in `tools/oxlint/anti-slop` come from other projects and keep their own MIT license files. The deploy files in `own-server/` come from Slipway, with its license in `own-server/LICENSE-slipway`.
