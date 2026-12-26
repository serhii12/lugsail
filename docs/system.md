# What the system can do

This page is generated from the actions in the code. Do not edit it. Change the action, then run `node apps/app/scripts/system-map.ts`.

- **Who may**: roles are roles in one tenant. **anyone** needs no account, so read those rows twice in a review.
- **Needs a person**: only a signed-in person in a browser can do it. An agent, a script or any other software is refused with `needs-confirmation`.
- **Can refuse with**: the reasons this action can say no. Every action also refuses a wrong input with `invalid-input`. One that is not for anyone refuses a caller who is not signed in with `unauthenticated`. One with roles refuses someone outside the tenant with `not-found`, and another role with `forbidden`. A call that brings an idempotency key can also get one of `idempotency-key-required`, `idempotency-key-in-use`, `idempotency-key-reused`, the first when the key is malformed.
- **Records**: the event that the change leaves in the audit log.

There are no features yet.
