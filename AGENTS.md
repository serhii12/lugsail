# Rules for coding agents

These rules apply to every change in this repository. Read them before you write code.

To build a product, start with `docs/build-an-app.md`. For the database, read `docs/database.md`. For a part that is not here, read `docs/modules.md`. Before going live, go through `docs/launch.md`. `docs/adr/` says why things are as they are.

## Gate

1. After each code change, run `vp run test --since-last-run`. This command runs only the tests that the change affects.
2. Before you say that the work is complete, run `vp run check` one time. It runs all tests and every other check, and all must pass. Plain `vp check` is only format, lint and types.
3. If you change the client, the entry of the server or `hosting/`, also run `vp run @lugsail/app#e2e`.
4. Do not disable a lint rule to make the gate pass. Fix the code.
5. Do not add `// oxlint-disable` comments. A `react-doctor-disable-next-line` comment needs a reason on the line above it.
6. Import test APIs from `vite-plus/test`. Do not install or import `vitest` directly.
7. In `docs/`, in the README and here, name only links, paths, commands and names in code that exist. `check:docs` holds this.

## Layers

1. Put business rules in `apps/*/src/server/business`. This code must not import Hono or files from `app/`.
2. Put HTTP code in `apps/*/src/server/app`. Handlers decode input, call business code, and map results to responses.
3. Give each feature one interface file, `business/<feature>/<feature>.ts`: its data types, what it offers and its store contract. Put logic and stores in `internal/`.
4. Import `internal/` only from the same feature, a `composition.ts` in `database/<adapter>/` and tests. Lint holds this.
5. `foundation/` imports nothing from the project. Lint holds this.
6. Write the path of an `import()` as a plain string, not in backticks. Outside `scripts/` and `test/`, do not compute it either, and do not use `import.meta.glob`. Lint holds this.
7. Code in `src/` runs on every host. It asks for what a host must give through `hosting/host.ts`, and never imports a package of a host, code from `hosting/<host>/`, `node:child_process` or `node:module`. Lint holds this.
8. Do not import from `src/server/e2e/` in production code. Only the entry of the dev and e2e modes does. A test of the production build in `test/server/` holds this.

## Actions

1. Everything a caller can do is an action in `business/<feature>/<feature>.ts`. Put `implement` in `internal/ready.ts`, and export its result from `business/<feature>/ready.ts` for the routes. `tenants` and `members` show the pattern. Start-up fails on a declaration that breaks a rule.
2. Give each action a route with `serve` or `serveJson` from `app/door.ts`. Mount it in `publicArea(signIn)` when `allowed` is `"anyone"`, and in `signedInArea(signIn)` if not. Name what the address gives, so that no body can replace it: `path: { userId: "userId" }` for `/members/:userId`, and `query: { after: String, limit: Number }` for `?after=<id>&limit=20`. Without a body, it does not compile until each field has a place. Start-up fails in the wrong area, and for a role without `membership()` in front. Wrap your own middleware in `middleware()`: it passes a request on or answers with a problem, and never gives a typed answer. `test/server/contract.test.ts` holds this for every handler.
3. Read `allowed: "anyone"` twice in a review: `docs/system.md` shows it in bold.
4. A public action names what it makes with a `PublicId`. Take that ID from `query`, such as `query: { id: String }` for `/result?id=<id>`, or from the body, never from `path`: whoever has it can read the thing, and Cloudflare's traces keep each path. Start-up holds this. A signed-in route may have IDs in its path.
5. Set `once: true` when a second run does harm. The gate handles the idempotency key, so do not handle it in a route. A GET only reads: start-up refuses one for an action with `records`, `once`, `costs`, `price` or `confirm`, and `test/server/manifest-reads.test.ts` holds that. Any other change may not have a GET either, but for `list_tenants`, which opens the personal workspace of someone who has none (review only).
6. The gate can forget a key, so the store of a `once` action saves it too. Put the key on a row of the same step, under a unique index: `(user_id, request_key)`, or `request_key` alone for a public action. If the key is there, write nothing. Return the first result when the input is the same, and refuse with `idempotency-key-reused` when it differs. Add the action to `test/contracts/once-actions.ts`. `test/server/contract.test.ts` fails without it, and `test/contracts/once.ts` holds the rest on every database.
7. Refuse before you write. A `Refused` frees the key. For a `once` action, give a call for each of its refusals in `test/contracts/once-actions.ts`, and `test/contracts/once.ts` holds that nothing was written. For any other action: (review only).
8. Call another service, such as Resend, after the step has committed. Send only what the saved row holds, with a key that is saved in that row, and save the answer. Save that a try starts before you call. These services forget a key after about a day, so before a second try, ask them what the first one did, by your own ID and with a call that sees new data at once (review only). `test/support/posters.ts` shows the pattern, and `test/contracts/posters.ts` tests it.
9. Sell a thing with an action that has a `price`, and never call Stripe for money in a run function. Such an action has no run function: the gate asks for the money and answers 402 until Stripe says that it is paid. The price is in the code, never in the input. Start-up holds the rest, and `test/server/action-price.test.ts` holds the gate. Make and show what was paid for only from `Orders.readPaid`, which gives the input of a paid order and of no other (review only). `test/contracts/payments.ts` holds when an order is paid, on every database.
10. Put a new gate code in `app/refusals.ts` with its status. It does not compile without one.
11. Start-up fails when a route and an action do not match. `app/manifest.ts` is the one join of the two. Read it. Do not write a second one.
12. After an action changes, run `node apps/app/scripts/system-map.ts`. It writes `docs/system.md` and `docs/actions.json`. `--check` fails when either is stale, and `test/server/action-map.test.ts` holds that.
13. A break in the contract is a new action name that ends in a version number, on its own route. Keep the old action for a while. The diff of `docs/actions.json` shows the change in review (review only).
14. A result that the browser works out also has a public action that stores nothing (review only).
15. Give each new action a row in `test/server/permission-matrix.test.ts`, which holds that none is missing. Write it by hand, and change a row that is there only when you mean to change who may do it (review only).

