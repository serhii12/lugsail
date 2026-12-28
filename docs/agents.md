# Software that acts for a person

A script or an agent calls the API with an access token of your sign-in provider. It acts as the user of that token. This page says what the token needs, what it can do, how an agent uses the MCP door, and how to set it up at Clerk. `docs/cli.md` shows how to make a call.

## What a token needs

| Claim                                       | What the API wants                                                                                                            |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `iss`                                       | The `issuer` of an entry of `SIGN_IN` in `apps/app/settings.ts`, letter by letter                                             |
| `aud`                                       | The `audience` of that entry. The MCP door wants its own address, see below                                                   |
| `sub`                                       | The ID of the person, the same one as in the browser. If the provider sends another one, the agent gets an account of its own |
| `exp`                                       | A time in the future                                                                                                          |
| `client_id`, `azp`, `appid` or `cid`        | Which software it is: 1 to 512 visible ASCII characters with no space. An `https` address is fine                             |
| `scope` as a text, or `scp` as text or list | At least one of the two names in `scopes` of that entry                                                                       |

- Two of the client claims that differ, or one that does not fit, give a 401. So do a `scope` and an `scp` that disagree.
- A token that names no client can only run the actions for anyone, and ask who it is. Everything else is a 403 with `client-required`.
- `GET /api/v1/me` shows what the API sees: the user, the client, and `may`, which is `nothing`, `read` or `write`.

## What it can do

- **Read:** it can look at what its user may see.
- **Write:** it can also change what its user may change. Write includes read.
- **Neither:** a 403 with `insufficient-scope`. The header `WWW-Authenticate` names the scope that the call needs.

A scope never gives more than the role of the user. Some things take write also when they look like a read: an action that leaves an audit event, needs a key, costs money or needs a person.

`scopes: null` turns this off for one provider. Each of its tokens may then write.

**When agents use the app already**, their tokens have no scopes yet, and would get a 403 with `insufficient-scope`. So deploy with `scopes: null` first, and give each agent a token with scopes. When the old tokens have expired, set the names of the scopes and deploy again. A token must name its client from the first of these deploys on, also with `scopes: null`.

**What only a person can do.** Software always gets a 403 for an action that needs a person. A token that may only read is told `insufficient-scope`, because the action takes write. A token that may write is told `needs-confirmation`: it needs a person. `docs/system.md` marks these actions.

**How much.** Behind sign-in, each client of a user has its own count, of as many calls a minute as the person in the browser. The numbers are in `apps/app/hosting/limits.ts`. One busy agent stops neither the person nor another agent.

**What stays on record.** Each audit event has the client in `agent_client_id`. It is null for a person in a browser, and for each event from before that column. The log has only `agent_client`, the start of the SHA-256 of the client ID, from `printf %s '<client ID>' | shasum -a 256 | cut -c1-32`.

**A first call.** The first page of `GET /api/v1/tenants` makes a personal workspace for a caller who is in no workspace. Someone who was added to a shared one gets no other from it.

## The MCP door

