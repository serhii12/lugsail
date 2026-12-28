# What the system can do

This page is generated from the actions in the code. Do not edit it. Change the action, then run `node apps/app/scripts/system-map.ts`.

- **Who may**: roles are roles in one tenant. **anyone** needs no account, so read those rows twice in a review.
- **Needs a person**: only a signed-in person in a browser can do it. An agent, a script or any other software is refused with `needs-confirmation`.
- **Can refuse with**: the reasons this action can say no. Every action also refuses a wrong input with `invalid-input`. One that is not for anyone refuses a caller who is not signed in with `unauthenticated`, software whose token names no client with `client-required`, and software whose token lacks the scope with `insufficient-scope`. One with roles refuses someone outside the tenant with `not-found`, and another role with `forbidden`. A call that brings an idempotency key can also get one of `idempotency-key-required`, `idempotency-key-in-use`, `idempotency-key-reused`, the first when the key is malformed.
- **Records**: the event that the change leaves in the audit log.

## The idempotency key

Send it in the `idempotency-key` header of a write. A retry with the same key then does not do the work twice.

- A key belongs to one call. Make a new one for each new call, and use it again only to retry that call.
- For an action that **anyone** may run, the key must be a random UUID that the caller makes, such as from `crypto.randomUUID()`. Whoever has the key gets the answer, so keep it secret.
- After a 409 with `idempotency-key-in-use`, send the same call with the same key again after the number of seconds in `Retry-After`. The client in `src/client/api.ts` gives that number as `retryAfterSeconds`, and never retries a write on its own.
- For 24 hours, a retry gets the first answer. After that, an action that needs a key still does not run twice, but the answer shows the thing as it is by then.

## Auth

| Action                | Route                     | What it does                                                                                             | Who may          | Needs a person | Can refuse with | Records |
| --------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------- | -------------- | --------------- | ------- |
| `sign_out_everywhere` | `DELETE /api/v1/sessions` | End every browser session of the caller, this one too, while access tokens stay valid until they expire. | anyone signed in | no             | nothing more    | nothing |

## Jobs

| Action     | Route                  | What it does                                      | Who may    | Needs a person | Can refuse with | Records |
| ---------- | ---------------------- | ------------------------------------------------- | ---------- | -------------- | --------------- | ------- |
| `read_job` | `GET /api/public/jobs` | Show how far a job got, to anyone who has its ID. | **anyone** | no             | `not-found`     | nothing |

## Members

| Action          | Route                                                | What it does                                                                                | Who may              | Needs a person | Can refuse with                                                                                                        | Records          |
| --------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------- | -------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------- |
| `list_members`  | `GET /api/v1/tenants/{tenantId}/members`             | List who belongs to the tenant, a page at a time.                                           | owner, admin, member | no             | nothing more                                                                                                           | nothing          |
| `add_member`    | `POST /api/v1/tenants/{tenantId}/members`            | Add someone to the tenant as an admin or a member.                                          | owner, admin         | no             | `already-member`, `idempotency-key-reused`, `idempotency-key-required`, `idempotency-key-in-use`                       | `member.added`   |
| `add_owner`     | `POST /api/v1/tenants/{tenantId}/owners`             | Add someone to the tenant as an owner, which only an owner may do.                          | owner                | yes            | `already-member`, `idempotency-key-reused`, `needs-confirmation`, `idempotency-key-required`, `idempotency-key-in-use` | `member.added`   |
| `remove_member` | `DELETE /api/v1/tenants/{tenantId}/members/{userId}` | Remove an admin or a member from the tenant, but never an owner.                            | owner, admin         | no             | `is-owner`                                                                                                             | `member.removed` |
| `remove_owner`  | `DELETE /api/v1/tenants/{tenantId}/owners/{userId}`  | Remove an owner from the tenant, which only an owner may do, and never the last one.        | owner                | yes            | `last-owner`, `personal-workspace`, `needs-confirmation`                                                               | `member.removed` |
| `leave_tenant`  | `POST /api/v1/tenants/{tenantId}/leave`              | Leave the tenant as an admin or a member, while an owner uses remove_owner on their own ID. | admin, member        | no             | nothing more                                                                                                           | `member.left`    |

