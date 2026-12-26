# lugsail

A template for a secure web app on Cloudflare. One Worker serves the API and the client on one origin.

The base has sign-in with OpenID Connect, sessions, health checks, one log line per request, and idempotency keys. It has no sample feature.

## Stack

Cloudflare Workers and D1, Hono, Effect (server only), React, TanStack Router and Query, StyleX, Vite+, pnpm. All versions are in the `catalog` in `pnpm-workspace.yaml`.

## Start

You need Node.js 26.15.1 or newer and pnpm 12.

1. Run `pnpm install`. This also installs the pre-commit hook.
2. Run `pnpm check`.
3. Run `pnpm --filter @lugsail/app exec playwright install chromium` once, then `pnpm --filter @lugsail/app e2e`.

To sign in without an identity provider, use the e2e mode. It has a fake one:

```
cd apps/app
pnpm build:e2e
pnpm exec vp preview --mode e2e --port 4173
```

## Commands

| Command                             | Does                                                                                   |
| ----------------------------------- | -------------------------------------------------------------------------------------- |
| `pnpm check`                        | Types, format, lint, `tsc`, Effect diagnostics, tests, migration rules and unused code |
| `pnpm lint:fix`                     | Apply safe format and lint fixes                                                       |
| `pnpm --filter @lugsail/app dev`    | Local dev server. Set your identity provider in `cloudflare.config.ts` first           |
| `pnpm --filter @lugsail/app e2e`    | Build in e2e mode and run Playwright                                                   |
| `pnpm --filter @lugsail/app routes` | Generate the route tree                                                                |

## Layout

```
vite.config.ts            Lint, format and pre-commit rules for the whole repo.
apps/app/
  cloudflare.config.ts    Worker, bindings, assets and limits. Modes: production, dev, e2e.
  migrations/             SQL. Later files only add.
  src/server/app/         HTTP: middleware, routes, error bodies, sign-in, cookies.
  src/server/business/    Rules, sessions, idempotency, storage contracts. No HTTP.
  src/server/foundation/  Plumbing that imports nothing from the project.
  src/server/e2e/         e2e mode only: entry and fake identity provider.
  src/client/             Typed client, routes, styles and UI primitives.
  test/                   Server, D1 store and UI tests.
  e2e/                    Playwright tests against the built Worker.
tools/oxlint/anti-slop/   Vendored lint plugin (MIT).
```

The rules for changes are in `AGENTS.md`.