An agent that speaks the [Model Context Protocol](https://modelcontextprotocol.io/specification/2026-07-28) needs only one address: `https://<your domain>/mcp`. It finds the rest itself. The door is on in every app. `docs/modules.md` says how to take it out.

**Tools.** Each action of `docs/system.md` that has a route under `/api` is one tool with the same name. A call goes through the same checks as over HTTP and leaves the same records. The door adds two arguments:

- `tenantId`, for an action that asks for a role. Over HTTP it is in the address.
- `idempotencyKey`, for an action that is no GET. Over HTTP it is a header. A key works on both doors: the same call with it does the work once. The server never makes one.

**Limits.** With a token, each client of a user has one count for all its calls to the door and to the API behind sign-in, `/api/v1`. A public action over HTTP, under `/api/public`, counts by network, with or without a token. At the door, it counts by network only without one.

**The token of the door is another one.** Its `aud` must be the address of the door, `<APP_ORIGIN>/mcp`. The API wants the `audience` of the entry in `SIGN_IN`. So a token for one does not open the other. To use one token for both, set `audience` to the address of the door. The door reads no cookie.

**Where to get a token.** `GET /.well-known/oauth-protected-resource/mcp` names the door and the issuers in `SIGN_IN`. A client finds it by itself: a call that needs someone signed in gets a 401, and its `WWW-Authenticate` has the address in `resource_metadata`. A bad or old token gets a 401 for every message, also for a public tool. With `SIGN_IN` set to `null` there is no such page, and only public tools.

**Scopes.** The metadata names only the scope to read. A token that may not write gets a 403 with `insufficient_scope`, which names both scopes, so that a client that asks for just these can still read. When two providers call their scopes differently, the metadata and the 401 name none.

**Everything else that is refused** is an answer to the model, with HTTP 200 and `isError: true`. Its text is the JSON of a refusal over HTTP. After `idempotency-key-in-use` it has `retryAfterSeconds` too.

**A tool with a price** that is not paid yet is no error. It answers `{"status":402,"code":"payment-required","payment":{"pay":"checkout","payAt":"..."}}`. Whoever has that link can see the order, so the agent gives it only to the person who pays. After that, the same call with the same key gives what was sold.

**Two protocols.** The door speaks the one of 2026-07-28 and the one of 2025, and keeps nothing between two calls. There are no events, no prompts and no resources.

**Never tried:** the tests use the official client, version 2.6.0, with a fake provider in the same process. Nobody has connected Claude, ChatGPT, Cursor or any other real client, and nobody has signed in to the door with a real Clerk account. Clients can differ in how they find the metadata, ask for more scopes and show the link to pay.

## Clerk

Read on their pages on 28 Dec 2026. **Never run by us with a real Clerk account.** Try it with a test account first.

What their pages say:

1. The token of an agent comes from an [OAuth application](https://clerk.com/docs/guides/configure/auth-strategies/oauth/how-clerk-implements-oauth). It can also be a client that Clerk knows by the `https` address of its description.
2. In **OAuth applications**, on the tab **Settings**, keep **Access token format** at **JWT access tokens**. The API cannot read the opaque ones.
3. On the same tab, turn on [**Include Audience**](https://clerk.com/docs/guides/configure/auth-strategies/oauth/verify-oauth-tokens). Clerk then puts the `resource` that the client asked for into `aud`. A client that sends no `resource` gets a token with no `aud`, and the API refuses it.
4. So `audience` in `SIGN_IN` is the address of your server, and each agent sends that same address as `resource`. A client of the MCP door sends the address of the door by itself.
5. On the tab **Scopes**, make two scopes of your own, `read` and `write`.
   - **An OAuth application that you register by hand:** assign it the scopes that it may ask for, `read` alone or both.
   - **Clients that register themselves:** in **Settings**, under **Client onboarding**, add both scopes to [**Allowed scopes for dynamic clients**](https://clerk.com/docs/nextjs/guides/ai/mcp/step-up-scopes), and only `read` to **Default scopes for dynamic clients**, which a client gets when it asks for none. The allowed scopes must include every default one.

What we only assume, because their pages do not show the inside of such a token:

- the client is in `client_id`
- the scopes are in `scope`, as one text with spaces
- `sub` is the same ID as in the browser

Clerk says that the type of the token is `at+jwt`, and [RFC 9068](https://www.rfc-editor.org/rfc/rfc9068.html) has the first two names for that type. To be sure, call `GET /api/v1/me` with a real token. It must show the client, the right that you gave the token, `read` or `write`, and the same `userId` as the browser. With `client-required` or `insufficient-scope` on other calls, the names differ.

**A token of a browser session at Clerk is not a token for an agent.** By [their page](https://clerk.com/docs/guides/sessions/session-tokens) it has no `aud` by default and no scopes, and its `azp` is the address of the site and not a client. The API refuses it, as it should. Do not add an audience to it to make it pass.

Other providers are not checked yet.
