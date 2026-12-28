<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.svg">
    <img src=".github/assets/banner-light.svg" alt="lugsail" width="720">
  </picture>
</p>

<p align="center">
  A TypeScript template for a web app that you can sell. Copy it, then build your product on top.
</p>

<p align="center">
  <a href="https://github.com/serhii12/lugsail/actions/workflows/ci.yml"><img src="https://github.com/serhii12/lugsail/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue" alt="License: Apache-2.0"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/serhii12/lugsail"><img src="https://api.scorecard.dev/projects/github.com/serhii12/lugsail/badge" alt="OpenSSF Scorecard"></a>
</p>

One server gives the API and the pages on one origin. It runs on Cloudflare Workers or on your own server. It is made for people who build with coding agents: you read one short file for each feature, and checks hold most of the rules, so an agent cannot skip those.

It is not a finished product, a library, or a set of pretty screens. You get one plain landing page and no sample feature.

**Contents:** [What you get](#what-you-get) · [Quick start](#quick-start) · [How a request moves](#how-a-request-moves) · [Where it runs](#where-it-runs) · [Work with agents](#work-with-agents) · [Guides](#guides) · [Commands](#commands) · [Layout](#layout) · [Contributing](#contributing) · [License](#license)

## What you get

| Part             | What is there                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------ |
| **Sign-in**      | OpenID Connect and sessions. An app with no accounts turns it off with one setting                     |
| **Actions**      | One gate for everything a caller can do: who may, the input, people-only steps, retries, bots, payment |
| **Teams**        | Tenants, members and roles, as an API. There are no screens for them                                   |
| **Database**     | Postgres with row-level security, or D1                                                                |
| **Jobs**         | Background work in steps, with retries                                                                 |
| **Mail**         | Through Resend                                                                                         |
| **Payments**     | One-time, through Stripe Checkout, for a buyer with no account. No subscriptions                       |
| **Public pages** | A landing page, a blog and pages made from data                                                        |
| **Languages**    | English, Spanish, German, French and Japanese                                                          |
| **Telemetry**    | Health checks, traces, and one log line for each request                                               |
| **For agents**   | An OpenAPI document, a short Markdown list of the actions, a command line, and an MCP door at `/mcp`   |
| **CI**           | One required check, and a guide for the first deploy                                                   |

**Stack:** Hono, Effect (server only), React, TanStack Router and Query, StyleX, Vite+ and pnpm. All versions are in the `catalog` in `pnpm-workspace.yaml`.

## Quick start

You need Git, Node.js 26.15.1 or newer, and pnpm. Postgres on your machine also needs Docker. D1 does not.

**1. Make a project.** The script asks where the app runs and which database it has.

```sh
git clone https://github.com/serhii12/lugsail
lugsail/init.sh my-app
```

It writes a new folder, `my-app`, next to the template, and leaves out the files of the host and the database that you did not pick. It never changes the template.

**2. Start it.** Skip the `docker` line if you picked D1.

```sh
cd my-app
pnpm install
docker compose up -d --wait
pnpm exec vp run dev
```

Open http://localhost:5173. Sign-in uses a fake identity provider, so you need no account.

**3. Build your product.** Give your agent `docs/build-an-app.md` and your idea.

<details>
<summary>All options of the script</summary>

<br>

With flags it asks nothing: `node lugsail/scripts/init.ts my-app --on cloudflare --db postgres --yes`.

| Option              | Does                                                                               |
| ------------------- | ---------------------------------------------------------------------------------- |
| `--on <host>`       | `cloudflare` or `own-server`: where the app runs. Default: `cloudflare`            |
| `--db postgres\|d1` | The database to keep. Your own server runs Postgres                                |
| `--host <host>`     | `planetscale`, `supabase`, `neon`, `other` or `later`. Postgres on Cloudflare only |
| `--to <folder>`     | A new or empty folder for the project. Default: `../<name>`                        |
| `--yes`             | Ask nothing, and write                                                             |
| `--dry-run`         | Show what it would write, and write nothing                                        |

In a terminal and without `--yes`, it asks for what you leave out. When a run fails, it removes what it made, by path, and leaves everything else in the folder.

</details>

## How a request moves

Every action passes the same gate, whoever calls it. A feature says what it allows, and the gate holds it.

```mermaid
flowchart LR
    caller(["Browser,<br/>script<br/>or agent"]) --> shell["<b>Shell</b><br/>request ID<br/>security headers<br/>deadline, size limit<br/>rate limits<br/>who is calling"]
    shell --> gate["<b>Gate</b><br/>1. may they see it?<br/>2. is the input right?<br/>3. is the role right?<br/>4. must it be a person?<br/>5. was the key used?<br/>6. is it a bot?<br/>7. is it paid?"]
    gate --> run["<b>Your code</b><br/>the run function<br/>of the action"]
    run --> store[("<b>Store</b><br/>one atomic step")]
    gate -. "no" .-> problem["A problem<br/>with a code"]
```

An action uses only the checks that it asks for. The key is an idempotency key: a retry with the same one gets the first answer, and the work is not done twice.

An action with a price has no run function. The gate asks for the money, and a job does the rest after the payment. Other slow work is a job too, saved in the same step as the change that causes it.

[What the system can do](docs/system.md) lists every action, who may call it and how it can refuse. It is made from the code.

## Where it runs

|                  | Cloudflare                                            | Your own server                                    |
| ---------------- | ----------------------------------------------------- | -------------------------------------------------- |
| **Take it when** | You want no server to look after, or you are not sure | You want one place for the app and its data        |
| **The app**      | A Worker                                              | A container on Node.js                             |
| **Database**     | Postgres through Hyperdrive, or D1                    | Postgres, next to the app                          |
| **Deploy**       | [From the CI workflow](docs/deploy.md)                | [With Docker and Kamal](own-server/docs/deploy.md) |

The code of your product is the same on both. What differs is behind `apps/app/hosting/host.ts`, and lint keeps the packages of a host out of `src/`. The deploy files for your own server are from [Slipway](https://github.com/serhii12/slipway).

Not sure about the database? Take Postgres. [Database](docs/database.md) has the reasons.

## Work with agents

**Agents that write the code** start with [AGENTS.md](AGENTS.md). It has the rules, and names the check that holds each one. The rules that only a person can check are marked `(review only)`.

**Agents that call the app** read what it can do from the app itself:

- `GET /api/openapi.json`: the full contract, made from the routes
- `GET /api/actions.md`: the short list of the actions and of every code
- `apps/app/scripts/cli.ts`: a command line that reads the contract. It needs Node.js and no package

```sh
export API_ORIGIN=http://localhost:5173
node apps/app/scripts/cli.ts list
node apps/app/scripts/cli.ts describe create_tenant
```

[Call it from a script or an agent](docs/cli.md) has tokens, keys and exit codes.

## Guides

| Read                                                         | When                                                                                          |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| [Build an app](docs/build-an-app.md)                         | First. What to use, what to ignore, and one example from start to end                         |
| [What the system can do](docs/system.md)                     | You want to see every action. Made from the code                                              |
| [Database](docs/database.md)                                 | You choose a database or a host, or you need data back                                        |
| [Jobs, mails, and parts to add](docs/modules.md)             | Work is slow, you send mail, or you need a part that is not here                              |
| [Call it from a script or an agent](docs/cli.md)             | Something other than the browser calls the app                                                |
| [Tokens of agents](docs/agents.md)                           | A script or an agent acts for a person: what its token needs, and what it can do              |
| [Accounts](docs/accounts.md)                                 | A person leaves, or you change the sign-in provider                                           |
| [First deploy on Cloudflare](docs/deploy.md)                 | You are ready to put it online, or to roll back                                               |
| [First deploy on your own server](own-server/docs/deploy.md) | The same, for your own server                                                                 |
| [Before you go live](docs/launch.md)                         | Before you tell people about it                                                               |
| [Run the app](docs/operations.md)                            | It is live: change a secret, one leaked, a person asks for their data, or a buyer got nothing |
| [Decisions](docs/adr/)                                       | You ask "why is it like this?"                                                                |

## Commands

`vp` is Vite+. It is in `node_modules/.bin`. If your shell does not find it, put `pnpm exec` in front.

| Command                        | Does                                                                                                           |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `vp run dev`                   | Local dev server, with a fake identity provider                                                                |
| `vp run test --since-last-run` | Only the tests that your change affects                                                                        |
| `vp run check`                 | The full check: types, format, lint, `tsc`, Effect diagnostics, tests, messages, migrations, docs, unused code |
| `vp check`                     | Only format, lint and types                                                                                    |
| `vp run lint:fix`              | Apply safe format and lint fixes                                                                               |
| `vp run deploy:check`          | Say what is missing for a production deploy                                                                    |

In the template, the commands of the app itself have its name in front. In your project, that is the name that you gave.

| Command                        | Does                                                           |
| ------------------------------ | -------------------------------------------------------------- |
| `vp run @lugsail/app#e2e`      | Build in e2e mode and run Playwright                           |
| `vp run @lugsail/app#deploy`   | Deploy the checked out commit, on Cloudflare. CI runs it too   |
| `vp run @lugsail/app#migrate`  | Apply new migrations to the production database, on Cloudflare |
| `vp run @lugsail/app#routes`   | Generate the route tree                                        |
| `vp run @lugsail/app#messages` | Check the message files and list the languages                 |

## Layout

| Path                              | What is there                                                               |
| --------------------------------- | --------------------------------------------------------------------------- |
| `apps/app/src/server/business/`   | One folder for each feature. `internal/` has the logic and the stores       |
| `apps/app/src/server/app/`        | HTTP: routes, middleware, error bodies, sign-in                             |
| `apps/app/src/server/foundation/` | Plumbing that imports nothing from the project                              |
| `apps/app/src/server/e2e/`        | For the dev and e2e modes only, with the fake services                      |
| `apps/app/src/client/`            | The typed client, routes, styles and UI parts                               |
| `apps/app/src/site/`              | Public pages. `site.ts` says how to declare one                             |
| `apps/app/settings.ts`            | What the app turns on                                                       |
| `apps/app/messages/`              | The text of the app, one file for each language                             |
| `apps/app/database/`              | One folder for each database. `package.json` picks one                      |
| `apps/app/migrations/`            | SQL for each database. Later files only add                                 |
| `apps/app/hosting/`               | One folder for each host. `host.ts` says what a host gives the app          |
| `apps/app/cloudflare.config.ts`   | For Cloudflare: the Worker, its bindings and limits                         |
| `apps/app/test/`, `apps/app/e2e/` | Tests                                                                       |
| `own-server/`                     | What a project on your own server has at its root, such as the `Dockerfile` |
| `scripts/`                        | Makes a project from the template. `init.sh` starts it                      |
| `tools/oxlint/`                   | Our lint rules, and some from other projects                                |
| `docs/`                           | The guides, the rules by area, the decisions, and the generated system page |
| `vite.config.ts`                  | Lint, format and pre-commit rules for the whole repo                        |
| `compose.yaml`                    | The local Postgres and pooler                                               |

## Contributing

Found a bug, or have an idea? [Open an issue](https://github.com/serhii12/lugsail/issues/new/choose). Pull requests are for collaborators only, for now. [CONTRIBUTING.md](CONTRIBUTING.md) says how to work on the template, and the [code of conduct](CODE_OF_CONDUCT.md) says how we treat each other.

Found a security problem? Do not open an issue. [SECURITY.md](SECURITY.md) has the private way.

## License

[Apache-2.0](LICENSE). You may use it in a commercial and closed app.

The lint rules in `tools/oxlint/anti-slop` come from other projects and keep their own MIT license files. The deploy files in `own-server/` come from Slipway, with its license in `own-server/LICENSE-slipway`.
