# People and their accounts

The app keeps no passwords. The sign-in provider says who someone is, and the app knows them by the user ID that the provider sends, the `sub`.

## When a person leaves

A session ends after 8 hours without a request, and 7 days after the sign-in at the latest. The app does not ask the provider again before that. So a person who is only disabled there keeps their access for up to 7 days.

1. Disable the person at the sign-in provider first. If not, they sign in again.
2. End their sessions, with the command below. The next request of each browser gets a 401.
3. Take them out of the tenants that they share, with `remove_member` or `remove_owner`.

The user ID is their `sub` at the provider, and `user_id` in the log.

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

**A change of `issuer` in `SIGN_IN` needs a migration of every account.** The database keeps the `sub` without its issuer, and a `sub` is unique only at one provider. After a change with no migration:

- A person whose new `sub` equals the old one of someone else gets that account, with its workspaces and roles.
- Everyone else starts with an empty account.
- Sessions from the old provider stay valid for up to 7 days.

The same holds for a new `clientId` at a provider that gives each client its own `sub` for a person.

Before the first sign-in at the new provider, stop sign-ins, make a list with the old and the new `sub` of each person, and write a migration that:

- replaces the ID in `members.user_id` and `tenants.personal_of`, together
- deletes every row of `sessions`, `login_attempts` and `idempotency_keys`

<!-- only: postgres -->

On Postgres, row-level security hides the rows from the owner role too, so a plain `UPDATE` changes nothing and reports no error. In the same migration, run `ALTER TABLE ... NO FORCE ROW LEVEL SECURITY` on `members` and `tenants` first, and `FORCE` it again at the end.

<!-- end -->

<!-- only: d1 -->

On D1, the trigger `members_final` refuses the update. Drop it in the same migration, and create it again at the end.

<!-- end -->

`audit_events` never changes, so it keeps the old IDs. Keep the list to read it. Try the migration on a copy of the database first.