## The MCP door

1. Every tool of `POST /mcp` comes from the manifest, so a new action is a tool with no other code. Do not write a second list. `test/server/mcp-tools.test.ts` holds this.
2. `app/mcp.ts` reads the token and the arguments, and words what the gate answers. Do not check a role, a scope or an input there. `test/contracts/tenants-mcp.ts` holds on every database that the gate and the stores decide.
3. Only a missing or bad token (401) and a missing scope (403) are answers of HTTP. Every other refusal is a result with `isError: true`. `test/server/mcp-tokens.test.ts` holds this.
4. An unpaid action is a result and no error, with no ID of the order. Never put its link in an error, in the log or on a span. `test/server/mcp-errors.test.ts` holds this, and that no text of a defect or of the SDK reaches the caller.
5. Read the whole answer of the SDK before the request ends, because the database closes with it. Add no method to the list in `app/mcp.ts` that keeps a stream open. `test/server/mcp-eras.test.ts` holds this for the protocols of 2025 and 2026.
6. Import only `@modelcontextprotocol/server` in `src/`. The client package is for tests, and the tests of the production builds hold that it never ships.

## Jobs and mails

1. Work that takes more than a few seconds, or that calls a service after a change, is a job. `docs/modules.md` shows how to add one and how to send a mail.
2. Declare a job in `jobs` of the interface file and a mail in `emails`. Add a job to `readyJobs` in `app/jobs.ts`. `test/server/contract.test.ts` holds that each one runs, and is in `docs/system.md`.
3. Add a job with `startJob`, in the same step as the change that causes it. Lint lets only a store of the same database import it, and keeps `business/jobs/store.ts` from features.
4. Give each call to another service its own step, and give it `key` and `signal` (review only).
5. Do not put a text of the input in the code of a `StepFailed`: anyone with the ID of the job can read it. A code with other characters than small letters, digits and dashes is not shown. `test/server/jobs.test.ts` holds this.

## Database

