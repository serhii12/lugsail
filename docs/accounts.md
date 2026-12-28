# People and their accounts

The app keeps no passwords, no email and no name. The sign-in provider says who someone is. The app makes a user ID of its own, and the table `identities` says which one belongs to which (`issuer`, `subject`). The subject is the ID that the provider has for the person, the `sub` in its tokens. Every other table holds only our ID.

## When a person leaves

A session ends after 8 hours without a request, and 7 days after the sign-in at the latest. The app does not ask the provider again before that. So a person who is only disabled there keeps their access for up to 7 days.

1. Disable the person at the sign-in provider first. If not, they sign in again. While `SIGN_IN` has two providers, disable them at **both**: each one can let them in, and the API takes the tokens of both.
2. End their sessions, with the command below. The next request of each browser gets a 401.
3. Take them out of the tenants that they share, with `remove_member` or `remove_owner`.

The user ID is `user_id` in the log. From the ID that the person has at the provider, find it with:

```sql
SELECT user_id FROM identities WHERE issuer = '<issuer>' AND subject = '<ID at the provider>'
```

<!-- only: postgres -->

```sh
psql "$DATABASE_OWNER_URL" -c "DELETE FROM sessions WHERE user_id = '<user-id>'"
```

<!-- end -->

<!-- only: d1 -->

On D1, run this in `apps/app`:

```sh
vp exec cf d1 query <database-id> --sql "DELETE FROM sessions WHERE user_id = '<user-id>'"
```

<!-- end -->

This does not end an access token. The API takes it until it expires, so let the provider give out short ones.

A person who lost a device, or whose cookie was stolen, does it without you: `DELETE /api/v1/sessions` ends all their sessions, the one that asks too.

## Changing the sign-in provider

The user IDs stay, so no other table changes. Both providers work side by side for a while. Below, A is the old provider and B the new one.

Each entry of `SIGN_IN` in `settings.ts` is one provider. The API takes tokens of all of them. The browser signs in at the first, and `AUTH_CLIENT_SECRET` is the secret of that one. `registration` says who may come in: `open` makes a user for each new person, and `linked` refuses everyone who was not tied to a user before.

**The app never ties two identities by an equal email.** Whoever can set an email at one provider could then take the account of someone else. Only the statement in step 3 ties them.

1. Export the people from A, with their ID at A and their email. Outside of the app, join that list with `identities`, on the issuer of A and the ID at A. Now you have our user ID beside each email. The email only carries it from one export to the other.
2. Create the people at B from that list, and keep our user ID beside each one there. Read back the pairs: our user ID, and the ID at B.
3. Add B as the second entry, with `linked`, and deploy. Then tie the pairs, as the role that owns the tables:
   - A second person compares each pair with the two exports: the same email at A and at B. No query can see that two people were swapped.
   - Run the check of the pairs below. It must find nobody. Only then run the statement that ties them.
   - Set `scopes` of B to the names that B writes into its tokens, in the same deploy. With the names of A, each token of B gets a 403.
   - Call `GET /api/v1/me` and `GET /api/v1/tenants` for a test account, with a token of A and one of B. The answers must be the same, but for the client in `agent`.
4. The flip. Keep it short, because nobody new can sign up during it.
   - Set A to `linked` and deploy. Now both are `linked`.
   - Do steps 1 to 3 again for the people who came since.
   - Run the check for missing people below. It must find nobody.
   - Put B first, and leave it `linked`. Set `AUTH_CLIENT_SECRET` to the secret of B, and deploy. Sessions from before go on. A sign-in that is under way at that moment fails, and the person starts again.
   - Sign in with the test account in a browser, and compare the same two answers again.
   - Look in the log for `auth_error` with `not-linked`, and tie who is there. Run the check for missing people a last time. Only when it finds nobody, set B to `open` and deploy.
5. Move the agents to tokens of B. First sign in with the test account in a browser, and compare its `userId` from `GET /api/v1/me` with the one of an agent of that account. If they differ, B gives an agent another `sub`, and each agent would get an account of its own. Each client of the MCP door has to sign in again: the metadata of the door lists every provider, in the order of `SIGN_IN`, and the client chooses one. Each client has a new ID at B, but `agent_client_id` in `audit_events` keeps the old ones, so keep a list of both. `auth_provider` in the log shows who still uses A: it is the start of the SHA-256 of the issuer, from `printf %s '<issuer>' | shasum -a 256 | cut -c1-8`.
6. Take A out and deploy. Its tokens get a 401 from then on. Its rows stay.

