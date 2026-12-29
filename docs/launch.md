# Before you go live

Go through this list before you tell people about the app. An agent can do much of it. Each line says who holds it:

- **Held by** a check: it fails by itself when the line is not true.
- **You do this:** no tool can see it.

## Never tried on real accounts

These parts have tests against a fake, and nobody has run them against the real thing yet:

- a real payment at Stripe
- a real mail through Resend
- the MCP door, with any client but the official one in the tests, or with a real sign-in provider

<!-- only: cloudflare -->

- a real deploy to Cloudflare, with its real database connection
- the rules at the edge, on a real zone
- `vp run deploy:github`, with a real GitHub repo
- `vp run deploy:token`, with a real Cloudflare account and a real GitHub repo
- the commands for an alert on errors, with a real Cloudflare account. Nobody saw yet whether Issues puts all failed jobs into one issue, or whether a mail arrives
- `vp run rollback`, with a real Cloudflare account. It is also not known whether a deploy that sends the same secrets again counts as a changed secret there, or which 100 versions Cloudflare lists for a Worker that has more
- the workflow `rollback`, on a real GitHub repo. Nobody saw yet that it waits for a deploy that runs, and a deploy for it, or that a deploy from before it stops

<!-- end -->

<!-- only: cloudflare, postgres -->

- the first `vp run deploy`, which makes the Hyperdrive config, with a real account and a real database

<!-- end -->

<!-- only: own-server -->

- a real deploy with Kamal to your own server. The image is built and started in CI. The rest of the way is not: the server, the proxy, the secrets and the backups. Slipway's own README also says that its whole chain has not run on a real server yet

<!-- end -->

So do each one yourself, once, with a small amount and your own address. If one breaks, look at the log line of the request first. **You do this.**

<!-- only: template -->

## Which deploy guide

The list below is for both hosts. Where they differ, it says so. For Cloudflare, follow `docs/deploy.md`. For your own server, follow `own-server/docs/deploy.md`. The table under "Pick where it runs" in `docs/build-an-app.md` has the differences next to each other.

<!-- end -->

## The app

- [ ] The full check passes. **Held by** `vp run check`, and by CI on each pull request.
- [ ] The settings and the names are whole. **Held by** `vp run deploy:check`. `docs/deploy.md` says what each one is.

<!-- only: cloudflare -->

- [ ] On Cloudflare, every secret has a value in the `production` environment on GitHub. **Held by** `deploy:check`, which the deploy runs before it changes anything.

<!-- end -->

<!-- only: own-server -->

- [ ] On your own server, every secret has a value in Infisical, and its name is in `config/deploy.yml` and `.kamal/secrets`. `deploy:check` cannot see them. After the deploy, ask `/api/health/ready`: it answers 503 when one is empty. **You do this.** `/up` stays 200 then, so the deploy does not fail.
- [ ] On your own server, no command sets up the repo on GitHub. Turn on [Dependabot alerts](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/configure-dependabot-alerts) by hand: open the settings of the repo, then Advanced Security. **You do this.**

<!-- end -->

- [ ] No name, address or text is left from the example. `deploy:check` finds the settings that still have one. The texts in `messages/` and the landing page: **you do this.**
- [ ] A native speaker read the Spanish, German, French and Japanese texts. **You do this.**
- [ ] You read `docs/system.md`, and each action in it that says **anyone** is right. **You do this.**
- [ ] You went through the main path on a phone, on the real address. **You do this.**

<!-- only: cloudflare -->