## Orders

| Action         | Route                           | What it does                                                   | Who may    | Needs a person | Can refuse with                                                                                    | Records |
| -------------- | ------------------------------- | -------------------------------------------------------------- | ---------- | -------------- | -------------------------------------------------------------------------------------------------- | ------- |
| `read_order`   | `GET /api/public/orders`        | Show whether an order is paid.                                 | **anyone** | no             | `not-found`                                                                                        | nothing |
| `resend_links` | `POST /api/public/orders/links` | Mail the links of paid orders to the address used at Checkout. | **anyone** | no             | `bot-check-failed`, `idempotency-key-required`, `idempotency-key-in-use`, `idempotency-key-reused` | nothing |

## Tenants

| Action          | Route                              | What it does                                                                                             | Who may              | Needs a person | Can refuse with                                                                | Records          |
| --------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------- | -------------- | ------------------------------------------------------------------------------ | ---------------- |
| `list_tenants`  | `GET /api/v1/tenants`              | List the tenants that the caller belongs to, a page at a time, and make a personal one if there is none. | anyone signed in     | no             | nothing more                                                                   | nothing          |
| `create_tenant` | `POST /api/v1/tenants`             | Make a tenant, with the caller as its owner.                                                             | anyone signed in     | no             | `idempotency-key-reused`, `idempotency-key-required`, `idempotency-key-in-use` | `tenant.created` |
| `read_tenant`   | `GET /api/v1/tenants/{tenantId}`   | Read the name and the version of the tenant.                                                             | owner, admin, member | no             | nothing more                                                                   | nothing          |
| `rename_tenant` | `PATCH /api/v1/tenants/{tenantId}` | Give the tenant another name, unless someone changed it after the caller read it.                        | owner, admin         | no             | `version-conflict`                                                             | `tenant.renamed` |

# What it sells

Nothing. No action has a price.

With `PAYMENTS` set to null in `settings.ts`, the app does not have these: `resend_links`, `send_order_links`, `repair_orders`.

# What runs in the background

Work that runs after the answer, one step at a time. A step that fails runs again alone, at most 8 times in a day.

| Job                      | What it does                                                                   | Steps, and the limit of each try                    | Starts                        |
| ------------------------ | ------------------------------------------------------------------------------ | --------------------------------------------------- | ----------------------------- |
| `purge_sessions`         | Delete the sessions that ended by themselves.                                  | `purge` 10 s                                        | by itself, every 1440 minutes |
| `purge_sign_ins`         | Delete the sign-ins that nobody finished.                                      | `purge` 10 s                                        | by itself, every 60 minutes   |
| `purge_idempotency_keys` | Delete the idempotency keys that are older than a day, with their answers.     | `purge` 10 s                                        | by itself, every 60 minutes   |
| `purge_orders`           | Delete the orders that never got a place to pay, after 25 hours.               | `purge` 10 s                                        | by itself, every 60 minutes   |
| `purge_jobs`             | Delete the jobs that ended more than 30 days ago.                              | `purge` 10 s                                        | by itself, every 1440 minutes |
| `send_email`             | Write one mail and send it.                                                    | `write_mail` 5 s, `send_mail` 15 s                  | with a change                 |
| `sync_stripe`            | Ask Stripe about one order and save what it says.                              | `ask_stripe` 15 s                                   | with a change                 |
| `send_order_links`       | Mail an address the links of what it paid for, when there is something.        | `write_mail` 5 s, `send_mail` 15 s                  | with a change                 |
| `repair_orders`          | Look again at open orders, refunds and disputes, in case a webhook never came. | `open_orders` 10 s, `refunds` 20 s, `disputes` 20 s | by itself, every 60 minutes   |

# The mails that it sends

| Mail          | What it is for                              |
| ------------- | ------------------------------------------- |
| `order_links` | Give a buyer the links to what they bought. |
