# Run the app

For the person who runs the app once it is live. Run the `vp exec cf` commands in `apps/app`. Fill in each `<...>` value. In SQL, double an apostrophe: `o''neil@buyer.example`.

<!-- only: own-server -->

On your own server, open a shell and run `docker exec -it -u postgres platform-db psql <database>`. That user is the superuser, so read each command twice.

<!-- end -->

## Rotate a secret

Always in this order. Make the new one. Put it where the app reads it. Deploy or restart. Test the one thing that uses it. Revoke the old one. `/api/health/ready` only checks that a setting is there. The test is what proves a service accepts the key.

<!-- only: cloudflare -->

**Put it in place.** Set the secret on GitHub, then rerun the last deploy. The deploy job reads its secrets when it starts.

```sh
gh secret set <NAME> --env production
gh run rerun <run-id>
```

A rerun deploys the same commit. Check it with `vp exec cf workers deployments list --worker <name>`.

<!-- end -->

<!-- only: own-server -->

**Put it in place.** Change the value in Infisical, then rerun the last `deploy` run on GitHub. A container reads its secrets only when it starts.

<!-- end -->

### Stripe key

`STRIPE_SECRET_KEY`. [Both keys work for up to 7 days](https://docs.stripe.com/keys#rotate-an-api-key) after you rotate.

1. Rotate in Stripe, with an expiration a few days out. Deploy the new key.
2. Test: start a purchase and open the Stripe page. Do not pay.
3. When the old key's request logs go quiet, expire it.

### Stripe webhook secret

`STRIPE_WEBHOOK_SECRET`. Use **Roll secret** with a delay. Stripe signs with both secrets for up to 7 days.

1. Roll the secret in the endpoint and pick a delay.
2. Deploy the new `whsec_` value.
3. Test: choose **Resend** on a recent event. It must show 200.

A wrong secret gives 400. Stripe retries for 3 days, so orders close a bit later.

### Resend key

`RESEND_API_KEY`. [Old and new keys both work](https://resend.com/docs/knowledge-base/how-to-handle-api-keys) until you delete one.

1. Make a key with **Sending access** only. Deploy it.
2. Test: send one mail, such as the links of an order you bought yourself.
3. Delete the old key. A mail refused with 401 or 403 is tried again for up to 23 hours.

### Sign-in client secret and Turnstile

`AUTH_CLIENT_SECRET`: make a new one at the provider, keep the old one active, deploy, then test a sign-in from a private window. A failure writes `auth_error` to the log. Remove the old one after.

`TURNSTILE_SECRET_KEY` (only with `BOT_CHECK`): [old and new work for 2 hours](https://developers.cloudflare.com/turnstile/troubleshooting/rotate-secret-key/). Deploy inside that time.

<!-- only: postgres -->

### Database passwords

A new password ends the old one at once. Set it with `\password` in `psql`, so it stays out of the shell history.

**The owner role** runs migrations. Set the new password, then store the full string as a secret in the same sitting. Until you do, the next deploy fails.

```sh
gh secret set DATABASE_OWNER_URL --env production
```

Test: `vp run deploy:check`.

<!-- end -->

<!-- only: cloudflare, postgres -->

**The app role** serves the site. Its password lives in Hyperdrive, so new connections fail between two steps.

1. `vp exec cf hyperdrive get <hyperdrive-id>` shows the settings.
2. In `psql`, run `\password lugsail_app`.
3. Right away, write the password to a file with no line break, outside the repo. Then:

```sh
vp exec cf hyperdrive replace <hyperdrive-id> --name <name> --origin-scheme postgres --origin-host <host> --origin-port 5432 --origin-database <database> --origin-user lugsail_app --origin-password:file <file> --caching-disabled
vp exec cf hyperdrive restart <hyperdrive-id>
```

Keep `--caching-disabled`. Without it, the cache setting resets.

4. Test: `/api/health/ready` answers 200. Delete the file.

<!-- end -->

<!-- only: own-server -->

### Database passwords

Slipway's [steps for a database password](https://github.com/serhii12/slipway/blob/main/docs/secret-rotation.md#a-database-password) cover this. Change `DATABASE_URL`, `MIGRATE_DATABASE_URL` and `BACKUP_DATABASE_URL` in Infisical. Run Slipway's database script, deploy, and reboot the backup accessory. Test: `/up` answers 200.

<!-- end -->

<!-- only: cloudflare -->

### Cloudflare deploy token

`CLOUDFLARE_API_TOKEN`. Do not use **Roll**, because it ends the old token at once. Make a second token with the rights in `docs/deploy.md`, set it on GitHub, rerun the deploy, and let it pass. Then delete the old token.

<!-- end -->

## A secret leaked

A pushed secret is public for good. Deleting the commit does not remove clones, forks or old pull requests. Revoke first. A short outage beats a leak that keeps going.

1. **Stop deploys.**

<!-- only: cloudflare -->

```sh
gh variable set DEPLOY_ENABLED --body false
```

<!-- end -->

<!-- only: own-server -->

```sh
gh workflow disable deploy
```

<!-- end -->

2. **Revoke.** At Stripe, rotate with the expiration **Now**. At Resend, delete the key. At the sign-in provider, revoke the client secret. At Cloudflare, delete the token.

<!-- only: postgres -->

For a database password, end open connections too:

```sql
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename IN ('lugsail_owner', 'lugsail_app');
```

<!-- end -->

3. **Rotate.** Use the steps above. Turn deploys back on only after you check `main`.
4. **Look at what it could do.** Stripe: payments and new Checkout sessions, in the key's request logs. Resend: mail in your name, in **Logs** and **Emails**, which [keep 30 days](https://resend.com/docs/knowledge-base/how-to-handle-a-leaked-api-key). Sign-in secret: the provider's log. A login at GitHub or a host: treat everything else as leaked too.
   <!-- only: postgres -->
   A database password: all data and any session. Check the host's log and `audit_events`.
   <!-- end -->
   <!-- only: cloudflare -->
   A Cloudflare token: it can replace the app, so it reads every secret. Check [Audit Logs](https://developers.cloudflare.com/fundamentals/account/account-security/audit-logs/).
   <!-- end -->
5. **Sign everyone out** if someone reached the database or the deploy. The app has no button for this. Access tokens stay valid until they expire, so end those at the provider.

<!-- only: postgres -->

```sql
DELETE FROM sessions;
```

<!-- end -->

<!-- only: d1 -->

```sh
vp exec cf d1 query <database-id> --sql "DELETE FROM sessions"
```

<!-- end -->

6. **Tell people if the law asks.** In the EU, [the authority must hear within 72 hours](https://gdpr.eu/article-33-notification-of-a-personal-data-breach/). Call a lawyer on day one.
7. **Write it down.** What leaked, when, who could see it, what you revoked and when, what the logs show, and what stops it next time. Never write the secret itself.

## A person asks what you hold on them

In the EU, you have [one month](https://www.edpb.europa.eu/sme-data-protection-guide/respect-individuals-rights_en) to answer. The app does not do this for you. `docs/launch.md` lists where data lives.

The app keeps no mail address for a signed-in person, only the user ID. An order has no user ID, so search it by address. These commands only read.

<!-- only: postgres -->

By mail address, as the owner role:

```sql
SELECT id, action, status, email, input, created_at, paid_at FROM orders WHERE lower(email) = lower('<address>') OR strpos(lower(input), lower('"<address>"')) > 0;
SELECT jobs.name, jobs.status, jobs.created_at, job_steps.name AS step, job_steps.output FROM jobs JOIN job_steps ON job_steps.job_id = jobs.id WHERE strpos(lower(jobs.input), lower('"<address>"')) > 0 OR strpos(lower(job_steps.output), lower('"<address>"')) > 0;
```

By user ID. Row-level security hides a person's rows from the owner role unless the first line sets the user. Without it you see nothing, and no error:

```sql
BEGIN;
SELECT set_config('app.user_id', '<user-id>', true);
SELECT tenants.name, members.role FROM members JOIN tenants ON tenants.id = members.tenant_id WHERE members.user_id = '<user-id>';
SELECT name, details, created_at FROM audit_events WHERE user_id = '<user-id>' ORDER BY id;
SELECT created_at, last_seen_at FROM sessions WHERE user_id = '<user-id>';
SELECT claimed_at, body FROM idempotency_keys WHERE user_id = '<user-id>';
COMMIT;
```

What others did to this person needs the database admin:

```sql
SELECT name, details, created_at FROM audit_events WHERE details ->> 'userId' = '<user-id>' AND user_id <> '<user-id>' ORDER BY id;
```

<!-- end -->

<!-- only: d1 -->

By mail address:

```sh
vp exec cf d1 query <database-id> --sql "SELECT id, action, status, email, input, created_at, paid_at FROM orders WHERE lower(email) = lower('<address>') OR instr(lower(input), lower('\"<address>\"')) > 0"
vp exec cf d1 query <database-id> --sql "SELECT jobs.name, jobs.status, jobs.created_at, job_steps.name AS step, job_steps.output FROM jobs JOIN job_steps ON job_steps.job_id = jobs.id WHERE instr(lower(jobs.input), lower('\"<address>\"')) > 0 OR instr(lower(job_steps.output), lower('\"<address>\"')) > 0"
```

By user ID:

```sh
vp exec cf d1 query <database-id> --sql "SELECT tenants.name, members.role FROM members JOIN tenants ON tenants.id = members.tenant_id WHERE members.user_id = '<user-id>'"
vp exec cf d1 query <database-id> --sql "SELECT name, details, created_at FROM audit_events WHERE user_id = '<user-id>' OR details ->> 'userId' = '<user-id>' ORDER BY id"
vp exec cf d1 query <database-id> --sql "SELECT created_at, last_seen_at FROM sessions WHERE user_id = '<user-id>'"
vp exec cf d1 query <database-id> --sql "SELECT claimed_at, body FROM idempotency_keys WHERE user_id = '<user-id>'"
```

<!-- end -->

- **Your own tables** are not in these commands. Add one for each table you made.
- **Logs and backups** keep the user ID, and backups keep old copies. Say how long you keep them.
- **Ask each provider.** Stripe has the name, the address and payments. Resend has the mails, for 30 days.

**Do not send:** other people's data, secrets, hashes or idempotency keys. Leave out order IDs and links too. Whoever has an order ID can read that order.

## I paid and got nothing

Go in order, and stop where it breaks. Do not refund first. A full refund closes the order.

<!-- only: postgres -->

As the owner role:

```sql
SELECT id, action, status, email, page, checkout_session_id, payment_id, job_id, created_at, paid_at FROM orders WHERE id = '<order-id>' OR checkout_session_id = '<checkout-session-id>';
SELECT name, details, created_at FROM order_events WHERE order_id = '<order-id>' ORDER BY id;
SELECT name, status, failure, created_at, finished_at FROM jobs WHERE name = 'sync_stripe' AND strpos(cause, '<event-or-session-id>') > 0 ORDER BY created_at;
SELECT status, failure, created_at, finished_at FROM jobs WHERE name = 'repair_orders' ORDER BY created_at DESC LIMIT 5;
SELECT jobs.name, jobs.status, jobs.failure, jobs.held, jobs.run_after, job_steps.name AS step, job_steps.tries FROM jobs JOIN job_steps ON job_steps.job_id = jobs.id WHERE jobs.id = (SELECT job_id FROM orders WHERE id = '<order-id>') ORDER BY job_steps.position;
```

<!-- end -->

<!-- only: d1 -->

```sh
vp exec cf d1 query <database-id> --sql "SELECT id, action, status, email, page, checkout_session_id, payment_id, job_id, created_at, paid_at FROM orders WHERE id = '<order-id>' OR checkout_session_id = '<checkout-session-id>'"
vp exec cf d1 query <database-id> --sql "SELECT name, details, created_at FROM order_events WHERE order_id = '<order-id>' ORDER BY id"
vp exec cf d1 query <database-id> --sql "SELECT name, status, failure, created_at, finished_at FROM jobs WHERE name = 'sync_stripe' AND instr(cause, '<event-or-session-id>') > 0 ORDER BY created_at"
vp exec cf d1 query <database-id> --sql "SELECT status, failure, created_at, finished_at FROM jobs WHERE name = 'repair_orders' ORDER BY created_at DESC LIMIT 5"
vp exec cf d1 query <database-id> --sql "SELECT jobs.name, jobs.status, jobs.failure, jobs.held, jobs.run_after, job_steps.name AS step, job_steps.tries FROM jobs JOIN job_steps ON job_steps.job_id = jobs.id WHERE jobs.id = (SELECT job_id FROM orders WHERE id = '<order-id>') ORDER BY job_steps.position"
```

<!-- end -->

1. **Find the order.** The buyer's link has the order ID. In Stripe, the Checkout session's `client_reference_id` is the order ID.
2. **Read the status and events.**
   - `open`: no payment yet. Go to step 3.
   - `paid`: go to step 5.
   - `expired`: the buyer never paid. Nothing was taken.
   - `refunded` or `disputed`: the money went back, or the bank holds it. This is on purpose.
   - Event `order.second_payment`: the buyer paid twice. Refund the second payment in Stripe.
3. **Check the session in Stripe.** Is it complete and paid, with the same amount? Bank debits can take days.
4. **Paid in Stripe, `open` here.** Check the webhook deliveries in Stripe. A 400 means the webhook secret is wrong. Fix it, then **Resend** the event. Check the `sync_stripe` and `repair_orders` rows too. The log's `error_name` helps: `StripeRefused/401/...` is a wrong key, `StripeRefused/403/...` is a missing right, and `PaymentMismatch` means Stripe's amount differs from the code's price, for example because of tax.
5. **Paid here.** Read the job that makes the thing:
   - `held`: a refund or dispute stops it. Wait.
   - `waiting` or `running`: it still works, or it retries at `run_after`.
   - `failed`: `failure` says why. **No tool starts a failed job again.** Fix the cause, tell the buyer, and refund. This is a gap in the app.
   - `done`: the thing is there. No row: the job is old and was deleted.
6. **The page says no.** `Orders.readPaid` answers `not-paid`, `order-closed` or `not-found`. `not-found` can also mean the buyer's data was erased.
7. **The mail.** A failed mail shows a `mail-` code in `failure`. `done` means Resend took it, not that it arrived. Check **Emails** in Resend. The app does not hear about bounces.
8. **Send the links again.** A buyer can ask on the page that calls `POST /api/public/orders/links`. It mails once a day. With sign-in on, a signed-in caller can run `resend_links`. With sign-in off, send the link yourself, only to the address on the order.

**Never:**

- Set an order to `paid` by hand. Only Stripe's answer may do that.
- Ask the buyer to pay again, or charge them again.
- Accept a screenshot as proof. Check in Stripe.

## Restore drill record

`docs/database.md` has the restore steps under "Try a restore before you need it". Restore once before you go live, then once a year. Keep real records out of this repo. Copy the table to your own notes, one row for each drill.

| Question                          | Answer |
| --------------------------------- | ------ |
| Date                              |        |
| Which backup, and from when       |        |
| How long it took, start to end    |        |
| How much data was lost, in time   |        |
| What you checked after            |        |
| What went wrong, and what you did |        |
| Who did it                        |        |
| When the next one is              |        |