1. Write each store method as one atomic step. Do not put a transaction or a SQL type in a contract.
2. Add a store change to every adapter, and cover it in `test/contracts`.
3. Never edit or delete a migration that is on the base branch. A new file takes the next free number, and must not break the release that still runs during the deploy. `check:migrations` accepts only what is on its list of safe statements, such as a new table, or a new column that may be null or has a constant default. For anything else that is safe, put `-- allow: <reason>` on the line directly above it: it covers that one statement, and only one that does one thing. A constraint with `NOT VALID` still holds for new rows, so the running release must already fit it (review only).
4. Give a new table a `tenant_id`, `owner_id` or `user_id` column, or say why not in its comment.
5. Write the `audit_events` row in the same step as the change, and only when the change took effect. Put `agentClientId` of the `TenantScope` in its `agent_client_id`: `test/contracts/tenants-software.ts` holds this for tenants and members. For an action with `once`, save its key in that row, so that a second run finds it. `test/contracts/tenants-api.ts` holds this for tenants and members.
6. Let the database refuse a state that must not exist, with a constraint, a trigger or a missing right (review only).
7. A release is ready only when its newest migration ran and its settings are whole. Put the rule for a new setting in `app/settings-rules.ts`, which `deploy:check` shares. `test/server/sign-in-off.test.ts` holds this for the settings of today.
8. Give a call to another service `c.var.signal`, so the request deadline ends it (review only).

<!-- only: postgres -->

On Postgres:

1. Run a step with `oneStep`. For a tenant table, read in `inTenant` and change in `writeInTenant`, which checks the role again. Postgres refuses a write in `inTenant`. Do not rely on session state: the pool shares connections between requests. Never open one of them inside another transaction. They refuse that.
2. Give a table with a `tenant_id` a forced policy on `app.tenant_id`. `test/server/postgres-tenants.test.ts` holds this. Read what a user has in all their tenants with `asUser`, and open it with a policy that holds only while no tenant is set.
3. Do not wait for the network or a user inside a transaction.
4. All migration files run in one transaction, so do not write `BEGIN`, `COMMIT` or `CONCURRENTLY`. `check:migrations` and `migrate` hold this.
5. Use no SQL that needs Postgres 16 or newer.
6. Give a new column `timestamptz`, `text`, an identity, or money as an integer in the smallest unit of its currency. `check:migrations` refuses `timestamp`, `timetz`, `char`, `varchar`, `serial` and `money`, and names what to use.
7. Give each foreign key an index that starts with its columns, because Postgres makes none. `test/server/postgres-schema.test.ts` holds this.
8. Say what null means in a unique index on a column that may be null: `NULLS NOT DISTINCT`, `WHERE <column> IS NOT NULL`, or `COMMENT ON INDEX <name> IS 'Many nulls: <reason>'`. `test/server/postgres-schema.test.ts` holds this.

<!-- end -->

<!-- only: d1 -->

On D1, write a step as one `batch`. It is the only transaction that D1 has. The commands of a person go over REST, where nothing promises one, so they take a `D1OneByOne`, and each of their statements must be safe alone. `test/server/d1-one-by-one.test.ts` and `test/server/d1-operator.test.ts` hold this. Never write `OR REPLACE`: it removes a row and no trigger sees it. `test/contracts/identity-store.ts` holds this for the identities. Name the tenant in every statement on a tenant table, because nothing else keeps tenants apart. In a change, check the role of the caller again, against `allowed` of the action. `test/server/d1-tenants.test.ts` holds both.

<!-- end -->

## Client

1. The client may import server code with `import type` only. Do not import `effect`, `jose` or Cloudflare modules in `src/client`.
2. Call the API with the typed client in `src/client/api.ts`. Put each resource's `queryOptions` in `src/client/queries.ts`.
3. Pass an explicit status to every `c.json` call on the server. Without it, the client cannot narrow the response type.
4. Use React 19 form actions. Do not read the submit event.
5. Write styles with StyleX and the tokens in `styles/tokens.stylex.ts`. Do not add inline styles or new CSS files.
6. Export only components from `.tsx` files.
7. Do not write `useMemo` or `useCallback` for speed. The React Compiler does this.
8. Add a component in `client/ui/`: Base UI (`@base-ui/react`) for behavior, StyleX through `className` for looks. `Button` is the example. Pages import from `client/ui/`, never from Base UI. Lint holds this.
9. Before you use Base UI's Select, ScrollArea or PasswordField, wrap the app in `<CSPProvider disableStyleElements>`. The CSP blocks their `<style>` tags. Prefer a native `<select>`: Base UI's costs about 55 kB gzip.

## Languages

