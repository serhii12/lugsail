# First deploy

Do the steps in order. The pipeline deploys nothing until step 7. `vp run deploy:check` says what is still missing. The pipeline and a person deploy with the same command, `vp run deploy`, which checks all of it again before it changes anything.

`docs/database.md` helps you choose and set up the database. Before you tell people about the app, go through `docs/launch.md`.

There is one environment, production. The local modes sign anyone in, so `cf deploy` refuses them.

Run the `vp exec cf` commands in `apps/app`, after `vp exec cf auth login`. Values such as `<domain>` are yours to fill in.

| Step                  | Who                                                   |
| --------------------- | ----------------------------------------------------- |
| 1. Database           | A person makes it, and puts its ID in Git             |
| 2. Sign-in provider   | A person registers the app. An agent edits            |
| 3. Domain and names   | A person confirms that the hostname is free           |
| 4. API token          | A person                                              |
| 5. GitHub environment | An agent, with permission. A person types the secrets |
| 6. Check              | An agent                                              |
| 7. Turn on deploys    | A person decides                                      |
| 8. Watch              | An agent                                              |

## 1. Database

<!-- only: postgres -->

### Postgres and its two roles

Create a Postgres 15 or newer database. Then run this in `psql`, connected to it as its admin:

```sql
CREATE ROLE lugsail_owner LOGIN;
CREATE ROLE lugsail_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
GRANT CREATE ON SCHEMA public TO lugsail_owner;
\password lugsail_owner
\password lugsail_app
```

Create both roles with this SQL, not in the console of the host. A role from the console can get more rights: on Neon it joins `neon_superuser`, which skips row-level security. `deploy:check` refuses such a role.

The owner role runs migrations. The Worker connects as `lugsail_app`, which owns nothing. Never give the Worker the admin role: on some hosts it skips row-level security.

The pipeline connects as the owner role, with this string in `DATABASE_OWNER_URL`:

```
postgresql://lugsail_owner:<password>@<host>:5432/<database>?sslmode=verify-full
```

- Keep `sslmode=verify-full`. Without it, the driver sends the session unencrypted. `deploy:check` and `migrate` refuse any other mode.
- In the password, write `%` as `%25`, `@` as `%40`, `/` as `%2F`, `#` as `%23`, `?` as `%3F`, `:` as `%3A` and a space as `%20`.
- If the host signs its certificate with its own authority, download that root certificate and set `NODE_EXTRA_CA_CERTS` to its path. The deploy job then needs the file and the variable too.

Which address goes where depends on the host:

