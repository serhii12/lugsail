# First deploy

The app runs as one container on your own server, next to a Postgres that you run there. [Slipway](https://github.com/serhii12/slipway) is the deploy kit: Docker, [Kamal](https://kamal-deploy.org), a shared Postgres and a shared OpenTelemetry collector, with Cloudflare in front. Its README has the steps for the server. This page has what is special about this app.

`docs/database.md` says what the backups give you. Before you tell people about the app, go through `docs/launch.md`.

Nothing deploys until step 5. `vp run deploy:check` says what is still missing in this repo.

| Step                | Who                                                          |
| ------------------- | ------------------------------------------------------------ |
| 1. Server and app   | A person, with Slipway's README                              |
| 2. Secrets          | A person types them                                          |
| 3. Sign-in provider | A person registers the app. An agent edits                   |
| 4. Settings         | An agent                                                     |
| 5. Turn on deploys  | A person decides. The next push to `main` builds and deploys |
| 6. Watch            | An agent                                                     |

## 1. Server and app

Follow "Set up the platform once" and then "Adopt Slipway in a new service" in Slipway's README. Skip the step that copies the template files: they are here already, and fit this app.

- The name of the app in Slipway must be `lugsail`. The migrations give rights to the role `lugsail_app`, and Slipway makes that name from the name of the app.
- Slipway's `app-database.sh` gives the app role all rights on every table, each time that it runs. The next migration run takes back the right to write to `schema_migrations`. So deploy one time after you run it.

## 2. Secrets

Add these to the project of the app in Infisical, with the ones that Slipway asks for:

| Secret               | Value                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------ |
| `DATABASE_CA`        | The certificate of the database, all lines of it                                                 |
| `AUTH_CLIENT_SECRET` | From the sign-in provider. With sign-in off, take it out of `config/deploy.yml` and leave it out |

Read the certificate on the server. It is public, so it is no secret, but the app must get the right one:

```sh
docker exec platform-db cat /var/lib/postgresql/tls/server.crt
```

The app and the migrations check it on every connection. When you replace the server, its database gets a new certificate: change `DATABASE_CA` and deploy.

## 3. Sign-in provider

An app with only public actions needs none. Set `SIGN_IN` to `null` in `apps/app/settings.ts`, and take `AUTH_CLIENT_SECRET` out of `config/deploy.yml` and `.kamal/secrets`.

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
2. Set `BOT_CHECK` to `true` in `apps/app/settings.ts`. Add `TURNSTILE_SECRET_KEY` to `env.secret` in `config/deploy.yml`, to `.kamal/secrets` and to Infisical.
3. Put the widget on the page, with the name of the action, such as `make_result`, as its `data-action`. Send its token in the `cf-turnstile-response` header, and get a new token for each new idempotency key. Allow `https://challenges.cloudflare.com` for `script-src` and `frame-src` in `hosting/headers.ts`.

### Mail through Resend (optional)

Only for an app that sends mail. `deploy:check` refuses an app that declares a mail while `EMAIL` is `null`.

1. In [Resend](https://resend.com/docs/dashboard/domains/introduction), add a subdomain such as `mail.<your-domain>`, not the domain itself. A problem with mail then does not hurt the main domain. Add the DNS records that it shows. Each subdomain is added on its own.
2. Create an API key with **Sending access** only, for that domain.
3. In `apps/app/settings.ts`, set `from` of `EMAIL` to an address on that subdomain, such as `hello@mail.<your-domain>`. The name in front of it is `app.name` from `messages/en.json`.
4. Set `replyTo` to an inbox that a person reads, such as `SUPPORT_EMAIL`, or to `null`. With `null`, an answer goes to `from`, where nobody may read it.
5. Add `RESEND_API_KEY` to `env.secret` in `config/deploy.yml` and to `.kamal/secrets`, where it is a comment now, and the key to Infisical.

The free plan sends 100 mails a day and 3,000 a month. At the limit of the day Resend refuses, and the app tries again after midnight UTC. A mail whose first try was in the first hour of that day fails with `too-late`, because the wait is longer than the 23 hours that a mail has.

A mail that Resend refuses is tried 8 times in 23 hours. The log line of each try has a `job_code` with the status and the [name of the error](https://resend.com/docs/api-reference/errors). If you fix one of these in that time, the mail still goes out:

- `mail-401-...`, `mail-403-restricted-api-key` or `mail-403-suspended-api-key`: the key is wrong or was turned off.
- `mail-403-validation-error`: Resend did not verify the domain of `from`.
- `mail-403` with no name: the request was blocked before Resend read the key.
- `mail-200`: Resend said yes with no ID, so nothing proves that it took the mail. The app sends it again with the same key.

### Payments through Stripe (optional)

Only for an app with an action that has a price. `deploy:check` refuses a price while `PAYMENTS` is `null`, and `PAYMENTS` when nothing has a price. The price is in the code of the action, so a new price is a deploy.

1. In `apps/app/settings.ts`, set `PAYMENTS` to `{}`. Payments also need the check against bots and mail, above.
2. In the Stripe Dashboard, create a [secret key with custom permissions](https://docs.stripe.com/keys/restricted-api-keys), and give it only these: Checkout Sessions **Write**, PaymentIntents **Read**, Charges **Read** (this one lists the refunds), Disputes **Read**. It starts with `rk_live_`. A key that starts with `sk_live_` can move money, so with one of those `/api/health/ready` answers 503. `deploy:check` cannot see the secrets.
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
4. Add `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` to `env.secret` in `config/deploy.yml` and to `.kamal/secrets`, where they are comments now. Put the key and the signing secret of the endpoint, which starts with `whsec_`, in Infisical.
5. Choose the payment methods in the Dashboard. The app also waits for one that takes days, such as a bank debit.
6. Turn on [email receipts](https://docs.stripe.com/receipts) for successful payments and refunds in the Dashboard. The app sends none and makes no invoice.

What the owner does in Stripe, and what the app does then:

- **A full refund** closes the order, and the buyer can no longer open what they bought. A job that still makes it waits. A partial refund changes nothing.
- **A dispute** closes the order until it is won. An inquiry (`warning_...`) does not. When the dispute is won, a job that waited goes on.
- **A second payment for one order** has `job_note: "second-payment"` in the log, and the event `order.second_payment` in `order_events` with the payment. Refund it in the Dashboard. The key of the app has no right to.

A buyer who lost the page asks for the links again: `POST /api/public/orders/links` with `{"email": "..."}` and a new `idempotency-key`. The answer is always the same. The links go to the address that was used at Checkout, as it was typed there, at most one mail a day. A public page that offers this needs the check against bots.

If no webhook arrives, the page after Checkout and a job that runs every hour ask Stripe too. The job looks at open orders older than 10 minutes, and at the refunds and disputes that were made in the last three days. It does not see an older one that changes later, such as a dispute that is won after a month, so that needs the webhook. Nor does it see a refund that waits for more than three days and then goes through.

Locally, no real Stripe is asked. See the shop at http://localhost:5173/__e2e/shop. To try it against a [sandbox](https://docs.stripe.com/sandboxes), create a key with the same rights there. When Stripe answers 403, the key misses a right. The error of Stripe usually names it, and `error_name` in the log line says which part it was, such as `StripeRefused/403/refunds`. Such a key is for tests, so it starts with rk_test in place of rk_live. Run the [Stripe CLI](https://docs.stripe.com/cli/listen) in one terminal, and start the app in another with the signing secret that the CLI prints:

```sh
stripe listen --all-snapshot --forward-to localhost:5173/api/stripe/webhook
STRIPE_SANDBOX_KEY=<key> STRIPE_SANDBOX_WEBHOOK_SECRET=<secret> vp run dev
```

Do this once before the first sale. The tests use a fake Stripe, so only this shows that a real signature is accepted.

## 4. Settings

- `apps/app/settings.ts`: set `PRODUCTION_ORIGIN` to `https://` and the domain. The pages need it, so a change needs a new build.
- `config/deploy.yml`: set `proxy.host` to the same domain, and replace every `<...>` value.
- `deploy-workflows/`: set `app_url` to the same address in `deploy.yml` and `rollback.yml`.

A test fails when the three addresses differ.

## 5. Turn on deploys

GitHub refuses a workflow that names no real commit of Slipway, so the three workflows start outside of `.github/workflows/`. In one commit:

1. Move the files of `deploy-workflows/` to `.github/workflows/`.
2. In `deploy.yml`, set `first_deploy: true`.
3. In a clone of Slipway, run its [`scripts/pin-slipway.sh`](https://github.com/serhii12/slipway/blob/main/scripts/pin-slipway.sh) with `--write --repo <owner>/slipway <tag> <path of this repo>`. It writes the commit of Slipway and its backup image into the files.
4. Run `vp run deploy:check`.

After the first deploy, set `first_deploy` back to `false`. To stop deploys, turn off the workflow `deploy` on GitHub.

## 6. Watch the deploy

The workflow builds the image one time, starts it on an empty Postgres, pushes it, applies the migrations and moves the traffic when `/up` answers 200. It ends when `/version.json` shows the new commit.

`/up` answers 503 when the app cannot use its database. The answer never says why, because anyone can read it. The log line of the request does, and `docker logs` on the server shows it:

- `database`: `schema-behind` when the newest migration of this release did not run, `unsafe-role` when the role of the app can do too much, `unreachable` when there is no answer within 3 seconds.
- `settings`: the name of each setting that is empty or wrong. `/up` stays 200 then, because the test of the image sets nothing but the database. `/api/health/ready` answers 503 for these too, so ask it after a deploy.

To check the image on your machine as the workflow does:

```sh
node apps/app/hosting/own-server/check-image.ts
```

Then sign in once in a browser, if the app has sign-in. No tool here checks the real provider.

# How it runs

- **Limits on calls** are counted in the memory of the container. A deploy and a restart forget them. They stop bursts. They are not a cap on spending.
- **The address of a visitor** comes from `X-Forwarded-For`, counted from its end: Cloudflare adds one, and kamal-proxy adds one. With no Cloudflare in front, change `PROXIES` in `hosting/own-server/caller-address.ts`, or a caller can choose its own address. A request that passed fewer proxies has no known address, and all of those share one limit.
- **Rules against scanners** at Cloudflare are not in this repo. You can make [custom rules](https://developers.cloudflare.com/waf/custom-rules/) in the dashboard of your zone. Leave `/api/`, `/mcp` and `/.well-known/oauth-protected-resource/mcp` out of every challenge, because only a browser can solve one.
- **Traces** go to `OTEL_EXPORTER_OTLP_ENDPOINT` in `config/deploy.yml`. Take the line out to send none.
- **Jobs** run in the same container, every minute and after a change. They need no setup. Each step writes one log line with `job_name`, and `docs/modules.md` says how they work.
- **A stop** gives the requests and the job steps that still run 18 seconds to end.

# Roll back

An agent may prepare this. A person decides. Run the workflow `rollback` on `main` with the last good commit. It refuses when a migration that ran since then can break the older code. Then revert the bad commit on `main`, or the next push deploys it again.

A rollback does not undo migrations and data. The older code runs on the newer schema. That works because migrations only add. To change the schema back, write a new migration.