While B is `linked`, someone who was missed only sees that the sign-in failed, and you can still tie them. **Once B is `open`, the same person gets a new and empty account**, and the statement below refuses to tie them. That is why B stays `linked` until nobody is missing.

To go back before step 6, put the old list and the old secret back. The ties stay. Someone who first came at B has no account at A, so export those people the other way first.

An ID can hold an apostrophe. In each statement here, write it two times: `person|o'hara` becomes `'person|o''hara'`.

The check of the pairs, before you tie them, with one line for each person. It lists a pair whose user never came through A, a pair with someone who is tied to B already, and a user or an ID that is in the list two times:

```sql
WITH pairs (user_id, subject) AS (
  VALUES
    ('<user-id>', '<ID at B>')
)
SELECT user_id, subject FROM pairs AS wrong
WHERE NOT EXISTS (
  SELECT 1 FROM identities WHERE issuer = '<issuer of A>' AND user_id = wrong.user_id
) OR EXISTS (
  SELECT 1 FROM identities
  WHERE issuer = '<issuer of B>' AND (user_id = wrong.user_id OR subject = wrong.subject)
) OR 1 < (
  SELECT count(*) FROM pairs WHERE user_id = wrong.user_id OR subject = wrong.subject
);
```

The statement of step 3, with the same lines:

```sql
WITH pairs (user_id, subject) AS (
  VALUES
    ('<user-id>', '<ID at B>')
)
INSERT INTO identities (issuer, subject, user_id, link_note)
SELECT '<issuer of B>', subject, user_id, '<who checked it>' FROM pairs;
```

It writes all lines or none. A row can never be changed or removed later, so a wrong tie stays.

**When it stops because a subject is there already, nothing was written. Do not run it again, and do not only take that line out.** The person came to B while B was `open`, and has two accounts. Look at what each one holds, and ask the person. Then choose, with a second person: go back to a backup from before B was `open`, or write a repair for this one case, and try it on a copy first. The app has no way to join two accounts.

The check for missing people. It lists everyone who came through A and is not tied to B:

```sql
SELECT subject, user_id FROM identities AS missing
WHERE issuer = '<issuer of A>' AND NOT EXISTS (
  SELECT 1 FROM identities WHERE issuer = '<issuer of B>' AND user_id = missing.user_id
);
```

Someone who left, and whom you did not create at B, stays on this list. Compare it with the people that you left out on purpose.

As a last look, this lists the ties to a user who does not exist. It must find nobody:

```sql
SELECT subject, user_id FROM identities AS tie
WHERE link_note IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM identities AS own WHERE own.user_id = tie.user_id AND own.link_note IS NULL
);
```

A new `clientId` can be a change of provider too: some providers give each client its own ID for a person.

### An example: from Clerk to a Better Auth that you host

Read in their docs on 26 Dec 2026, and the parts on Better Auth again on 27 Dec 2026, for its version 1.7.32. **Never run by us.** Try it with a test account first.

Where it runs:

- Better Auth is a library, so it becomes a small service of its own, on its own subdomain and with its own database.
- It needs the plugin [`@better-auth/oauth-provider`](https://www.better-auth.com/docs/plugins/oauth-provider), the [JWT plugin](https://www.better-auth.com/docs/plugins/jwt) and, for codes by mail, the [email OTP plugin](https://www.better-auth.com/docs/plugins/email-otp).
- It has no sign-in page. You make one, and name it in the settings of the provider plugin.

<!-- only: cloudflare -->

Do not put it inside the Worker of the app: a Worker [cannot fetch another one in its own zone](https://developers.cloudflare.com/workers/observability/errors/) without a special flag, and the sign-in of the app fetches the provider.

<!-- end -->

What it does not do by itself:

- **Access tokens that the API can read.** They are [opaque](https://www.better-auth.com/docs/plugins/oauth-provider/resource-server#jwt-or-opaque-tokens), and the API refuses them, until the request names a [resource](https://www.better-auth.com/docs/plugins/oauth-provider/tokens#resources). List the audience of `SIGN_IN` as a resource, link each client to it, and let each agent send it in its request.
- **Session tokens that do not pass as access tokens.** Turn off the [token route and the header of the JWT plugin](https://www.better-auth.com/docs/plugins/oauth-provider), as their guide shows.
- **No sign-up while B is `linked`.** The email OTP plugin makes a new person by itself. Turn that off until the flip.

Its entry in `SIGN_IN`: copy the issuer and the address of the keys from its discovery page, letter by letter. Set `idTokenAlgorithm` to `EdDSA`, which is its default, and `scopes` to the names that you give to its scopes.

What Clerk gives you: the [export in its dashboard](https://clerk.com/docs/deployments/exporting-users) has the ID, the email and the password hash of each person. The exports of its API and its command line have no hashes. With codes by mail, there is no password to move.

A ready-made provider with its own sign-in pages, such as Keycloak, Authentik or Ory, fits the same steps and is less to build.

## A project from before scopes

When agents use the app already, read "When agents use the app already" in `docs/agents.md` before you deploy. Without its steps, their tokens get a 403.

## A project from before our own user IDs

Skip this when nobody had signed in before the table `identities` came. Until then, `user_id` was the ID at the provider. The new release finds nobody by it, so everyone would start with an empty account.

It makes a user ID for each old one, and puts it in `members.user_id` and `tenants.personal_of`. It ends all sessions, and forgets the sign-ins under way and the idempotency keys, whose saved answers hold old IDs too.

`audit_events` never changes. It keeps the old IDs, in `user_id` and also in `details`, where a change of a member names that member. To read them, look the old ID up as `subject` in `identities`.

**This needs a time when the app is off. It is not safe while the old release runs.** The old release still takes tokens, makes workspaces and starts sessions with the ID of the provider. What it writes after the conversion belongs to nobody.

1. Try all of it on a copy of the database first.
2. Tell the people, and stop the agents. A call that an agent sent before and sends again after runs a second time, because its key is gone. So let each one finish first.
3. Stop the old release, everywhere, as the lines after this list say. Nothing may answer at `/version.json`, and the log must have no new line for 15 minutes, because one run of the jobs can take that long.
4. Make a backup now, and restore it once into another database. `docs/database.md` says how.
5. Run the check of the old IDs below. It lists the ones that the new release refuses, because they hold more than plain ASCII or are too long. Those people could never sign in again. If it finds one, start the old release again, and decide what happens with each of them before you try a second time.
6. Add the file below as the next migration, after the one that makes `identities`, and put in your issuer exactly as in `SIGN_IN`. Deploy both together with the new release. Only the new release may start.
7. Before you tell the people: run the check of the new IDs below, which must find nobody. Sign in with a test account that had a tenant, and see it.

<!-- only: cloudflare -->

To stop it in step 3, take the domain and the cron trigger off the Worker in the dashboard. The deploy puts both back.

<!-- end -->

<!-- only: own-server -->

To stop it in step 3, stop the containers of the app on the server. The deploy starts the new ones.

<!-- end -->

To go back, stop the new release, restore the backup of step 4, and only then start the old one. **Never go back with the code alone**: the old release finds nobody by the new IDs, and gives each person an empty account. The restore also takes away what people did since step 6, so decide early.

<!-- only: postgres -->

On Postgres, row-level security hides the rows from the owner role too, so without the first two lines the updates would change nothing and report no error.

```sql
-- allow: only until the end of this transaction
ALTER TABLE members NO FORCE ROW LEVEL SECURITY;
-- allow: only until the end of this transaction
ALTER TABLE tenants NO FORCE ROW LEVEL SECURITY;

-- allow: every person from before gets a user ID of ours
INSERT INTO identities (issuer, subject, user_id)
SELECT '<issuer>', old.subject, gen_random_uuid()::text
FROM (
  SELECT user_id AS subject FROM members
  UNION SELECT personal_of FROM tenants WHERE personal_of IS NOT NULL
) AS old;

-- allow: the new release finds people by the new ID only
UPDATE members SET user_id = identities.user_id FROM identities
WHERE identities.issuer = '<issuer>' AND identities.subject = members.user_id;
-- allow: together with the members
UPDATE tenants SET personal_of = identities.user_id FROM identities
WHERE identities.issuer = '<issuer>' AND identities.subject = tenants.personal_of;

-- allow: people sign in again
DELETE FROM sessions;
-- allow: a sign-in under way starts again
DELETE FROM login_attempts;
-- allow: the keys belong to the old IDs
DELETE FROM idempotency_keys;

-- allow: Postgres changes no table while a check of its rows still waits for the commit
SET CONSTRAINTS ALL IMMEDIATE;
-- allow: as it was before this file
ALTER TABLE members FORCE ROW LEVEL SECURITY;
-- allow: as it was before this file
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
```

The two checks open the tables in the same way, and `ROLLBACK` closes them again. Run them as the role that owns the tables, with the app off. The check of the old IDs, for step 5:

```sql
BEGIN;
ALTER TABLE members NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tenants NO FORCE ROW LEVEL SECURITY;
SELECT refused.subject FROM (
  SELECT user_id AS subject FROM members
  UNION SELECT personal_of FROM tenants WHERE personal_of IS NOT NULL
) AS refused
WHERE refused.subject COLLATE "C" !~ '^[ -~]{1,255}$';
ROLLBACK;
```

The check of the new IDs, for step 7:

```sql
BEGIN;
ALTER TABLE members NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tenants NO FORCE ROW LEVEL SECURITY;
SELECT unknown.user_id FROM (
  SELECT user_id FROM members
  UNION SELECT personal_of FROM tenants WHERE personal_of IS NOT NULL
) AS unknown
WHERE NOT EXISTS (SELECT 1 FROM identities WHERE identities.user_id = unknown.user_id);
ROLLBACK;
```

<!-- end -->

<!-- only: d1 -->

On D1, the trigger `members_final` refuses the update, so the file drops it and makes it again.

```sql
-- allow: every person from before gets a user ID of ours, a random UUID
INSERT INTO identities (issuer, subject, user_id)
SELECT '<issuer>', old.subject,
  lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2)))
  || '-4' || substr(lower(hex(randomblob(2))), 2)
  || '-' || substr('89ab', 1 + abs(random() % 4), 1) || substr(lower(hex(randomblob(2))), 2)
  || '-' || lower(hex(randomblob(6)))
FROM (
  SELECT user_id AS subject FROM members
  UNION SELECT personal_of FROM tenants WHERE personal_of IS NOT NULL
) AS old;

-- allow: it comes back at the end of this file
DROP TRIGGER members_final;
-- allow: the new release finds people by the new ID only
UPDATE members SET user_id = identities.user_id FROM identities
WHERE identities.issuer = '<issuer>' AND identities.subject = members.user_id;
-- allow: together with the members
UPDATE tenants SET personal_of = identities.user_id FROM identities
WHERE identities.issuer = '<issuer>' AND identities.subject = tenants.personal_of;
-- allow: as it was before this file
CREATE TRIGGER members_final BEFORE UPDATE ON members
BEGIN
  SELECT RAISE(ABORT, 'A role never changes. Remove the member and add them again.');
END;

-- allow: people sign in again
DELETE FROM sessions;
-- allow: a sign-in under way starts again
DELETE FROM login_attempts;
-- allow: the keys belong to the old IDs
DELETE FROM idempotency_keys;
```

The check of the old IDs, for step 5:

```sql
SELECT refused.subject FROM (
  SELECT user_id AS subject FROM members
  UNION SELECT personal_of FROM tenants WHERE personal_of IS NOT NULL
) AS refused
WHERE refused.subject GLOB '*[^ -~]*' OR length(refused.subject) NOT BETWEEN 1 AND 255;
```

The check of the new IDs, for step 7:

```sql
SELECT unknown.user_id FROM (
  SELECT user_id FROM members
  UNION SELECT personal_of FROM tenants WHERE personal_of IS NOT NULL
) AS unknown
WHERE NOT EXISTS (SELECT 1 FROM identities WHERE identities.user_id = unknown.user_id);
```

<!-- end -->
