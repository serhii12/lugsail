# Run the app

For the person who runs the app once it is live. Fill in each `<...>` value. In SQL, write an apostrophe twice: `o''neil@buyer.example`.

<!-- only: cloudflare -->

Run the `vp exec cf` commands in `apps/app`.

<!-- end -->

<!-- only: cloudflare, postgres -->

Run the SQL in `psql` as the owner role, `lugsail_owner`, unless a step names another one.

<!-- end -->

<!-- only: own-server -->

Run the SQL on the server, with `docker exec -it -u postgres platform-db psql <database>`. That is the superuser, so read each command twice.

<!-- end -->

## Rotate a secret

Always in this order: make the new one, put it in place, test the thing that uses it, revoke the old one. `/api/health/ready` only sees that a setting is there, not that a service accepts it.

<!-- only: cloudflare -->

**Put it in place.** Set the secret on GitHub. Then run the `deploy` job of the last deploy again. It [reads the secrets when it starts](https://docs.github.com/en/actions/reference/security/secrets), and deploys the commit that is live already.

```sh
gh secret set <NAME> --env production
gh run list --workflow ci.yml --branch main --event push --status success --limit 5
gh run view <run-id> --json jobs --jq '.jobs[] | select(.name == "deploy" and .conclusion == "success") | .databaseId'
gh run rerun --job <job-id>
```

Take the newest run. If the third command prints nothing, that run did not deploy, so take the one before it.

After a rollback with the workflow, a deploy from before it stops. Then push a new commit to `main` instead, such as the revert of the bad one.

<!-- end -->

<!-- only: own-server -->

**Put it in place.** Change the value in Infisical. Then run the last deploy again. It reads the secrets anew, and deploys the commit that is live already.

```sh
gh run list --workflow deploy.yml --status success --limit 1
gh run rerun <run-id>
```

<!-- end -->

GitHub runs a job again only [for 30 days](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs). After that, merge a small change to `main`.

- **`STRIPE_SECRET_KEY`:** rotate it in Stripe and let the old one live for a few days, [7 at most](https://docs.stripe.com/keys#rotate-an-api-key). Test: start a purchase until the page of Stripe opens. Expire the old one when its request log is quiet.
- **`STRIPE_WEBHOOK_SECRET`:** choose [**Roll secret**](https://docs.stripe.com/webhooks#roll-endpoint-secrets) on the endpoint, with a delay. Both work until it ends. Test: **Resend** a recent event. It must show 200.
- **`RESEND_API_KEY`:** make a second key with **Sending access** only. [Both work](https://resend.com/docs/knowledge-base/how-to-handle-api-keys) until you delete the old one. Test: make the app send one mail.
- **`AUTH_CLIENT_SECRET`:** make a second secret at the sign-in provider. If it allows only one, new sign-ins fail until the deploy ends, so pick a quiet hour. Who is signed in stays signed in. Test: sign in from a private window. The log has `auth_error` when it fails.
- **`TURNSTILE_SECRET_KEY`:** only with `BOT_CHECK` on. After **Rotate Secret Key**, [both work for 2 hours](https://developers.cloudflare.com/turnstile/troubleshooting/rotate-secret-key/). Deploy in that time. Test: use the page with the check.

<!-- only: cloudflare -->

- **`CLOUDFLARE_API_TOKEN`:** run `vp run deploy:token` again, as steps 4 and 5 of `docs/deploy.md` say. It makes a new one, sets it on GitHub, and then deletes the old one. A deploy that runs at that moment can fail, so run that one again. Only one person does this at a time, because two runs at once can delete the token of each other. A member who is not Super Administrator sees only the tokens they made, so an old deploy token of someone else stays: delete it in the dashboard. A token that you made by hand has another name, so delete that one yourself. Test: the deploy passes.

<!-- end -->

<!-- only: cloudflare, postgres -->

### Database passwords

A new password ends the old one at once. Set it as the admin of the database, with `\password` in `psql`, so that it stays out of the shell history.

**The owner role** runs the migrations. Run `\password lugsail_owner`, then store the whole new string. Until then, deploys fail, and the site keeps working.

```sh
gh secret set DATABASE_OWNER_URL --env production
```

Test: run the `deploy` job again, as above. Its step "Deploy" connects with the new string before it changes anything. `vp run deploy:check` on your machine does not test it, because it reads your shell and not GitHub.

**The app role** serves the site, through Hyperdrive. New connections fail between steps 2 and 3, so have the command ready.

1. Read the host, the database and the user with `vp exec cf hyperdrive get <hyperdrive-id>`. Copy the user as it is. Some hosts add a dot and an ID to `lugsail_app`.
2. Put the new password in a file with no line break at the end, outside the repo. Run `\password lugsail_app`, without a dot and an ID.
3. Give it to Hyperdrive, with a token that has `Hyperdrive Write`. Without `--caching-disabled`, caching goes on again and serves old answers. The root certificate and the connection limit stay as they are.

```sh
vp exec cf hyperdrive replace <hyperdrive-id> --name <name> --origin-scheme postgres --origin-host <host> --origin-port 5432 --origin-database <database> --origin-user <app-user> --origin-password:file <file> --caching-disabled
vp exec cf hyperdrive restart <hyperdrive-id>
```

The first command changes only new connections. The second ends the old ones, so a query that runs at that moment can fail.

4. Test: `/api/health/ready` answers 200. Delete the file.

<!-- end -->

<!-- only: own-server -->

### Database passwords

Three roles have one: `DATABASE_URL`, `MIGRATE_DATABASE_URL` and `BACKUP_DATABASE_URL`. Follow [Slipway's steps](https://github.com/serhii12/slipway/blob/main/docs/secret-rotation.md#a-database-password): new value in Infisical, its database script, a deploy, and a reboot of the backup container. Do not stop after the script. It also gives the app role too many rights, so `/up` can answer 503 until the deploy ends. Test: `/up` and `/api/health/ready` answer 200.

The same page has the steps for the backup token, the backup key and the certificate.

<!-- end -->

## A secret leaked

A secret that was pushed is public for good. A new commit or a deleted branch does not take it back. So end it first. A short outage is better than a leak that goes on.

1. **Stop deploys**, so nothing else goes out meanwhile.
   <!-- only: cloudflare -->
   Run `gh variable set DEPLOY_ENABLED --body false`. With `true`, they are on again.
   <!-- end -->
   <!-- only: own-server -->
   Run `gh workflow disable deploy.yml`. To turn them on again, run `gh workflow enable deploy.yml`.
   <!-- end -->
2. **End the secret at its provider.** This needs no deploy. Make the new one at the same time.
   - `STRIPE_SECRET_KEY`: rotate it, with the expiration **Now**. Nobody can buy until step 3.
   - `STRIPE_WEBHOOK_SECRET`: **Roll secret**, and expire the old one immediately. Until step 3, events get 400. Stripe sends them again for 3 days.
   - `RESEND_API_KEY`: delete it. The app tries a mail again for 23 hours.
   - `AUTH_CLIENT_SECRET`: delete it at the provider. Nobody can sign in until step 3.
   - `TURNSTILE_SECRET_KEY`: the dashboard keeps the old one for 2 hours. The [API](https://developers.cloudflare.com/api/resources/turnstile/subresources/widgets/methods/rotate_secret/) can end it at once.
   <!-- only: cloudflare -->
   - `CLOUDFLARE_API_TOKEN`: delete it.
   <!-- end -->
   <!-- only: postgres -->
   - A database password: set a new one, as above. Then end the connections that are open.
   <!-- end -->

<!-- only: cloudflare, postgres -->

Run this as the admin of the database. The owner role has no right to:

```sql
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename ~ '^lugsail_(owner|app)([.]|$)';
```

<!-- end -->

<!-- only: own-server -->

This ends the connections of all three roles:

```sql
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename IN ('lugsail_owner', 'lugsail_app', 'lugsail_backup');
```

<!-- end -->

3. **Deploy once, with the new secrets.** Merge nothing during this step. A ruleset on `main` with [**Restrict updates**](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets) holds everyone to that. Turn deploys on, put the new secrets in place as in "Rotate a secret", and turn deploys off when it has passed. Then lift the rule. This deploys the commit that was live, so nothing new gets in, and CI does not have to pass.
4. **Make CI pass again**, if the secret was in Git. `gitleaks` reads the whole history, so each run fails now, also after you take the secret out. When the secret is dead, find its fingerprint, and add it as a line to `.gitleaksignore` at the root. Make the file if there is none. Merge that. With no deploy from the last 30 days, step 3 has nothing to run again. Then set the new secrets, turn deploys on, and this merge is the deploy.
   <!-- only: cloudflare -->
   The same holds after a rollback with the workflow: a deploy from before it is blocked, also when you run it again. Only a new commit deploys.
   <!-- end -->

```sh
docker run --rm -v "$PWD:/repo" ghcr.io/gitleaks/gitleaks:v8.30.1 git /repo --redact --verbose
```

5. **Turn deploys on again**, after you read each commit on `main` since the leak.
6. **Look at what it could do**, in the logs since the leak.
   - Stripe key: payments, names and addresses. See the request log of the key.
   - Stripe webhook secret: fake events. They pay for nothing, because the app asks Stripe itself.
   - Resend key: mail in your name. See **Logs** and **Emails**, which [go back 30 days](https://resend.com/docs/knowledge-base/how-to-handle-a-leaked-api-key).
   - Sign-in secret: it can act as your app. See the log of the provider.
   <!-- only: postgres -->
   - Database password: all data, and the link of each order. See the log of the database and `audit_events`.
   <!-- end -->
   <!-- only: cloudflare -->
   - `CLOUDFLARE_API_TOKEN`: it can replace the app, so it reaches every secret and all data. See the [audit logs](https://developers.cloudflare.com/fundamentals/account/account-security/audit-logs/).
   <!-- end -->
   - A login at GitHub or at a host: all of these. Rotate them all.
7. **Sign everyone out**, if someone could reach the database or the deploy. Do it after step 3, when the new secrets are live. The next part has the command.
8. **Tell people, if the law asks.** In the EU, the authority must hear of it [within 72 hours](https://gdpr.eu/article-33-notification-of-a-personal-data-breach/). Call a lawyer on day one.
9. **Write it down:** what leaked, when, who could see it, what you did and when, and what stops it next time. Never the secret itself.

## Sign out everyone

After a leak, when someone could have a session that is not theirs. **Run it after the new secrets are live.** Before that, whoever has the old ones can come back in. Each person has to sign in again. It also clears the sign-ins that wait for the person to come back from the provider, so those start again too.

<!-- only: cloudflare -->

Check out the commit that is live. The command asks for a typed `yes`. In your shell, it needs:

<!-- end -->

<!-- only: cloudflare, postgres -->

- `DATABASE_OWNER_URL`

<!-- end -->

<!-- only: d1 -->

- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_API_TOKEN`, an API token with D1 Write on that account. It needs no other right, so make one for this and delete it after.

<!-- end -->

<!-- only: cloudflare -->

```sh
vp run operator sign-out-everyone
```

A script has nobody to ask, so it adds `--yes`. To read the result in a script, run `node apps/app/hosting/cloudflare/operator.ts sign-out-everyone --yes`, because `vp run` prints a line of its own first.

<!-- end -->

<!-- only: own-server -->

On the server, find the container of the app with `docker ps`. The command asks for a typed `yes`:

```sh
docker exec -it <container> node main.js sign-out-everyone
```

A script has no terminal and nobody to ask, so it leaves out `-it` and adds `--yes`:

```sh
docker exec <container> node main.js sign-out-everyone --yes
```

From your own machine, with the secrets of Kamal loaded, this asks you too: `kamal app exec -i --reuse 'node main.js sign-out-everyone'`.

<!-- end -->

It prints how many sessions and how many waiting sign-ins it cleared. Nothing else keeps a record, so write it down. After `It did not finish`, run it again: it goes on with what is left.

What it does not end:

- **Access tokens of agents.** They work until they expire. End them at the sign-in provider.
- **A sign-in that is already on its way back from the provider.** It can still finish. While an attack is going on, run the command once more after 15 seconds.
- **What a backup holds.** A restore to a time before the command brings the old sessions back. Run it again after each restore.

## A person asks what you hold on them

In the EU, you have [one month](https://www.edpb.europa.eu/sme/be-compliant/respect-individuals-rights_en). Nothing does it for you yet. First make sure that it is them. `docs/launch.md` lists where data can be.

An order has the mail address and no user ID. The rest has our user ID and no address. So look up the ID that the person has at the sign-in provider, and find our user ID with the command in `docs/accounts.md`. These commands only read.

<!-- only: postgres -->

By address:

```sql
SELECT CASE WHEN lower(email) = lower('<address>') THEN 'paid by this address' ELSE 'only names it' END AS why, id, action, status, email, input, created_at, paid_at FROM orders WHERE lower(email) = lower('<address>') OR strpos(lower(input), lower('"<address>"')) > 0;
SELECT CASE WHEN lower(orders.email) = lower('<address>') THEN 'paid by this address' ELSE 'look who it is for' END AS why, jobs.name, jobs.status, jobs.input, job_steps.name AS step, job_steps.output FROM jobs JOIN job_steps ON job_steps.job_id = jobs.id LEFT JOIN orders ON orders.job_id = jobs.id WHERE strpos(lower(jobs.input), lower('"<address>"')) > 0 OR strpos(lower(job_steps.output), lower('"<address>"')) > 0;
```

By user ID. Run the whole block. It names the user first, because row-level security hides these rows, with no error:

```sql
BEGIN;
SELECT set_config('app.user_id', '<user-id>', true);
SELECT tenants.name, members.role FROM members JOIN tenants ON tenants.id = members.tenant_id WHERE members.user_id = '<user-id>';
SELECT name, details, agent_client_id, created_at FROM audit_events WHERE user_id = '<user-id>' ORDER BY id;
SELECT created_at, last_seen_at FROM sessions WHERE user_id = '<user-id>';
SELECT claimed_at, body FROM idempotency_keys WHERE user_id = '<user-id>';
SELECT issuer, subject FROM identities WHERE user_id = '<user-id>';
COMMIT;
```

What others did to them, such as adding them to a team. Only the admin of the database sees these rows:

```sql
SELECT name, details, created_at FROM audit_events WHERE details ->> 'userId' = '<user-id>' AND user_id <> '<user-id>' ORDER BY id;
```

<!-- end -->

<!-- only: d1 -->

By address, and then by user ID. A time is in milliseconds since 1970.

```sh
vp exec cf d1 query <database-id> --sql "SELECT CASE WHEN lower(email) = lower('<address>') THEN 'paid by this address' ELSE 'only names it' END AS why, id, action, status, email, input, created_at, paid_at FROM orders WHERE lower(email) = lower('<address>') OR instr(lower(input), lower('\"<address>\"')) > 0"
vp exec cf d1 query <database-id> --sql "SELECT CASE WHEN lower(orders.email) = lower('<address>') THEN 'paid by this address' ELSE 'look who it is for' END AS why, jobs.name, jobs.status, jobs.input, job_steps.name AS step, job_steps.output FROM jobs JOIN job_steps ON job_steps.job_id = jobs.id LEFT JOIN orders ON orders.job_id = jobs.id WHERE instr(lower(jobs.input), lower('\"<address>\"')) > 0 OR instr(lower(job_steps.output), lower('\"<address>\"')) > 0"
vp exec cf d1 query <database-id> --sql "SELECT tenants.name, members.role FROM members JOIN tenants ON tenants.id = members.tenant_id WHERE members.user_id = '<user-id>'"
vp exec cf d1 query <database-id> --sql "SELECT name, details, agent_client_id, created_at FROM audit_events WHERE user_id = '<user-id>' ORDER BY id"
vp exec cf d1 query <database-id> --sql "SELECT created_at, last_seen_at FROM sessions WHERE user_id = '<user-id>'"
vp exec cf d1 query <database-id> --sql "SELECT claimed_at, body FROM idempotency_keys WHERE user_id = '<user-id>'"
vp exec cf d1 query <database-id> --sql "SELECT issuer, subject FROM identities WHERE user_id = '<user-id>'"
vp exec cf d1 query <database-id> --sql "SELECT name, details, created_at FROM audit_events WHERE details ->> 'userId' = '<user-id>' AND user_id <> '<user-id>' ORDER BY id"
```

The last one shows what others did to them, such as adding them to a team.

<!-- end -->

**Read `why` before you send a row:**

- `paid by this address`: it is theirs. Send it, but take out other people that `input` names.
- `only names it`: the order belongs to another buyer, who typed this address, such as for a guest. **Never send the row.** You can say that another customer typed their address, but not who.
- `look who it is for`: a mail is theirs when `to` or `email` is their address. If not, treat it like `only names it`.

Also take out the user IDs of others in `details`, each order ID and each link. Whoever has an order ID can open the order. Never send secrets or hashes.

Then add what these commands do not see: the tables that you made, the logs, the backups and how long you keep them, and your providers. Ask each one: Stripe, Resend and the sign-in provider.

## I paid and got nothing

Go in order, and stop where it breaks. Do not refund first, because a full refund closes the order.

<!-- only: postgres -->

```sql
SELECT id, action, status, email, page, checkout_session_id, payment_id, job_id, created_at, paid_at FROM orders WHERE id = '<order-id>' OR checkout_session_id = '<checkout-session-id>';
SELECT name, details, created_at FROM order_events WHERE order_id = '<order-id>' ORDER BY id;
SELECT status, failure, run_after, created_at, finished_at FROM jobs WHERE name = 'sync_stripe' AND strpos(cause, '<event-or-session-id>') > 0 ORDER BY created_at;
SELECT status, failure, created_at, finished_at FROM jobs WHERE name = 'repair_orders' ORDER BY created_at DESC LIMIT 5;
SELECT jobs.name, jobs.status, jobs.failure, jobs.held, jobs.run_after, job_steps.name AS step, job_steps.tries FROM jobs JOIN job_steps ON job_steps.job_id = jobs.id WHERE jobs.id = (SELECT job_id FROM orders WHERE id = '<order-id>') ORDER BY job_steps.position;
SELECT status, failure, created_at, finished_at FROM jobs WHERE name = 'send_order_links' AND strpos(lower(input), lower('"<address>"')) > 0 ORDER BY created_at;
```

<!-- end -->

<!-- only: d1 -->

```sh
vp exec cf d1 query <database-id> --sql "SELECT id, action, status, email, page, checkout_session_id, payment_id, job_id, created_at, paid_at FROM orders WHERE id = '<order-id>' OR checkout_session_id = '<checkout-session-id>'"
vp exec cf d1 query <database-id> --sql "SELECT name, details, created_at FROM order_events WHERE order_id = '<order-id>' ORDER BY id"
vp exec cf d1 query <database-id> --sql "SELECT status, failure, run_after, created_at, finished_at FROM jobs WHERE name = 'sync_stripe' AND instr(cause, '<event-or-session-id>') > 0 ORDER BY created_at"
vp exec cf d1 query <database-id> --sql "SELECT status, failure, created_at, finished_at FROM jobs WHERE name = 'repair_orders' ORDER BY created_at DESC LIMIT 5"
vp exec cf d1 query <database-id> --sql "SELECT jobs.name, jobs.status, jobs.failure, jobs.held, jobs.run_after, job_steps.name AS step, job_steps.tries FROM jobs JOIN job_steps ON job_steps.job_id = jobs.id WHERE jobs.id = (SELECT job_id FROM orders WHERE id = '<order-id>') ORDER BY job_steps.position"
vp exec cf d1 query <database-id> --sql "SELECT status, failure, created_at, finished_at FROM jobs WHERE name = 'send_order_links' AND instr(lower(input), lower('\"<address>\"')) > 0 ORDER BY created_at"
```

<!-- end -->

1. **Find the order.** Its ID is in the buyer's link, and is the `client_reference_id` of the Checkout session in Stripe.
2. **Read its status and its events**, with the first two commands.
   - `open`: the app knows of no payment. Go to step 3.
   - `paid`: go to step 4.
   - `expired`: the time to pay ran out, or a slow payment failed. No money was taken.
   - `refunded` or `disputed`: closed on purpose. Its job is `held` until that changes.
   - The event `order.second_payment`: they paid twice. Refund the payment that it names, in Stripe.
3. **Look at the session in Stripe.** A bank debit can take days. If Stripe says paid and the app says `open`, open the buyer's link, because the page asks Stripe again. Still `open`? Check:
   - The deliveries of the webhook. A 400 means that `STRIPE_WEBHOOK_SECRET` is wrong. Fix it, then **Resend** the event.
   - The `sync_stripe` and `repair_orders` jobs, commands three and four. The second one runs each hour. It starts at most three jobs for one status of a refund or a dispute, each with eight tries. When all three have failed, it stops, and command three with the ID of the refund or the dispute shows them. Fix the cause, and run one of them again, as the next part says. For an older refund or dispute, see "Ask Stripe about one order again" below.
   - `error_name` in the log. `StripeRefused/401/...` is a wrong key, `StripeRefused/403/...` a missing right. `PaymentMismatch` means that Stripe took another amount than the price in the code, such as with tax on top.
4. **Look at the job that makes the thing**, with command five. No row means that it ended more than 30 days ago.
   - `waiting` or `running`: it still works, or tries again at `run_after`.
   - `failed`: `failure` says why. Nothing starts a failed job again by itself. Fix the cause, and then do "Run a failed job again" below. If you cannot fix it, tell the buyer and refund.
   - `done`: the thing is there. If the page still refuses, `Orders.readPaid` says why. `not-found` can mean that the data of the buyer was erased.
5. **Look at the mail.** A `failure` that starts with `mail-` is explained in `docs/deploy.md`. `done` means that Resend took it. If it bounced, only **Emails** in Resend shows that.
6. **Send the links again.** The buyer asks for them on your page that calls `POST /api/public/orders/links`, at most one mail a day. You can call `resend_links` with an access token, as `docs/cli.md` shows. With sign-in off, write to the buyer yourself, only at the address of the order. Command six shows the jobs that sent links.

**Never** set an order to `paid` by hand, charge again, or take a screenshot as proof. Only Stripe knows who paid.

## Run a failed job again

When a job has failed for good and you fixed the cause, such as a wrong key. The job goes on at the step that failed. The earlier steps do not run again, and what they made is kept. When the job belongs to an order, run it again only if the order is `paid`.

1. **Find the whole ID of the job.** For an order, it is `job_id` in the first command of the part above. In the log, `job_ref` has the first 8 characters: `SELECT id, name, failure FROM jobs WHERE id LIKE '<job_ref>%'`. For a job that asks Stripe: `SELECT id, cause, failure FROM jobs WHERE name = 'sync_stripe' AND status = 'failed'`. Keep the ID to yourself, because whoever has it can read the job. A job is removed 30 days after it ended.
2. **Run the command.** It asks for the ID, shows the job, and asks for a typed `yes`. It never takes the ID as an argument, because other people on the machine can see those. An ID that you type shows on the screen, so when that is shared or recorded, send the ID from a file and add `--yes`. A pipe with both the ID and a `yes` in it does not work without `--yes`: it ends with `Nobody answered` and changes nothing.

<!-- only: cloudflare -->

Check out the commit that is live. In your shell, set the same values as for "Sign out everyone" above:

```sh
vp run operator run-job-again
```

A script puts the ID on stdin and adds `--yes`. `vp run` prints a line of its own first, so a script runs the file: `node apps/app/hosting/cloudflare/operator.ts run-job-again --yes < <file-with-the-id>`.

<!-- end -->

<!-- only: own-server -->

On the server, find the container of the app with `docker ps`:

```sh
docker exec -it <container> node main.js run-job-again
```

A script puts the ID on stdin. It needs `-i`, but not `-t`, and adds `--yes`:

```sh
docker exec -i <container> node main.js run-job-again --yes < <file-with-the-id>
```

From your own machine, with the secrets of Kamal loaded, this asks you too: `kamal app exec -i --reuse 'node main.js run-job-again'`.

<!-- end -->

3. **See how it ends**, in the log or with command five of the part above. The command only starts the job. It prints the first 8 characters of the ID and the `window` of the step: `kept` or `new`. Nothing else keeps a record, so write it down.

What it can say:

- **A mail of it can go out twice.** The first try of the step was 23 hours ago or more, so the step starts new. Resend forgets the key of a mail after a day, and would send it again. Before you type `yes`, look for the mail under **Emails** in Resend, by address, subject and time. With `--yes`, nobody sees this warning. A step that calls another service has the same problem, so look there too.
- **This job is on hold.** Its order is refunded or in dispute. Do not work around it, or you make what nobody pays for. When a dispute is won, the hold goes away by itself, and then you can run the command.
- **Only a failed job can run again.** It waits, runs or is done already, it changed while you read the question, or its order is not paid.
- **This command did not queue the job.** The sentence after it says why. The step may count its tries from zero now, and nothing runs until you run the command again.
- **It did not finish.** Run the command again. It never starts a job that is not failed. If it says this each time, look at the order: the database also refuses a job whose order is not paid.

`sync_stripe` and `repair_orders` may run again too. They only ask Stripe and save what it says, so one more run does no harm, also next to a newer one. A job that runs again does not count as a new one, so the repair still starts at most three.

Do not run the command while a deploy is going on. A release from before the hold was kept can still take it off a failed job.

## Ask Stripe about one order again

When Stripe and the app do not agree on an order, and the hourly repair does not see it. The repair looks at the refunds and disputes that were made in the last three days. So when a webhook was missed, it does not see an older dispute that is won, or an older refund that goes through. Payments must be on.

1. **Find the whole ID of the order**, as in step 1 of "I paid and got nothing". Keep it to yourself, because whoever has it can open the order.
2. **Run the command.** It asks for the ID, shows the first 8 characters and the status of the order, and asks for a typed `yes`. It never takes the ID as an argument. An ID that you type shows on the screen. So when that is shared or recorded, send the ID from a file and add `--yes`, as the script below does. A pipe with both the ID and a `yes` in it does not work without `--yes`: it ends with `Nobody answered` and changes nothing.

<!-- only: cloudflare -->

Check out the commit that is live. In your shell, set the same values as for "Sign out everyone" above:

```sh
vp run operator sync-order
```

In a script: `node apps/app/hosting/cloudflare/operator.ts sync-order --yes < <file-with-the-id>`.

<!-- end -->

<!-- only: own-server -->

On the server, find the container of the app with `docker ps`. The second line is for a script:

```sh
docker exec -it <container> node main.js sync-order
docker exec -i <container> node main.js sync-order --yes < <file-with-the-id>
```

<!-- end -->

3. **See how it ends.** The command only adds a `sync_stripe` job. The next run of jobs asks Stripe, and saves what Stripe says. Then read the status again, with the first command of "I paid and got nothing". Still wrong? Look at the job, with the third command and the ID of the Checkout session.

The exit code is 0 when the job was added. It is 1 when the command was refused or failed, and 2 for a wrong argument, no ID, or nobody there to say yes. What it can say:

- **No order has this ID.** It is unknown, or not a whole ID. Nothing changed.
- **This order is open and has no Checkout session.** Nobody could pay for it, so there is nothing to ask. Nothing changed.
- **A job of an earlier command still waits or runs.** Nothing changed. After a failed try it can wait for hours. The third command shows when it tries again, in `run_after`. The log says why the try failed, in `job_code` of the line with `job_name` `sync_stripe`. `failure` stays empty until the job has failed for good.
- **It did not finish.** Run the command again. It never adds a second job while one waits or runs.

<!-- only: d1 -->

After `It did not finish`, a job can be half written: it waits, but has no step, so it never runs. It is not a retry that waits for its time, because that one has a step and a `run_after` that is still to come. `read_job` and `run-job-again` do not find a half-written job. This shows each one:

```sh
vp exec cf d1 query <database-id> --sql "SELECT name, cause, run_after, created_at FROM jobs WHERE status = 'waiting' AND NOT EXISTS (SELECT 1 FROM job_steps WHERE job_id = jobs.id)"
```

The `cause` has the ID of the Checkout session. Run `sync-order` again for that order, and it repairs the job.

<!-- end -->

It does no harm to run it again later. What was paid for is made once, however often Stripe is asked.

## Restore drill record

Restore once before you go live, and then once a year. The steps are in `docs/database.md`, under "Try a restore before you need it". Copy this table to your own notes, and keep real records out of this repo.

| Date | Which backup, and from when | How long it took | How much data was lost | What you checked | What went wrong | Who did it | Next one |
| ---- | --------------------------- | ---------------- | ---------------------- | ---------------- | --------------- | ---------- | -------- |
|      |                             |                  |                        |                  |                 |            |          |
