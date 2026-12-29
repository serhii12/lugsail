# Database

How to choose a database, set it up, get data back after a mistake, and design a table. The commands of the first deploy are in `docs/deploy.md`.

<!-- only: template -->

That guide is for Cloudflare. The one for your own server is `own-server/docs/deploy.md`. In a project for your own server, it is the one at `docs/deploy.md`.

<!-- end -->

<!-- only: template -->

## Choose

| Question                   | Postgres                                                                       | D1                                                    |
| -------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------- |
| Who is it for?             | Most apps. Take it if you are not sure                                         | A small app, an internal tool, or one with one tenant |
| What keeps tenants apart?  | The database itself, and the code                                              | Only the code and the tests                           |
| How many queries at once?  | Many                                                                           | One at a time                                         |
| How big can it get?        | As big as your plan                                                            | 10 GB, and it cannot grow past that                   |
| Where can the app run?     | On Cloudflare, or on your own server                                           | On Cloudflare only                                    |
| What accounts do you need? | On Cloudflare, also a database host. On your own server, none for the database | Cloudflare                                            |
| Who else can host it?      | Any host with Postgres 15 or newer                                             | Nobody. Only Cloudflare has D1                        |

A project has one of the two. Pick with `--db` when you make it. A project for your own server always has Postgres, in a container next to the app.

<!-- end -->

## What an idle app costs

Per month, with no visitors, so only the jobs run. The prices are from the linked pages, read on 29 December 2026. They leave out tax, the domain and every other service. Nobody measured this on a real account.

<!-- only: cloudflare -->