- **Any other host:** the direct address and the plain role names, in both places. Never a pooler: Hyperdrive is one.
- **[PlanetScale](https://planetscale.com/docs/postgres/connecting/roles):** the same host with port 5432 in both places. The users are `lugsail_owner.<branch-id>` and `lugsail_app.<branch-id>`.
- **[Supabase](https://supabase.com/docs/guides/database/connecting-to-postgres), `DATABASE_OWNER_URL`:** the shared pooler in session mode, `<pooler-host>:5432`, with the user `lugsail_owner.<project-ref>`. Copy the host from the Connect dialog. GitHub's runners [cannot reach](https://supabase.com/docs/guides/troubleshooting/supabase--your-network-ipv4-and-ipv6-compatibility-cHe3BP) the direct address without the paid IPv4 add-on.
- **[Supabase](https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/postgres-database-providers/supabase/), Hyperdrive:** the direct address, `db.<project-ref>.supabase.co:5432`, with the user `lugsail_app`.

`deploy:check` refuses any other pair, because it would check one database and serve another.

### Hyperdrive, with caching off

Nothing to do yet for most hosts: a command makes the config at the end of step 4. In `database/postgres/cloudflare/binding.ts`, set `placement` to the region of the database.

Caching is on by default and serves reads up to a minute old, sessions included. So the command turns it off in the same call that makes the config.

#### A root certificate of your own

Hyperdrive always encrypts, and by default it [checks the certificate](https://developers.cloudflare.com/hyperdrive/configuration/tls-ssl-certificates-for-hyperdrive/) of the database against the public authorities. Skip this if a public authority signed it, as at PlanetScale and Neon.

Supabase signs its own. For Supabase, and any other host that does this, give Cloudflare the root certificate first, and turn it on for Hyperdrive:

```sh
vp exec cf ssl mtls-certificates create --ca --certificates:file <file>.pem --name <name>
vp exec cf hyperdrive mtls bind --mtls-certificate-id <certificate-id> --enabled
```

The first command prints the `id` that the second one needs. The file must hold one certificate. With an API token, the first needs `Account SSL and Certificates Write`, and the second `Hyperdrive Write` and `Account SSL and Certificates Read`. The certificate then takes a moment to go out. Then set `HYPERDRIVE_CA_CERTIFICATE_ID` to that ID in the shell where you run `vp run deploy`.

#### By hand

When you want another name, or the command does not work. Take the host and the user from the list above. The database is the one in `DATABASE_OWNER_URL`. Write this to a file outside the repo that only you can read, and delete it afterwards:

```json
{
  "name": "<name>",
  "caching": { "disabled": true },
  "origin": {
    "scheme": "postgres",
    "host": "<host>",
    "port": 5432,
    "database": "<database>",
    "user": "<app-user>",
    "password": "<password>"
  }
}
```

With a root certificate of your own, add `"mtls": { "ca_certificate_id": "<certificate-id>", "sslmode": "verify-full" }`.

```sh
vp exec cf hyperdrive create --body:file <file>
```

Put the ID that it prints in `database/postgres/cloudflare/made.json`, and commit it.

<!-- end -->

<!-- only: d1 -->

### D1

Nothing to do yet: a command makes the database at the end of step 4.

**By hand,** when you want to choose where the data is, or the name:

```sh
vp exec cf d1 create --name <name>
```

Put the `uuid` that it prints in `database/d1/cloudflare/made.json`, and commit it. Without a flag, D1 picks a place close to whoever runs the command, and `vp run deploy` does the same. Add [one of these](https://developers.cloudflare.com/d1/configuration/data-location/):

- `--primary-location-hint <hint>` puts it near where most of the writes come from: `wnam`, `enam`, `weur`, `eeur`, `apac` or `oc`. It is a wish, not a promise.
- `--jurisdiction <place>` keeps the database and its data in `eu`, `us` or `fedramp`, such as for a law. D1 then ignores the hint. **You can set it only now**, never on a database that exists. It does not say where the Worker runs.

<!-- end -->

## 2. Sign-in provider

An app with only public actions needs none. Set `SIGN_IN` to `null` in `apps/app/settings.ts` and skip this step: there is then no `/auth` route, no sign-in page and no `AUTH_CLIENT_SECRET`.

Register a web app with a client secret at any OpenID Connect provider:

- Redirect URI: `https://<domain>/auth/callback`
- Flow: authorization code with PKCE
- Client authentication: `client_secret_basic`

In `apps/app/settings.ts`, fill in every field of the entry in `SIGN_IN`. Copy the issuer letter by letter from the provider, with its last slash if it has one: a sign-in fails when one character differs. The audience must differ from the client ID, and the client ID must not be the address of the MCP door, `/mcp` at your domain. If not, a sign-in token would open the API or the door. Leave `registration` at `open`. A second entry is only for a change of provider.

`scopes` has the two names that this provider writes into an access token, for software that may read and software that may write. If no script or agent calls the app, leave them as they are. If one does, read `docs/agents.md`: a token with neither name can do nothing behind sign-in.

To change the provider later, or when a person leaves, read `docs/accounts.md`.

### A check against bots

You need it only when a public action costs money (`costs: true`), and then `deploy:check` refuses a release without it. It stops scripts, so it also stops an agent with no account.

1. In the Cloudflare dashboard, create a Turnstile widget that allows only your hostname.
2. Set `BOT_CHECK` to `true` in `apps/app/settings.ts`, and add the secret key as `TURNSTILE_SECRET_KEY` in step 5.
3. Put the widget on the page, with the name of the action, such as `make_result`, as its `data-action`. Send its token in the `cf-turnstile-response` header, and get a new token for each new idempotency key. Allow `https://challenges.cloudflare.com` for `script-src` and `frame-src` in `hosting/headers.ts`.

A token counts only for the host of `APP_ORIGIN` and for that action. The check is off in the local modes, because Cloudflare's test keys name neither.

### Mail through Resend (optional)

Only for an app that sends mail. `deploy:check` refuses an app that declares a mail while `EMAIL` is `null`.

1. In [Resend](https://resend.com/docs/dashboard/domains/introduction), add a subdomain such as `mail.<your-domain>`, not the domain itself. A problem with mail then does not hurt the main domain. Add the DNS records that it shows. Each subdomain is added on its own.
2. Create an API key with **Sending access** only, for that domain.
3. In `apps/app/settings.ts`, set `from` of `EMAIL` to an address on that subdomain, such as `hello@mail.<your-domain>`. The name in front of it is `app.name` from `messages/en.json`.
4. Set `replyTo` to an inbox that a person reads, such as `SUPPORT_EMAIL`, or to `null`. With `null`, an answer goes to `from`, where nobody may read it.
5. Add the key as `RESEND_API_KEY` in step 5 below.

The free plan sends 100 mails a day and 3,000 a month. At the limit of the day Resend refuses, and the app tries again after midnight UTC. A mail whose first try was in the first hour of that day fails with `too-late`, because the wait is longer than the 23 hours that a mail has.

A mail that Resend refuses is tried 8 times in 23 hours. The log line of each try has a `job_code` with the status and the [name of the error](https://resend.com/docs/api-reference/errors). If you fix one of these in that time, the mail still goes out:

- `mail-401-...`, `mail-403-restricted-api-key` or `mail-403-suspended-api-key`: the key is wrong or was turned off.
- `mail-403-validation-error`: Resend did not verify the domain of `from`.
- `mail-403` with no name: the request was blocked before Resend read the key.
- `mail-200`: Resend said yes with no ID, so nothing proves that it took the mail. The app sends it again with the same key.

### Payments through Stripe (optional)

Only for an app with an action that has a price. `deploy:check` refuses a price while `PAYMENTS` is `null`, and `PAYMENTS` when nothing has a price. The price is in the code of the action, so a new price is a deploy.

1. In `apps/app/settings.ts`, set `PAYMENTS` to `{}`. Payments also need the check against bots and mail, above.
2. In the Stripe Dashboard, create a [secret key with custom permissions](https://docs.stripe.com/keys/restricted-api-keys), and give it only these: Checkout Sessions **Write**, PaymentIntents **Read**, Charges **Read** (this one lists the refunds), Disputes **Read**. It starts with `rk_live_`. `deploy:check` refuses a key that starts with `sk_live_`, because that one can move money.
3. Under [Webhooks](https://docs.stripe.com/webhooks), add an endpoint in this account with the address `https://<domain>/api/stripe/webhook`. Take snapshot events, not thin ones, and exactly these:
   - `checkout.session.completed`
   - `checkout.session.async_payment_succeeded`
   - `checkout.session.async_payment_failed`
   - `checkout.session.expired`
   - `refund.created`
   - `refund.updated`
   - `refund.failed`
   - `charge.dispute.created`
   - `charge.dispute.updated`
   - `charge.dispute.closed`
4. Add the key as `STRIPE_SECRET_KEY` and the signing secret of the endpoint, which starts with `whsec_`, as `STRIPE_WEBHOOK_SECRET` in step 5 below.
5. Choose the payment methods in the Dashboard. The app also waits for one that takes days, such as a bank debit.
6. Turn on [email receipts](https://docs.stripe.com/receipts) for successful payments and refunds in the Dashboard. The app sends none and makes no invoice.

What the owner does in Stripe, and what the app does then:

- **A full refund** closes the order, and the buyer can no longer open what they bought. A job that still makes it waits. A partial refund changes nothing.
- **A dispute** closes the order until it is won. An inquiry (`warning_...`) does not. When the dispute is won, a job that waited goes on.
- **A second payment for one order** has `job_note: "second-payment"` in the log, and the event `order.second_payment` in `order_events` with the payment. Refund it in the Dashboard. The key of the app has no right to.

A buyer who lost the page asks for the links again: `POST /api/public/orders/links` with `{"email": "..."}` and a new `idempotency-key`. The answer is always the same. The links go to the address that was used at Checkout, as it was typed there, at most one mail a day. A public page that offers this needs the check against bots.

If no webhook arrives, the page after Checkout and a job that runs every hour ask Stripe too. The job looks at open orders older than 10 minutes, and at the refunds and disputes that were made in the last three days. It does not see an older one that changes later, such as a dispute that is won after a month, so that needs the webhook. Nor does it see a refund that waits for more than three days and then goes through. If the webhook of one of these was missed, run `sync-order`, as `docs/operations.md` says under "Ask Stripe about one order again".

Locally, no real Stripe is asked. See the shop at http://localhost:5173/__e2e/shop. To try it against a [sandbox](https://docs.stripe.com/sandboxes), create a key with the same rights there. When Stripe answers 403, the key misses a right. The error of Stripe usually names it, and `error_name` in the log line says which part it was, such as `StripeRefused/403/refunds`. Such a key is for tests, so it starts with rk_test in place of rk_live. Run the [Stripe CLI](https://docs.stripe.com/cli/listen) in one terminal, and start the app in another with the signing secret that the CLI prints:

```sh
stripe listen --all-snapshot --forward-to localhost:5173/api/stripe/webhook
STRIPE_SANDBOX_KEY=<key> STRIPE_SANDBOX_WEBHOOK_SECRET=<secret> vp run dev
```

Do this once before the first sale. The tests use a fake Stripe, so only this shows that a real signature is accepted.

### Jobs

Jobs run on a cron trigger, every minute or every hour, as `JOB_SCHEDULE` in `apps/app/settings.ts` says. They need the Workers Paid plan: the free plan gives a run 10 ms of CPU time and 50 calls, and Cloudflare refuses a Worker that sets a CPU limit, as this one does. So change the plan of the account before the first deploy.

`deploy:check` refuses an account with no Workers Paid plan, before the migrations run. For that, the token needs Billing Read, which the one of step 4 does not have at the start. Without it, or for a Workers plan with a name that it does not know, the check prints "Not checked", and a person has to look. When Cloudflare is down or busy, the check stops the deploy. Then run it again later.

Cloudflare can take 15 minutes to start a new cron trigger after the first deploy.

### Traces and logs in another tool (optional)

Cloudflare keeps the logs of every request, and the traces of one in ten. `TRACE_SAMPLE_RATE` in `apps/app/settings.ts` changes that. It can also send a copy to any tool that takes OpenTelemetry, such as Datadog, Grafana Cloud, Honeycomb, Sentry, Axiom or New Relic.

1. In the Cloudflare dashboard, under **Observability > Destinations**, add one destination for traces and one for logs. [Cloudflare's list](https://developers.cloudflare.com/observability/export/opentelemetry/) has the address for each tool. The keys of the tool stay in the dashboard.
2. In `apps/app/settings.ts`, put their names in `TELEMETRY_EXPORT`, such as `{ traces: ["my-traces"], logs: ["my-logs"] }`. Leave `null` where the tool takes only one of the two. More than one name sends a copy to each.
3. After the deploy, the same dashboard page shows when each destination last got data.

To change tools, change the destination or the name. To keep no copy at Cloudflare, set `persist` to `false` in `cloudflare.config.ts`. The deploy check refuses that when there is no destination.

A log line has the ID of its trace in `host_trace_id`. It leads to a trace only when that one was kept. Cloudflare's own spans hold the path of each request and the address of each outside call. `redactQueryString` takes out the query, so never put a secret in a path.

## 3. Domain and names

The domain's zone must be active in the same Cloudflare account.

Choose a hostname that nothing uses. **A deploy takes the hostname over without asking.** Look at its DNS records in the dashboard first: there must be none, and no wildcard record that covers it.

In `cloudflare.config.ts`, under `production`, set `name` and `domains`. In `apps/app/settings.ts`, set `PRODUCTION_ORIGIN` to `https://` and the domain. The first deploy creates the DNS record and the certificate.

`deploy:check` refuses a hostname that belongs to another Worker, or that already has a DNS record. When its token cannot tell, it prints "Not checked", and only this step protects you. `vp run deploy` then names the hostname in its question. When Cloudflare is down or busy, the check stops the deploy. Then run it again later.

## 4. API token

The deploy job needs a token for your Cloudflare account. `vp run deploy:token` makes it, puts it in the environment on GitHub and never shows it. The token has no end date, and only these rights:

- `Workers Scripts Write`, on the account. It uploads the Worker and its files.
- `Workers Routes Write`, on the one zone. It attaches the domain.

<!-- only: postgres -->

- `Hyperdrive Read`, on the account. `deploy:check` reads the address, the role and the caching.

<!-- end -->

<!-- only: d1 -->

- `D1 Write`, on the account. Read is not enough, because the deploy applies the migrations.

<!-- end -->

The command runs in step 5, because the environment has to be there first. It asks Cloudflare with a second token, which only you hold. Make that one now:

1. In the Cloudflare dashboard, under [**Manage account > Settings > Access management > Account API tokens**](https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/), create a token with `Account API Tokens Write` on the account and `Zone Read` on the one zone. The dashboard writes `Edit` in place of `Write`. Let it end after a day or a few.
2. **Never give it to the pipeline.** It can make a token with any right. Delete it when the command is done.

**By hand,** if the command does not work, or for a command on your own machine, such as `vp run deploy:check`: create an account API token in the same place, with the rights of the first list. For your own machine, make one of its own and delete it after.

Two more rights are optional. The command leaves them out. Without them, `deploy:check` prints "Not checked", and a person has to look:

- `Billing Read`, on the account. It shows the plan. It also lets the token read [the billing profile and the invoices](https://developers.cloudflare.com/fundamentals/api/reference/permissions/), so leave it out if you do not want that in the pipeline.
- `Zone Read`, on the one zone. Before the first deploy, it shows whether plain `http://` goes to `https://`. After that, the Workers right is enough.

**Keep the Workers right as it is after the first deploy.** Do not narrow it to one Worker. The next deploy would break: a right on one Worker cannot [upload the files of the build](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/assets/subresources/upload/methods/create/), and [does not work for custom domains yet](https://developers.cloudflare.com/workers/authorization/workers/#limitations). Cloudflare has newer roles for Workers too. Of those, the deploy needs `Admin` on all Workers.

<!-- only: postgres -->

### Make the Hyperdrive config

Skip this if you made it by hand. Do it before step 5, because after that only a pull request can change `main`.

1. Commit the settings of steps 2 and 3. The command wants no uncommitted change.
2. Set `CLOUDFLARE_API_TOKEN` to a token that you made by hand, as above, but with `Hyperdrive Write` in place of `Hyperdrive Read`. Only this one run needs it. The token of the pipeline keeps `Hyperdrive Read`.
3. Set `CLOUDFLARE_ACCOUNT_ID`, `DATABASE_OWNER_URL` and the secrets of your settings, such as `AUTH_CLIENT_SECRET`, as environment variables. For a host that signs its own certificate, set `HYPERDRIVE_CA_CERTIFICATE_ID` too, as step 1 says.
4. Run `vp run deploy`. It takes the address from `DATABASE_OWNER_URL` and shows the host, the port, the database and the user. Type `yes`, and then the password of `lugsail_app`, which does not show. Cloudflare tries the connection before it makes the config.
5. It gives the config the name of the Worker, writes the ID to `database/postgres/cloudflare/made.json` and ends with exit code 1. It deploys nothing.
6. Commit `made.json` and push. Delete the token.

Only a person can make it: `--yes` does not answer this question, and the pipeline never makes one. When the account has a config with that name already, also after a run that broke off, the command stops and prints its ID. If it is the config of this app, put the ID in `made.json`.

<!-- end -->

<!-- only: d1 -->

### Make the D1 database

Skip this if you made it by hand. Do it before step 5, because after that only a pull request can change `main`.

1. Commit the settings of steps 2 and 3. The command wants no uncommitted change.
2. Set `CLOUDFLARE_API_TOKEN` to a token that you made by hand, as above. Set `CLOUDFLARE_ACCOUNT_ID` and the secrets of your settings, such as `AUTH_CLIENT_SECRET`, as environment variables.
3. Run `vp run deploy` and type `yes`. It makes the database with the name of the Worker, writes the ID to `database/d1/cloudflare/made.json` and ends with exit code 1. It deploys nothing.
4. Commit `made.json` and push. The migrations and the Worker both use that ID.

Only a person can make it: `--yes` does not answer this question, and the pipeline never makes one. When the account has a database with that name already, also after a run that broke off, the command stops and prints its ID. If it is the database of this app, put the ID in `made.json`.

<!-- end -->

## 5. GitHub environment

You need `gh` 2.25.0 or later, logged in as an admin of the repo, or with a token in `GH_TOKEN`. Both commands here use the GitHub repo of the Git remote `origin`. First set up the repo:

```sh
vp run deploy:github
```

It shows what will change, asks for a typed `yes` and reads all of it back: the ruleset for `main` from `.github/rulesets/main.json`, the environment `production` for `main` alone, secret scanning with push protection, Dependabot alerts, a `GITHUB_TOKEN` that only reads, and actions pinned to a full commit SHA. It changes nothing when you are not an admin, when the default branch is not `main`, or on a private repo on GitHub Free.

After this, only a pull request that is up to date and passes every check can change `main`. If the command fails, stop here: without these rules, a workflow on any branch can read the secrets. Add a required reviewer if a person must approve each deploy. The command keeps the ones that you add.

Then make the token of the deploy job. In your shell, set `CLOUDFLARE_API_TOKEN` to the token that you made for this in step 4, and `CLOUDFLARE_ACCOUNT_ID` to [the ID of the account](https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/). Then run:

```sh
vp run deploy:token
```

It shows what it will make and asks for a typed `yes`. Then it sets `CLOUDFLARE_ACCOUNT_ID` in the environment on GitHub, makes the token, and sets `CLOUDFLARE_API_TOKEN` there. When it cannot set the token, it deletes the new one again. When a run broke off, run it again: it also deletes the tokens that earlier runs left.

With a token made by hand, set the two yourself:

```sh
gh variable set CLOUDFLARE_ACCOUNT_ID --env production --body <account-id>
gh secret set CLOUDFLARE_API_TOKEN --env production
```

Then add the other values. Each `gh secret set` asks for the value, so it stays out of the shell history:

```sh
gh secret set AUTH_CLIENT_SECRET --env production
```

Leave out `AUTH_CLIENT_SECRET` when sign-in is off. Add `RESEND_API_KEY` in the same way when `EMAIL` is set, and `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` when `PAYMENTS` is.

<!-- only: postgres -->

Add the connection string of step 1 too:

```sh
gh secret set DATABASE_OWNER_URL --env production
```

<!-- end -->

The deploy job sends the secrets that `cloudflare.config.ts` declares with each version. For a new secret, declare it in `cloudflare.config.ts` and add it to the deploy job in `.github/workflows/ci.yml`. A test fails when the two differ.

## 6. Check

```sh
vp run deploy:check
```

It needs the values of step 5 as environment variables. With none set, it still lists every setting that needs work.

## 7. Turn on deploys

`DEPLOY_ENABLED` is a variable of the repo, not of the environment. GitHub reads it before the environment opens.

```sh
gh variable set DEPLOY_ENABLED --body true
```

The next push to `main` deploys, once `checks-passed` is green. To stop deploys, set it to `false`.

The `deploy` job runs `vp run deploy`, the same command as a person. It checks, builds, migrates, uploads and waits for the new version, in this order, and stops at the first that fails. In the pipeline it asks nothing. It never makes a database or anything else that costs money: when one is missing, the job fails and says what a person has to do.

### From your own machine

While `DEPLOY_ENABLED` is not `true`, a person can deploy the commit that is checked out:

```sh
vp run deploy
```

It needs the values of step 5 as environment variables, and no uncommitted change. It does the same as in the pipeline, and asks you after the check. It stops when a file or the commit changes after it asked. `apps/app/hosting/deploy.ts` says what each answer means.

When the deploy step fails, it still says which version answers. That version being ready does not mean that all is well: the cron or the domain can have failed after it went live. The last error of `cf` names the step. Repair it, then run the command again.

<!-- only: postgres -->

With no ID in `made.json`, it asks to make the Hyperdrive config and stops there, as step 4 says.

<!-- end -->

<!-- only: d1 -->

With no ID in `made.json`, it asks to make the database and stops there, as step 4 says.

<!-- end -->

Do not use it while the pipeline deploys. Nothing stops two deploys at once.

### Rules at the edge (optional)

Cloudflare can stop a request before it reaches the Worker. The repo holds rules for that, and no deploy puts them on your zone. A person does it, once and after each change of the rules:

| Rule                    | What it does                                                                            | At the start |
| ----------------------- | --------------------------------------------------------------------------------------- | ------------ |
| `edge_scanners`         | Blocks paths that scanners try, such as `/.env` and `/wp-login.php`                     | On           |
| `edge_empty_user_agent` | A call with no User-Agent has to solve a challenge                                      | On           |
| `edge_machines`         | Turns Browser Integrity Check off for `/api/`, `/mcp`, `/webhooks/` and `/.well-known/` | On           |
| `edge_countries`        | Visitors from the countries in `challengeCountries` have to solve a challenge once      | Off          |
| `edge_networks`         | The same for the networks in `challengeNetworks`                                        | Off          |

**Why `edge_machines`:** [Browser Integrity Check](https://developers.cloudflare.com/waf/tools/browser-integrity-check/) is on for every new zone, and refuses calls with no User-Agent or an odd one. The rule is for every caller that is not a browser, such as a script of yours, a webhook or an agent. A person in a browser passes the check anyway.

**What gets a challenge.** Only a browser can solve one. No rule here challenges a call to `/api/`, `/mcp` or `/webhooks/`. Every other address can be challenged, also `/up`, `/version.json` and `/auth/`. So a tool that asks one of those must send a User-Agent. A bot that Cloudflare [knows as a good one](https://developers.cloudflare.com/ruleset-engine/rules-language/fields/reference/cf.client.bot/), such as a search engine, passes the rules for countries and networks.

**What it saves.** An unknown address is a static 404, which costs nothing. The block saves calls of the Worker only under `/api/` and `/auth/`. Elsewhere it keeps scanners away from your pages, and that is all.

**Choose the command or the dashboard, not both.** The command does not know a rule that you pasted, and adds a second one.

With the command:

1. Create an API token for yourself, with Zone WAF Write and Zone Read, on the one zone. Never give it to the pipeline. Delete it when you are done.
2. Set `CLOUDFLARE_EDGE_TOKEN` to it, and `CLOUDFLARE_ZONE_ID` to [the ID of the zone](https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/), in your shell.
3. Run `vp run edge`. It shows what differs and changes nothing.
4. Run `vp run edge --put`. It writes one rule at a time and looks at the zone after each. It never changes a rule that you made yourself. When it stops, run it again: it does only what is left.

In the dashboard:

1. Run `vp run edge --print`. It needs no token, and prints the name, the action and the expression of each rule.
2. Make [a custom rule](https://developers.cloudflare.com/waf/custom-rules/create-dashboard/) for each one, and paste the expression in the expression editor.

**Free has room for [five custom rules](https://developers.cloudflare.com/waf/custom-rules/).** The limit is for all rules of the zone, also the ones that are off. So a rule whose setting is off is removed, not turned off. That makes room for the rules of one app on each Free zone: three at the start, with two left for you, or all five with both settings on.

**More than one app on a zone.** Each rule counts only for the hostnames of its app, and its `ref` on the zone ends with the name of the app, such as `edge_scanners_harbor`. The command changes only rules with the name of this app. So give each app a name of its own in `cloudflare.config.ts`. If you change that name later, remove the rules with the old name by hand: for the command they are now rules of a person.

**The two settings** are in `EDGE` in `apps/app/settings.ts`. An empty list means no rule. Think twice before you fill one:

- They stop agents, uptime checks and previews of shared pages from there, not only bad bots. The API and the MCP door stay open.
- The rule for countries has only one exception in `/.well-known/`: the page that tells an agent where to sign in. Cloudflare's own checks for a certificate [still pass](https://developers.cloudflare.com/waf/troubleshooting/faq/). Any other file there gets a challenge.
- The rule for networks hits hosting companies, and with them people on a VPN. The repo keeps no list, because it would age. Look first at which networks really come, in [Security Analytics](https://developers.cloudflare.com/waf/analytics/security-analytics/) of your zone. Public lists exist too, such as [bad-asn-list](https://github.com/brianhama/bad-asn-list).

**When you add a page or a route,** `test/server/cloudflare-edge-rules.test.ts` asks the rules about its address. If it says `blocked`, cut the word that hits it out of `apps/app/hosting/cloudflare/edge/internal/rules.ts`, and put the rules on the zone again before you deploy. A visitor who is blocked never reaches the app, so its log shows nothing: look in Security Events of the zone.

A file in the `public` folder of the app whose name matches the scanner list, such as a `.zip` to download, is blocked too, and `test/server/cloudflare-production-build.test.ts` names it.

## 8. Watch the deploy

The command ends with `deploy:verify`. It waits up to five minutes until all of these are right:

1. `/api/health/ready` answers with the new commit.
2. `/` answers 200 with HTML that is not empty.
3. The first stylesheet that `/` links from its own address answers 200 with CSS that is not empty.

If one stays wrong, it fails and says why, for example `wrong version`, `bad certificate` or `/ gave HTTP 500`.

It asks from where it runs: a runner of GitHub, which can be in any country, or your own machine. It names itself in its User-Agent. A rule that challenges a country or a network, such as `EDGE` in `apps/app/settings.ts`, can challenge it too, and a script cannot solve that. Then `/` or the stylesheet counts as not checked: the deploy does not fail, the log has a warning, and you look at the page in a browser. A challenge at `/api/health/ready` and any block do fail the deploy.

**The record.** `deploy:verify` saves each request with its time, status and content type, and the verdict. It saves no secret and no cookie. GitHub keeps the file for 14 days, also after a failure: on the page of the run, under **Artifacts**, as `deploy-verify-1`. A second try of the run has `-2`. On your own machine it is in `apps/app`, and Git ignores it.

- There is no file when the deploy stopped before the upload, because nothing new was there to ask. The log of the job says why it stopped.
- `ready` in the file is only about these three answers. What the edge challenged is in the list `notChecked`. When the upload, the domain or the cron failed, the job fails all the same.

`HTTP 503` means that the app answers, but is not ready. The answer never says why, because anyone can read it. Each instance keeps its last answer, `ready` for at most five seconds and `not ready` for at most one. The log line of the request does:

- `database`: `schema-behind` when the newest migration of this release did not run on the database that the app uses, `unsafe-role` when its role can do too much, `unreachable` when there is no answer within 3 seconds.
- `settings`: the name of each setting that is empty or wrong. `APP_ORIGIN` must be an `https` origin with nothing after it.

To ask by hand:

```sh
vp run @lugsail/app#deploy:verify <commit>
```

Then sign in once in a browser, if the app has sign-in. No tool here checks the real provider.

# Roll back

An agent may prepare this. A person decides, and starts it.

## On GitHub

The workflow `rollback` uses the token that `vp run deploy:token` put in the environment `production`, so you need no token of your own. Start it on `main`, on the **Actions** tab or with `gh`:

```sh
gh workflow run rollback.yml --ref main -f commit=<commit>
```

Give the full SHA of the commit. It asks nothing more, unless the environment has a required reviewer. The log shows the plan and the result. For a commit that Cloudflare does not have, it changes nothing, and the log lists the ones that you can choose. When it stops because a secret changed, read the point about secrets below. Then add `-f old_secrets=true` if the old value still works.

**One queue.** The workflow and the `deploy` job wait for each other, so they never cross. The queue does not cover a rollback from your own machine or the dashboard. Before one of those, look on the **Actions** tab that no deploy runs or waits.

**A deploy from before the rollback stops.** The first step of the `deploy` job looks for a rollback. The job fails, with a link to that rollback, when one is not finished, or ended after the CI run of the deploy was made. A rollback that failed or was cancelled counts too, because it can have changed what is live. When GitHub gives no clear answer, the job fails as well, and you can run it again.

After a rollback, running an old deploy again does not help: it stays blocked. Wait until the rollback is finished, then push a new commit, such as a revert. That one deploys. A commit that you pushed while the rollback still ran is blocked too. If that was the revert, an empty commit after the rollback ends is enough: `git commit --allow-empty`.

This step does not see a rollback from your own machine or the dashboard. After one of those, cancel each deploy that waits on the **Actions** tab, and do not run an old one again.

The workflow runs only from `main`, with the code of `main`. Started on another branch, its job is skipped. The branch rule of the environment `production`, which `vp run deploy:github` sets, is the second guard: it also stops a branch that changes the workflow file. When `cloudflare.config.ts` or `settings.ts` is broken there, it changes nothing. Then roll back from your own machine, with the two flags below.

## From your own machine

For when GitHub is down, or the workflow does not work:

```sh
vp run rollback <commit>
```

It needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as environment variables. `Workers Scripts Write` is enough for the token. It needs no build and none of the app's secrets, and you may have uncommitted changes.

With no commit, it lists the commits that you can roll back to. With one, it shows what is live now, what will be live, and the migrations that the live release has and the older commit does not. When Git cannot tell, it says so. Then it asks for a `yes`. `--yes` skips the question. After it, one version of that commit answers every visitor, and `deploy:verify` checks that. If the check fails, so does the command, and nothing proves which release answers.

**When `cloudflare.config.ts` or `settings.ts` is broken,** the command stops with exit code 2. Give it the two values that it reads there, and it loads neither file:

```sh
vp run rollback <commit> --worker <name> --origin <https://...>
```

- The name is `production.name` in `apps/app/cloudflare.config.ts` of a good commit. The Cloudflare dashboard shows it too, under **Workers & Pages**.
- The origin is `PRODUCTION_ORIGIN` in `apps/app/settings.ts` of a good commit. It is also `origin` in the record that `deploy:verify` saved for the last deploy, as step 8 says. Give only the bare address of the app, with no user, password or path, because `vp` shows the whole command on the screen.

The other way out is a clean checkout of the last good commit: run `pnpm install` and the rollback there.

## After it, and when it refuses

Revert the bad commit on `main`, or the next push deploys it again.

The command and the workflow change nothing when:

- **A pipeline runs the command by itself,** such as after a push. Only a person can say which release is good, so on GitHub it runs only in a workflow that was started by hand.
- **Cloudflare has no version of that commit.** You can go back to [the 100 newest versions](https://developers.cloudflare.com/workers/versions-and-deployments/). Cloudflare deletes a version after 30 days, unless it is live or one of those 100.
- **Something was deployed while it asked.** Run it again, and read the plan again.
- **A secret changed since that version.** A version keeps the secret values of its time, so the old code would run with the old ones. The command names the secrets. If the old values still work, add `--old-secrets`. Cloudflare can then skip its other checks too. If you ended one of them, such as after a leak, do not: fix the code and deploy. The next deploy puts the new values back.
- **Cloudflare refuses for [another reason](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/),** such as a bucket that is gone. The command shows it.

A rollback does not undo:

- **Migrations and data.** The older code runs on the newer schema. That works because migrations only add. To change the schema back, write a new migration.
- **The domain and the provider's settings.** They are outside the version.

<!-- only: postgres -->

- **The Hyperdrive config.** It is outside the version too.

<!-- end -->

## Without the command

The Cloudflare dashboard does the same, with no token: under **Workers & Pages**, select the Worker, then **Deployments**, then the three dots next to the version, then **Rollback**.

**By hand,** if the command does not work. In `apps/app`, list the deployments, newest first, and take the `version_id` of the one before:

```sh
vp exec cf workers deployments list --worker <name>
```

Then put it back:

```sh
vp exec cf workers deployments create --worker <name> --strategy percentage --versions '[{"version_id":"<version-id>","percentage":100}]'
```

When Cloudflare refuses because a secret changed, `--bypass-deployment-checks` skips that check, and it can skip others too. Use it only when the old secret still works. Then check it with `deploy:verify` and the older commit.