- [ ] **Plain `http://` goes to `https://`.** On Cloudflare, a new zone [does not do this by itself](https://developers.cloudflare.com/api/resources/zones/subresources/settings/methods/get/). In the dashboard, open the zone, then SSL/TLS, Edge Certificates, and turn on [Always Use HTTPS](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/always-use-https/). It counts for every hostname of the zone, so look first whether another one still needs plain `http://`. If one does, make a [redirect rule](https://developers.cloudflare.com/rules/url-forwarding/single-redirects/) for this hostname only. `deploy:check` warns when the setting is off, and stops nothing. **You do this.**

<!-- end -->

## The database

<!-- only: postgres -->

- [ ] The role of the app cannot do more in the database than it needs. **Held by** `/api/health/ready` while the app runs. It answers 503 when the role can do too much, or when the newest migration did not run.

<!-- end -->

<!-- only: d1 -->

- [ ] The newest migration ran on D1. **Held by** `/api/health/ready`, and that is all that it checks there: D1 has no roles. Each statement has to keep the tenants apart itself, and `test/server/d1-tenants.test.ts` holds that.

<!-- end -->

<!-- only: cloudflare, postgres -->

- [ ] The role that Hyperdrive uses is right, and its cache is off. **Held by** `deploy:check`, before each deploy.

<!-- end -->

- [ ] Backups are on, and go back far enough. `docs/database.md` says what you get. **You do this.**
- [ ] You restored a backup once, and wrote down how long it took. The steps are at the end of `docs/database.md`. **You do this.**

<!-- only: own-server -->

- [ ] On your own server, the workflow `restore-drill` is on, and passed once. After that it tests a backup each month. **You do this.**
- [ ] The private key of the backups is also in a place that is not this server and not Infisical. **You do this.**

<!-- end -->

## Sign-in

Skip this when `SIGN_IN` is `null`.

- [ ] Everyone who can change the sign-in provider uses a second factor there. **You do this.**
- [ ] The provider asks your users for a second factor, or at least the owners of a workspace. The app has no such setting, because it never sees a password. **You do this.**
- [ ] Every account that can change the app has a second factor too: Cloudflare, GitHub, the host of the database or the server, the place of the secrets, Stripe, Resend and your domain. Whoever has one of them has the app. **You do this.**
- [ ] You know what to do when a person leaves. `docs/accounts.md` has the steps.

## Stripe

Skip this part when you sell nothing.

- [ ] **Stripe sends the receipts.** In the live mode of the dashboard, under Settings, Business, Customer emails, turn on [successful payments and refunds](https://docs.stripe.com/receipts). The app sends only the link to what was bought. Test payments send no receipt by themselves. **You do this.**
- [ ] **No invoice for a one-time payment.** The app does not set [`invoice_creation`](https://docs.stripe.com/receipts#paid-invoice-receipts), and Stripe charges for it apart. Turn it on only when your buyers need an invoice.
- [ ] **Risky ways to pay are off.** Checkout shows [what is on in the dashboard](https://dashboard.stripe.com/settings/payment_methods), and some are on from the start. Turn off what you do not need. One [well-known guide](https://github.com/t3dotgg/stripe-recommendations) says to turn off Cash App Pay, because most of its cancelled payments came from there. That is the experience of one author, not a rule of Stripe. **You do this.**
- [ ] **You decided about tax.** Ask someone who knows the rules where you live and where you sell. **You do this.** The app collects none. See below.
- [ ] **The key of Stripe can do little.** Use a [restricted key](https://docs.stripe.com/keys/restricted-api-keys), which starts with `rk_live_`, not one that can do everything. The app is not ready with any other.
- [ ] **You bought your own product with a real card, and refunded it.** The page opens after the payment, and closes after a full refund. **You do this.**

### To turn tax on

1. In Stripe, add a [registration](https://docs.stripe.com/tax/checkout/page) for each place where you must collect tax. Without one, Stripe adds nothing.
2. In `business/orders/internal/stripe.ts`, add [`automatic_tax[enabled]`](https://docs.stripe.com/tax/checkout/page) to the fields of `createSession`. To ask business buyers for their tax number, add [`tax_id_collection[enabled]`](https://docs.stripe.com/tax/checkout/tax-ids) too.
3. **Make the price include the tax**, with [`tax_behavior`](https://docs.stripe.com/tax/products-prices-tax-codes-tax-behavior) set to `inclusive`. Set it in the same fields, because Stripe adds tax on top for USD and CAD when it may choose. The app compares what Stripe took with the price in the code. If tax comes on top, the two differ, and a paid order never opens.
4. Both hold for every product. To have it for one product only, add a field to `Price`, and save it in the order like the title.
5. Try it in a sandbox of Stripe first, with an address in a place where you are registered.

## Pages that people and Stripe look for

Stripe [looks at your site](https://docs.stripe.com/get-started/checklist/website) and can ask you to add what is missing. Write these as public pages, as `docs/rules/public-pages.md` says. **You do this:** no tool knows your business, and a text from an AI is a draft for a lawyer.

- [ ] **What you sell**, in plain words, with the price and its currency.
- [ ] **Terms:** what the buyer gets, and what you do not promise.
- [ ] **Privacy:** what you keep, why, for how long, and who else gets it. That is at least Cloudflare, the host of the database or the server, the sign-in provider, Stripe and Resend. The next part helps you fill it in.
- [ ] **Refunds:** when a buyer gets the money back, and how to ask.
- [ ] **Contact:** an address that a person reads, not only a form. Set it once, in `SUPPORT_EMAIL`.

## Delete the data of a person

People may ask for this, and in many places the law gives you a deadline. Nothing does it for you yet. This is where data about a person can be:

| Where                                | What is there                                                            | It goes away                                                                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `orders`                             | The mail address, and what they typed to buy                             | Never by itself                                                                                                                                  |
| `jobs`, `job_steps`                  | The address and text of a mail, and other input                          | When the job is done. A failed one after 30 days. One of an order that was refunded or is disputed waits until the money is back or you clear it |
| `idempotency_keys`                   | The answer to a call                                                     | After a day                                                                                                                                      |
| `sessions`                           | The user ID                                                              | About a week after the sign-in                                                                                                                   |
| `identities`                         | The ID at the sign-in provider, and the user ID                          | Never by itself, and no change is allowed                                                                                                        |
| `members`, `tenants`, `audit_events` | The user ID, the names that they gave, and which software acted for them | Never by itself                                                                                                                                  |
| Logs                                 | IDs, no names and no addresses                                           | See below                                                                                                                                        |
| Backups                              | All of the tables above                                                  | When the backup gets too old                                                                                                                     |
| Stripe, Resend, the sign-in provider | Name, address, mails, payments                                           | You ask each one                                                                                                                                 |

- [ ] You tried it once for a made-up person. **You do this.**

<!-- only: cloudflare -->

Cloudflare keeps the logs of the app for [7 days at most](https://developers.cloudflare.com/workers/observability/logs/workers-logs/). If you send them to another tool, that tool has its own rule.

<!-- end -->

<!-- only: own-server -->

On your own server, two logs are on the disk. The app's own has only IDs. The one of kamal-proxy has the path and the query of each request, so also the ID of a shared page. Docker keeps the last 30 MB of each, as Slipway sets it up. A copy of both goes to the tool that the collector sends to, which has its own rule.

<!-- end -->

<!-- only: postgres -->

For a buyer with no account, run these in the production database, as the owner role. They keep the order, because you need the amount for your books, and take out the person. First look:

```sql
SELECT id, action, status, email, CASE WHEN lower(email) = lower('<address>') THEN 'paid by this address' ELSE 'only names it' END AS why FROM orders WHERE lower(email) = lower('<address>') OR strpos(lower(input), lower('"<address>"')) > 0;
```

The first command changes nothing. It lists each order that holds the address, and why: `paid by this address`, or `only names it`. The second kind belongs to another buyer, who typed this address, such as for a guest. If you clear it, that buyer can no longer open what they paid for. You decide: use the command for the orders that this address paid, or the one for all orders in the list.

Only the orders that this address paid:

```sql
UPDATE orders SET email = NULL, input = '{}' WHERE lower(email) = lower('<address>');
```

Or all orders in the list:

```sql
UPDATE orders SET email = NULL, input = '{}' WHERE lower(email) = lower('<address>') OR strpos(lower(input), lower('"<address>"')) > 0;
```

Then, after either of the two:

```sql
DELETE FROM jobs WHERE cause IN (SELECT id FROM orders WHERE input = '{}') OR ((strpos(lower(input), lower('"<address>"')) > 0 OR id IN (SELECT job_id FROM job_steps WHERE strpos(lower(output), lower('"<address>"')) > 0)) AND id NOT IN (SELECT job_id FROM orders WHERE job_id IS NOT NULL AND input <> '{}'));
```

Run them in this order. The jobs go last, because by then no order leads to the address any more, so nothing new can save it. Keep the double quotes around the address: without them, `ann@buyer.example` also finds `joann@buyer.example`. Write an apostrophe in the address twice: `o''neil@buyer.example`. The steps of a job go with the job. A mail that did not go out yet is not sent any more, but one that was already handed to a runner cannot be called back.

A buyer can use one address in two spellings, such as `Ann@` and `ann@`. The commands find both. The list shows the spelling of each.

The link of a cleared order stops working after this. Tell the person first.

<!-- end -->

<!-- only: d1 -->

For a buyer with no account, run these in `apps/app`. They keep the order, because you need the amount for your books, and take out the person. First look:

```sh
vp exec cf d1 query <database-id> --sql "SELECT id, action, status, email, CASE WHEN lower(email) = lower('<address>') THEN 'paid by this address' ELSE 'only names it' END AS why FROM orders WHERE lower(email) = lower('<address>') OR instr(lower(input), lower('\"<address>\"')) > 0"
```

The first command changes nothing. It lists each order that holds the address, and why: `paid by this address`, or `only names it`. The second kind belongs to another buyer, who typed this address, such as for a guest. If you clear it, that buyer can no longer open what they paid for. You decide: use the command for the orders that this address paid, or the one for all orders in the list.

Only the orders that this address paid:

```sh
vp exec cf d1 query <database-id> --sql "UPDATE orders SET email = NULL, input = '{}' WHERE lower(email) = lower('<address>')"
```

Or all orders in the list:

```sh
vp exec cf d1 query <database-id> --sql "UPDATE orders SET email = NULL, input = '{}' WHERE lower(email) = lower('<address>') OR instr(lower(input), lower('\"<address>\"')) > 0"
```

Then, after either of the two:

```sh
vp exec cf d1 query <database-id> --sql "DELETE FROM jobs WHERE cause IN (SELECT id FROM orders WHERE input = '{}') OR ((instr(lower(input), lower('\"<address>\"')) > 0 OR id IN (SELECT job_id FROM job_steps WHERE instr(lower(output), lower('\"<address>\"')) > 0)) AND id NOT IN (SELECT job_id FROM orders WHERE job_id IS NOT NULL AND input <> '{}'))"
```

Run them in this order. The jobs go last, because by then no order leads to the address any more, so nothing new can save it. Keep the `\"` around the address: without them, `ann@buyer.example` also finds `joann@buyer.example`. Write an apostrophe in the address twice: `o''neil@buyer.example`. The steps of a job go with the job. A mail that did not go out yet is not sent any more, but one that was already handed to a runner cannot be called back.

A buyer can use one address in two spellings, such as `Ann@` and `ann@`. The commands find both. The list shows the spelling of each.

The link of a cleared order stops working after this. Tell the person first.

<!-- end -->

At Stripe, a buyer who has no account with you is a guest. Stripe [removes the data of a guest when you ask its support](https://docs.stripe.com/privacy/redaction). A payment without its data can no longer be refunded, so refund first.

An order that you cleaned stays clean. When Stripe reports a refund or a dispute later, the app saves that, and leaves the address out.

## Mail

Skip this part when the app sends none.

- [ ] **Mail goes out from a subdomain**, such as `mail.<your-domain>`. A problem there then does not hurt the mail of your main domain. **You do this.** `deploy:check` holds only that the address is well formed.
- [ ] **The records of Resend are in your DNS**, exactly [as its dashboard shows them](https://resend.com/docs/add-a-domain): SPF, DKIM, and the MX record for mails that come back. In Cloudflare, turn the proxy off for a CNAME among them. **You do this.**
- [ ] **You added a DMARC record by hand.** Resend shows [how](https://resend.com/docs/dashboard/domains/dmarc). It is a TXT record with the name `_dmarc.<your-domain>`. Start with `v=DMARC1; p=none; rua=mailto:<your-inbox>`. [Gmail](https://support.google.com/a/answer/81126) and [Yahoo](https://senders.yahooinc.com/best-practices/) ask for it from those who send a lot, and it helps everyone else. **You do this.**
- [ ] **An answer reaches a person.** Set `replyTo` of `EMAIL` in `settings.ts`. **You do this.**
- [ ] **You sent one of each mail** to Gmail and to Outlook, and it was not in the spam folder. **You do this.**

## Know when it breaks

<!-- only: cloudflare -->

- [ ] **One alert on errors.** [Issues](https://developers.cloudflare.com/workers/observability/issues/) groups the failures of the app. It is on already, and `deploy:check` holds that. It is a beta. It tells nobody by itself: add an automation that writes to your chat or calls whoever is on duty. "An alert on errors at Cloudflare" below has the commands. If you send logs to another tool, make the alert there: more than 1% of the log lines have a `status` of 500 or more, for five minutes. **You do this.**

<!-- end -->

<!-- only: own-server -->

- [ ] **One alert on errors.** On your own server, the collector sends the logs and the traces to a tool that you choose. Make the alert there: more than 1% of the log lines have a `status` of 500 or more, for five minutes. **You do this.**
- [ ] **One alert when a backup is missing.** Slipway calls an address of Healthchecks.io after each backup and each drill, from `HC_PING_URL` and `HC_DRILL_URL`. Make both checks there, and let them tell you when a call does not come. **You do this.**

<!-- end -->

- [ ] **One alert for jobs that failed.** They have `job_failed: true` in the log. No person sees an error when a mail does not go out. **You do this.**
- [ ] **Someone outside asks if the app is up.** Let any uptime service ask `/api/health/live` each minute. **You do this.** `/api/health/live` says that the app answers, and asks no database. `/api/health/ready` also asks the database and looks at the settings: use it after a deploy, not each minute, or, on a database that sleeps, the check itself keeps it awake. A database that is down does not show here. It shows in the alert on errors, once something asks for it.
- [ ] **One speed goal for the main path.** Start with this one: for three of four visits, the biggest thing on the page shows [within 2.5 seconds](https://web.dev/articles/vitals). The pages of the app already report it: look for `vital_name` with the value LCP in the log. The public pages report only that they were seen, so measure those with a speed test. Look once a week. **You do this.**
- [ ] The pages stay small. **Held by** `vp run @lugsail/app#budget`, which runs in CI.

<!-- only: cloudflare -->

### An alert on errors at Cloudflare

[Issues](https://developers.cloudflare.com/workers/observability/issues/) counts a crash, an answer with a status of 500 or more, and each line that the app writes as an error. A failed job writes such a line. Know this before you rely on it:

- **It tells you when a kind of failure shows up, not how often.** One automation runs once, when an issue is first seen. A second one runs when an issue comes back after a quiet time. Neither is an alert on a rate of errors. For that, send the logs to another tool.
- **It is a beta.** It costs nothing for now.
- **Mail is not on [Cloudflare's list](https://developers.cloudflare.com/workers/observability/issues/automations/) of where an issue can go.** A webhook and a chat are. So send it to a chat, or try mail and see whether a real failure arrives.

A person may prefer the dashboard, on the Issues page. The commands need a token of your own with the account permission [Observability Write](https://developers.cloudflare.com/changelog/post/2026-12-21-observability-and-dashboards-roles/), and they read it from `CLOUDFLARE_API_TOKEN`, with the account in `CLOUDFLARE_ACCOUNT_ID`. That right also covers the logs, so do not give it to the token of the deploy, and delete the token after. `<name>` is the name of the Worker. Run them in `apps/app`.

See that the account has this kind of alert. The answer must name the alert type that the policy below has:

```sh
vp exec cf alerting available-alerts list
```

Say where a message goes. Your chat gives you the address of an incoming webhook. This saves it and prints its `id`. Keep the quotes, because such an address can hold `?` and `&`:

```sh
vp exec cf alerting destinations webhooks create --name "<name>" --url '<address-of-the-webhook>'
```

Make the policy with it. It prints the `id` of the policy:

```sh
vp exec cf alerting policies create --name "<name>: errors" --alert-type workers_observability_real_time_issue --enabled true --mechanisms-webhooks '[{"id":"<webhook-id>"}]'
```

For mail, end it with `--mechanisms-email '[{"id":"<your-inbox>"}]'` in place of the webhook.

Tie the issues of the Worker to the policy, once for a new issue and once for one that comes back after an hour:

```sh
vp exec cf o11y issues automations create --policy-id <policy-id> --service <name> --name "<name>: new error" --after-occurrences 1 --enabled true
vp exec cf o11y issues automations create --policy-id <policy-id> --service <name> --name "<name>: error is back" --after-inactivity-seconds 3600 --enabled true
```

Send a test message:

```sh
vp exec cf alerting policies test <policy-id>
```

The test proves only that the message can arrive. So make one job fail too, and see that an issue reaches you. Add `--dry-run` to see what a command would send.

<!-- end -->

## Jobs and limits

- [ ] **Jobs run.** Make the app do one, such as a mail, and see it end. **You do this.**

<!-- only: cloudflare -->

- [ ] On Cloudflare, the account has the Workers Paid plan. The app and its jobs need it. **Held by** `deploy:check` when the token has Billing Read. If it prints "Not checked", **you do this.**
- [ ] You know what the limits on calls do. Cloudflare counts the calls of each visitor, apart at each of its locations. So a limit is not exact.
- [ ] **The rules at the edge are on the zone,** or you decided against them. `vp run edge` says whether the zone holds them. The part "Rules at the edge" in `docs/deploy.md` has the steps. Today a Free zone has room for the rules of one app only: it takes [five custom rules](https://developers.cloudflare.com/waf/custom-rules/), and each app needs three to five. If they do not all fit, `vp run edge --put` writes none. When the rules are on, open the app in a browser and call `/api/health/ready` with no User-Agent: both must work. **You do this.**
- [ ] **Bot Fight Mode is off** when scripts, webhooks or agents call the API. It [can challenge them, and no rule can skip it](https://developers.cloudflare.com/bots/get-started/bot-fight-mode/). Leave Browser Integrity Check on: the rules turn it off only where machines call. **You do this.**
- [ ] **You decided what AI crawlers and agents may read.** A new domain [allows them](https://developers.cloudflare.com/bots/additional-configurations/block-ai-bots/). If you block them, nobody reads `/llms.txt` and the Markdown pages. **You do this.**
- [ ] **You set a spending limit for Workers, or an alert, or decided against both.** Read the next part first. **You do this.**

<!-- end -->

<!-- only: own-server -->

- [ ] On your own server, a timer in the server process starts the jobs. A stop gives a step 18 seconds, then cuts it off, and it runs again later. So do not deploy while a long step that costs money is running. **You do this.**
- [ ] You know what the limits on calls do. They are counted in the memory of the process, so a restart and a deploy start from zero.
- [ ] The app sees the real address of a visitor. It expects two proxies in front, Cloudflare and kamal-proxy. If you have another number, change `PROXIES` in `hosting/own-server/caller-address.ts`. If not, a visitor can choose an address and get past the limits. **You do this.**

<!-- end -->

- [ ] No limit on calls is a cap on spending. Set a cap at each paid service, such as your AI provider. **You do this.**

<!-- only: cloudflare -->

### A spending limit at Cloudflare

Know this before you set [one](https://developers.cloudflare.com/workers/platform/spend-management/):

- **It counts for the whole account.** It adds up the requests and the CPU time of all its Workers, above what the plan includes.
- **At the limit, it blocks every Worker of the account**, also those of your other apps. Visitors get error 1103, and no job runs. This lasts until the next billing period, or until you raise the limit or turn it off.
- **It covers requests and CPU time, and not logs or traces.** Those have [their own price](https://developers.cloudflare.com/observability/pricing/). `TRACE_SAMPLE_RATE` in `apps/app/settings.ts` keeps one trace of ten, and every log.
- **Files do not count.** Cloudflare sends the pages and the files of the build itself, and [does not bill them](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/). A missing file under `/assets/` does not start the Worker either.
- **It leaves out the rest of the bill too:** the monthly fee of the plan, and every other product, such as a database at Cloudflare, R2 or KV.
- **It is not exact.** Counting and blocking take time, so you can pay more than the limit.

An alert sends a mail at 80% and at 100%, and blocks nothing.

A person may prefer [the dashboard](https://developers.cloudflare.com/billing/manage/spend-management/), under Billing, Spend Management. [The commands](https://developers.cloudflare.com/billing/manage/spend-management/cli/) need a token with Account, Billing, Edit. To look only, Read is enough. Do not give the right to edit to the token of the deploy.

In `apps/app`, this one lists the limits and alerts that the account has, and changes nothing:

```sh
vp exec cf billing spend-policies list
```

The amount is in US cents, so 5000 is $50. This one makes a limit:

```sh
vp exec cf billing spend-policies create --name "Workers limit" --product-id workers --enabled true --threshold-cents 5000 --action usage_block --notification-email <your-inbox>
```

And this one makes an alert:

```sh
vp exec cf billing spend-policies create --name "Workers alert" --product-id workers --enabled true --threshold-cents 2000 --action notification --notification-email <your-inbox>
```

Add `--dry-run` to see what a command would send.

<!-- end -->

## Decide now when to roll back

In a bad moment, nobody decides well. So decide before. A good first rule: **roll back when one of these holds for five minutes after a deploy.**

- More than 1% of requests end in a 500.
- Nobody can sign in, or nobody can pay.
- `/api/health/ready` answers 503.

Roll back first, and look for the reason after. "Roll back" in the deploy guide of your host has the steps. A rollback does not undo a migration or data.

- [ ] You rolled back once on purpose, on a quiet day. **You do this.**