Workers Paid is [$5 for the whole account](https://developers.cloudflare.com/workers/platform/pricing/), and each app needs it. It includes 10 million requests and 30 million ms of CPU time. 20 apps with a run each minute make 864,000 runs. Assumption: a run takes less than 34 ms of CPU time, so nothing comes on top.

<!-- end -->

<!-- only: d1 -->

| Setup              | 1 idle app | 20 idle apps |
| ------------------ | ---------- | ------------ |
| Cloudflare with D1 | $5         | $5           |

D1 [bills for rows, not for hours](https://developers.cloudflare.com/d1/platform/pricing/), and the plan includes 25 billion rows read and 50 million written. Assumption: a run of the jobs reads about 100 rows and writes about 10, and all databases together stay under 5 GB.

<!-- end -->

<!-- only: cloudflare, postgres -->

| Setup                                                | 1 idle app | 20 idle apps |
| ---------------------------------------------------- | ---------- | ------------ |
| Fixed price: PlanetScale PS-5, one node              | $10        | $105         |
| A host that sleeps: Neon Launch, jobs every hour     | About $7   | About $37    |
| The same host, jobs every minute, so it never sleeps | About $24  | About $387   |

- **PlanetScale:** one PS-5 node is [$5](https://planetscale.com/docs/postgres/pricing), with 10 GB of disk and 10 GB of traffic out. No second node takes over when it fails. With that, it is $15.
- **Neon:** Launch is [$0.106 for each CU-hour](https://neon.com/pricing), and $0.35 for each GB stored, which is not in the table. It [sleeps after 5 minutes](https://neon.com/docs/introduction/scale-to-zero) with no query. Assumption: 0.25 CU, and a month of 720 hours. The hourly row also assumes that each run keeps it awake for 5 minutes. That is 15 CU-hours, and the free plan has 100 for each project.
- **It is not proved yet that a sleeping host really sleeps behind Hyperdrive,** which keeps connections open. Look at the hours in the bill of the host after the first days. If it does not sleep, the last row is what you pay.

`JOB_SCHEDULE` in `apps/app/settings.ts` says how often the jobs look at the database: `"every-minute"` or `"hourly"`. With `"hourly"`, a retry on an idle app runs at the first hourly run after its wait ends, so up to an hour late. A job from a request still runs at once, while its steps fit in the 25 seconds after that request. `docs/modules.md` has the rest, under "How jobs start".

<!-- end -->

<!-- only: own-server -->

| Setup                                       | 1 idle app | 20 idle apps |
| ------------------------------------------- | ---------- | ------------ |
| Your own server: Hetzner CPX12, in Helsinki | €9.99      | €199.80      |
| Your own server: DigitalOcean Basic         | $12        | $240         |

Both have 1 CPU and 2 GB of memory: [Hetzner](https://www.hetzner.com/cloud/regular-performance), where the same server is €11.99 in Germany, and [DigitalOcean](https://www.digitalocean.com/pricing/droplets). Assumption: 2 GB is enough for one idle app with its database, and each app has a server of its own. Nobody tried 20 apps on one server.

<!-- end -->

<!-- only: cloudflare, postgres -->

## Choose a Postgres host

The code is the same for each host. Only the address and the setup differ.

| Host        | Take it when                                                       | Know this first                                                         |
| ----------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| PlanetScale | You want a database only, with backups on from the first day       | The included backups go back 2 days. Set a longer schedule              |
| Supabase    | You know its dashboard, or want its other tools later              | It has a public Data API. Turn it off. Daily backups are for paid plans |
| Neon        | You want a copy of the database in a moment, to try something      | A role from its console skips row-level security. Use SQL               |
| Another one | You have one already. It needs Postgres 15 or newer and encryption | You check its backups yourself                                          |

## Set it up

These five things hold for every host. `docs/deploy.md` has the commands, and the address to use for each host.

1. **An owner role.** It runs the migrations and owns the tables. Only the deploy pipeline has its password.
2. **An app role**, `lugsail_app`. It owns nothing and has `NOBYPASSRLS`, so row-level security always holds for it. Make both roles with SQL, never in the console of the host. `deploy:check` refuses an app role that can do too much.
3. **Hyperdrive connects as the app role**, to the direct address. Never to a pooler, because Hyperdrive is one. The first `vp run deploy` makes the config, as step 4 of `docs/deploy.md` says.
4. **Query caching off.** It is [on by default](https://developers.cloudflare.com/hyperdrive/concepts/query-caching/) and can serve a read that is a minute old. `deploy:check` refuses it.
5. **Placement near the database.** A request makes several trips to it. Set the region in `database/postgres/cloudflare/binding.ts`, in the form [`aws:us-east-1`](https://developers.cloudflare.com/workers/configuration/placement/). It holds for requests only. The run that the schedule starts, for jobs, can be anywhere.

### PlanetScale

- Its first role, `postgres`, [has `BYPASSRLS`](https://planetscale.com/docs/postgres/connecting/roles), and PlanetScale says that an app should never use it. Use it once, to make the two roles.
- Cloudflare's own guide gives the role of Hyperdrive [the right to read and write all data](https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/postgres-database-providers/planetscale-postgres/). Do not do that here. The migrations give the app role what it needs, table by table.
- When you connect, the user name ends in a dot and the ID of the branch. In `CREATE ROLE` and `GRANT`, leave that part off.
- Port 5432 is direct. Port 6432 is a pooler, so do not use it.

### Supabase

- **Turn the Data API off.** Supabase can serve every table in `public` to any browser that has the public key. This app never uses that. In the dashboard, open the settings of the Data API and [turn **Enable Data API** off](https://supabase.com/docs/guides/api/securing-your-api). Then none of its addresses answers, whatever the rights on a table are.
- Then look for rights that are left. Run this as `lugsail_owner`, after the first migration. It must find no row:

```sql
SELECT grantee, table_name, privilege_type FROM information_schema.role_table_grants
WHERE table_schema = 'public' AND grantee IN ('PUBLIC', 'anon', 'authenticated', 'service_role');
```

- The role `postgres` [skips row-level security](https://supabase.com/docs/guides/database/postgres/roles). Use it once, to make the two roles. Cloudflare's guide shows a role with `GRANT postgres`. Do not copy that line.
- Give Hyperdrive the [direct connection](https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/postgres-database-providers/supabase/).
- Supabase signs its certificate itself. Download it [in the dashboard, under SSL Configuration](https://supabase.com/docs/guides/platform/ssl-enforcement), for the migrations and for Hyperdrive.

### Neon

- A role from the console, the API or the command line joins `neon_superuser`, which [has `BYPASSRLS`](https://neon.com/docs/manage/roles). A role made with SQL does not. Cloudflare's guide makes the role in the console. Use SQL.
- Give Hyperdrive the direct address. In the connection details, [turn connection pooling off](https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/postgres-database-providers/neon/).

### Hyperdrive and certificates

By default, Hyperdrive encrypts and [checks that a public authority signed the certificate](https://developers.cloudflare.com/hyperdrive/configuration/tls-ssl-certificates-for-hyperdrive/) of the database. Its page names a check of the host name only for `verify-full`, so do not count on that check in the default mode, which this app accepts.

The part "A root certificate of your own" in `docs/deploy.md` says when a host needs more.

## Backups and restore

| Host        | What you get                                                                                                                       | How far back                                                                                                                           | A restore goes to                                         |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| PlanetScale | [A backup every 12 hours](https://planetscale.com/docs/postgres/backups), and any moment since the oldest one, up to 5 minutes ago | 2 days. More with your own schedule                                                                                                    | A new branch. The old one stays                           |
| Supabase    | [A backup every day](https://supabase.com/docs/guides/platform/backups) on paid plans. Any moment, with an add-on                  | 7 days on Pro, 14 on Team, up to 30 on Enterprise                                                                                      | The same project, which is offline while it runs          |
| Neon        | [Any moment](https://neon.com/docs/introduction/branch-restore) in the history window                                              | [6 hours on Free, 1 day on the others](https://neon.com/docs/postgres/backup-restore/history-window). Up to 7 or 30 days if you set it | The same branch. The old state is kept as a backup branch |

What to do now:

- **PlanetScale:** add a schedule that keeps backups longer than 2 days. Deleting a branch or a database also ends access to its backups.
- **Supabase:** on the free plan, nothing on the backup page promises you a backup. Export the data yourself, or pay for a plan.
- **Neon:** make the history window longer in the settings of the project.

After a restore, some things are not as before:

- **PlanetScale** resets the passwords and has a new branch, so there is a new user name. It does not bring extensions back.
- **Supabase** does not keep the passwords of your own roles in a daily backup. Set them again for `lugsail_owner` and `lugsail_app`.
- **In both cases,** put the new values in Hyperdrive and in `DATABASE_OWNER_URL`. Then run `vp run deploy:check`.

<!-- end -->

<!-- only: own-server -->

## Set it up on your own server

The database is a Postgres in a container next to the app. [Slipway](https://github.com/serhii12/slipway) makes it. The deploy guide for your own server has the steps. This is what matters for the database:

- **Two roles.** `lugsail_owner` runs the migrations, in a container that ends after them. The app connects as `lugsail_app`, which owns nothing and cannot skip row-level security. `/up` answers 503 when that role can do too much.
- **The certificate is checked** on each connection, against the one in `DATABASE_CA`. A new server has a new certificate, so change the value then.
- **One pool of 10 connections** for the requests and the jobs. There is no pooler and no cache between the app and the database.
- **One machine holds both.** When the server is gone, the database is gone with it. Only the backups are somewhere else.

## Backups and restore on your own server

- **What you get:** a dump of the database each night, encrypted, in a storage bucket at Cloudflare. After a loss, you can lose up to a day of writes. There is no way back to an exact moment.
- **How far back:** 42 days, if you do not change [the setting in Slipway](https://github.com/serhii12/slipway/blob/main/infra/modules/r2-backups/variables.tf). Nobody can delete a dump in its first 35 days, not even with the key that writes the backups.
- **How to restore:** by hand, with [Slipway's steps](https://github.com/serhii12/slipway/blob/main/docs/restore.md). It goes into a new database first. The swap comes after a check, and the old database stays until you delete it. Visitors see a maintenance page during the swap.
- **A test each month:** `restore-drill.yml` restores the newest dump and compares it. It runs only after you move it to `.github/workflows/`, as the deploy guide for your own server says. Start it once by hand after the first night.
- **Keep the private key of the backups somewhere else too.** Without it, no dump can be read.

<!-- end -->

<!-- only: d1 -->

## Limits of D1

Cloudflare's page has [all of them](https://developers.cloudflare.com/d1/platform/limits/). These are the ones that you may meet:

- **10 GB for a database** on the paid plan, and it cannot be raised. 500 MB on the free plan.
- **One query at a time.** With queries of 1 ms, that is about 1,000 in a second. With queries of 100 ms, it is 10. When too many wait, D1 answers with an error.
- **2 MB for a row**, and for one text in it.
- **100 values in one query.** Split a long list.
- **30 seconds for a query**, and for a whole batch.
- **It does not keep tenants apart.** Each statement has to name the tenant. `AGENTS.md` has the rule, and a test holds it.

## Backups and restore

D1 keeps its history by itself. It is called [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/). You can go back to any minute of the last 30 days on the paid plan, or 7 on the free one.

**A restore replaces the database in place**, and stops the queries that run. So write down where you are first. In `apps/app`:

```sh
vp exec cf d1 time-travel get-bookmark <database-id>
vp exec cf d1 time-travel restore <database-id> --timestamp <time>
```

The time looks like `2026-12-26T09:30:00Z`. To undo the restore, run the second command again with `--bookmark <bookmark>` in place of the time.

Each deploy prints the restore command for the moment before its migrations. Look at the step "Apply migrations". A restore also undoes every write after that moment.

### A copy somewhere else

Time Travel goes back 30 days at most, and stays in the same Cloudflare account. For anything else, export a copy. `cf` has [no command for it yet](https://developers.cloudflare.com/d1/best-practices/import-export-data/), so use Wrangler:

```sh
npx wrangler d1 export <database-name> --remote --output=<file>.sql
```

- **An export blocks the database while it runs.** The app cannot use it in that time, so do it when few people are there.
- **The file holds all your data**, readable by anyone who has it. Keep it encrypted, and never in the repo.
- **Try it once.** Load it into a new, empty database, never into the one in use: `npx wrangler d1 execute <new-database-name> --remote --file=<file>.sql`.

To do this on a schedule, Cloudflare shows [how to export to R2](https://developers.cloudflare.com/workflows/examples/backup-d1/). It blocks the database in the same way.

<!-- end -->

## Try a restore before you need it

A backup that nobody restored is a hope. Do it once before you go live, and once a year after that. `docs/launch.md` has it on the list.

1. After the last backup, write down the time and add a row that you can find again.
2. Restore to a state from before the row.
3. Look: the row is gone, and the rest is there.
4. Write down how long it took and what you had to fix by hand.

## Design a table

1. **Index what you query.** Look at each `WHERE` and `ORDER BY` in the store, and give it an index that starts with those columns.
2. **Use a partial index for a small, busy part of a table.** `jobs_due` holds only the jobs that wait. So it stays small while the finished ones pile up.
3. **Keep money as a whole number in the smallest unit**, with its currency in another column. 12.00 USD is `1200` and `usd`. Stripe sends and takes the same.
4. **Let the database refuse what must not exist**, with a constraint. Code has bugs, and a constraint is checked every time.
5. **Name the owner of each row:** `tenant_id`, `owner_id` or `user_id`. If there is none, say why in the comment of the table.

<!-- only: postgres -->

Checks hold three more rules, under "On Postgres" in `AGENTS.md`: the types to use for a column (rule 6), an index for each foreign key (rule 7), and what null means in a unique index (rule 8). When one fails, it says what to write.

<!-- end -->

## Place data by how it is read

Ask who reads it, and how they prove that they may.

- **A tenant table** is for what a team or a person owns behind a sign-in: projects, notes, settings. It has a `tenant_id`. Every read goes through the role of the caller.
- **A public table with a `PublicId`** is for what has no account: an order, a shared result. Whoever has the ID may read the row. So put in it only what that person may see, and keep the ID out of paths and logs.
- **Never in the database:**
  - Passwords, and the keys of other services. The sign-in provider has the first. Secrets of the host hold the second.
  - Session tokens. Keep only a hash.
  - Card numbers. Stripe has them.
  - Files. Keep them in file storage, and only their name and size here.
  - What you do not need. An answer that never reaches the server cannot leak. `docs/build-an-app.md` shows how.