1. Put every text that a person reads in all files of `messages/`, as `docs/rules/languages.md` says. `check:messages` and `languages/no-literal-text` hold this.
2. Write numbers, money, dates and lists with `useFormat` or `formatFor` (review only).
3. Make a translator for each request, email or page. Do not keep a current language in a module (review only).

## Public pages

1. A page that a search engine or a stranger reads is in `src/site/`, a post is in `content/blog/`, as `docs/rules/public-pages.md` says. The build refuses a page that is not right.
2. Do not make many pages to catch searches (review only).
3. Make a page from data with `pagesAt` and `showPage` from `app/pages.ts`. Take its ID from the query string, as in `/r?id=<id>`, because traces keep the path. Start-up holds this, and `test/server/pages.test.ts` holds the headers.
4. Add the name of an event to `src/site/names.ts`. Types and the server refuse every other name.
5. Import from `src/site/internal/` only inside `src/site/`. Lint holds this.
6. Put what a host has to be told about the built files in `hosting/`. Page code knows no host (review only).

## Comments

Write as few as possible. `docs/rules/comments.md` says when one helps.

1. By default, write no comment. Write one only for a why that the code cannot show, a hazard, a link between two places that must change together, or a required marker (review only).
2. Open an interface file with one plain sentence and a blank line. No other file has a header. Lint holds this.
3. Outside interface files, keep a comment to two lines of text. Lint holds this.
4. Write no section title, no separator line, no JSDoc without a tag, no steps told as a story, and no comment that is only the name on the next line. Lint holds this.
5. Do not name a ticket, a finding or a review. Lint holds this.
6. Do not repeat the code in other words. Follow these rules in `.sql`, `.sh` and `.yml` files too (review only).

## Input and output

1. An action checks its own input. The gate refuses a text with half of a character pair before that, in every field: `test/server/action.test.ts` holds this. Limit a text with `Schema.isMaxCodePoints`, which counts as the published schema does. Lint holds this. In a route with no action, decode every body and query with `validJson` or `validQuery` from `app/decode.ts`.
2. Reject unknown fields. Do not bind a body directly to a domain object.
3. Return a response DTO with plain fields. Branded types do not survive JSON.
4. Use parameterized SQL. Do not build SQL, shell commands or HTML from strings.

## Errors

1. Define each error that a client can see as a `Schema.TaggedError` in the domain. The exception is an action's `Refused`: its code differs per action, and the door turns it into a problem body, which has a schema.
2. Map each of these errors to a Problem Details response with `Effect.catchTags`.
3. Answer with a code, never with a sentence. Add a new code to `ProblemCode` and its text to `messages/*.json`. It does not compile without the text.
4. Let all other failures become defects. The client gets a generic 500. The log gets the detail.

## Authorization and sessions

1. Load the object first. Then check access. Then act.
2. Return 404 when the caller may not see an object.
3. Take the user from the verified principal. Do not take it from the request. A principal has no roles.
4. Do not store a session token. Store its hash.
5. Every unsafe request with a session cookie must pass `isSameOriginRequest`. It must also name the user of its page, in `x-page-user` or in the hidden field `page-user` of a form: `client/page-user.ts` gives both. A read that names another user is refused too, so an old page never shows the new user. `test/server/session-changed.test.ts` holds this.
6. Every redirect target from a request must pass `safeReturnTo`.
7. A user ID is made by the app. Turn an identity of a provider into one only with `userOf` from `app/user-of.ts`, and never save or show a `sub` elsewhere. `test/server/own-user-ids.test.ts` holds this for the browser and for tokens.
8. Only the issuer and the `sub` together name a person. Never find or tie a user by an email. `test/contracts/provider-switch.ts` holds this.
9. What differs between sign-in providers is a field of `SignInProvider` with its rule in `app/settings-rules.ts`, never code for one provider (review only). `test/contracts/sign-in.ts` runs for each record of `SIGN_IN`.
10. A token is software, whoever owns it. `agent` of a `User` is null only for a browser session. Take the client and the scopes from the verified token with `agentOf` in `app/agent.ts`, before `userOf`, and never from a header. `test/server/agent-identity.test.ts` holds this.
11. The gate checks the client and the scope one time, before the tenant. Do not check a scope in a route. A call takes `write` unless its door says that it only reads, and always for an action with one of the five marks. `test/server/action-scope.test.ts` holds this.
12. A limit counts each client of a user apart from the person. `test/server/agent-limits.test.ts` holds this.

## Telemetry

1. Add fields to the wide event with `c.var.event.set`. Do not add a second log line for a request.
2. Do not put secrets, tokens, emails or names in the wide event. Use IDs. Send route patterns, not URLs. The ID of a client can be a URL, so only its hash goes there, in the field `agent_client`. Make it with `clientHash` from `app/agent.ts`. `test/contracts/tracing.ts` holds this.
3. Make a span with `Effect.withSpan`, on any host. Give it a fixed name of at most 64 bytes. Start-up holds the length for the name of an action. For any other span: (review only).
4. Never put input, output, SQL values, an email, a name, a token or a URL on a span. `test/contracts/tracing.ts` holds this for the gate and the stores. For a span of your own: (review only).
5. Use no tracing of a host in `src/`. The entry of the host hands over its `HostTracing`. Lint holds this for the import.
6. A new host needs its own `HostTracing` (review only). A host that fails never breaks a request: `test/server/tracing-faults.test.ts` holds this.
7. `trace_id` on the wide event is the browser's. The host's own ID is `host_trace_id`. The tracing tests of the host hold this.

<!-- only: cloudflare -->

On Cloudflare, only `foundation/cloudflare-tracing.ts` uses the platform's tracing. Do not use `ctx.tracing` (review only).

<!-- end -->

## The API for people and agents

- `GET /api/openapi.json` is the contract, made from the routes. `GET /api/actions.md` is the short list of the actions and of every code.
- `POST /mcp` gives the same actions as tools, over the Model Context Protocol. `docs/agents.md` says how.
- `node apps/app/scripts/cli.ts list`, `describe <action>` and `call <action> [--key]` read only the OpenAPI document. A token and a key come from `API_TOKEN` and `API_IDEMPOTENCY_KEY`, never from an argument.
- Only `src/client/api.ts`, `telemetry.ts` and the site's counter may call the network from the browser. The lint refuses a raw `fetch` anywhere else in `src/client` and `src/site`.

## Tests

1. Do not mock modules. Replace services with Effect layers.
2. For a security control, add a test that fails when the control is removed.
3. Write UI tests with `test/client/harness.tsx`.

## Dependencies

1. Add a version only in the `catalog` in `pnpm-workspace.yaml`.
2. Do not lower `minimumReleaseAge`. If a package is too new, use the previous release.
3. Do not approve packages that want to install agent skills.

<!-- only: template -->

## Starting a project from this template

1. Ask the person for the app name and where it runs: on Cloudflare or on their own server. For Cloudflare, ask for the database (Postgres or D1) and, for Postgres, its host: PlanetScale, Supabase, Neon, another one, or decide later. Their own server runs Postgres.
2. In a clone of the template, run one of these. It writes the project to `../<name>`, or to the folder after `--to`, and never changes the clone. Add `--dry-run` to see only what it would write.
   - `node scripts/init.ts <name> --on cloudflare --db postgres --host <host> --yes`
   - `node scripts/init.ts <name> --on cloudflare --db d1 --yes`
   - `node scripts/init.ts <name> --on own-server --yes`
3. In the new folder, run the next steps that it prints. The folder is a Git repo with no commit yet.
4. Follow `docs/deploy.md`. Stop and ask for a yes before each step that costs money or needs an account.

To change the template itself, keep what belongs to one database or one host in a folder or file with its name, such as `database/d1/`, `hosting/own-server/` or `d1.test.ts`. What an own server needs at the root of a project is in `own-server/`, and the script moves it there. In a shared file, put it between two comments, `only: <part>` and `end`, each on a line of its own. The parts are `postgres`, `d1`, `cloudflare`, `own-server` and `template`, which no project gets. A block can name two parts, with a comma between them. It stays only in a project that has both. The script stops at a marker that it cannot read. List the packages of a database in its `adapter.json`, and of a host in its `host.json`. `apps/app/test/lint/init.test.ts` holds this, and `node scripts/init/check-copy.ts --on own-server` runs the full check in a new project.

<!-- end -->
