# Software that acts for a person

A script or an agent calls the API with an access token of your sign-in provider. It acts as the user of that token. This page says what the token needs, what it can do, and how to set it up at Clerk. `docs/cli.md` shows how to make a call.

## What a token needs

| Claim                                       | What the API wants                                                                                                            |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `iss`                                       | The `issuer` of an entry of `SIGN_IN` in `apps/app/settings.ts`, letter by letter                                             |
| `aud`                                       | The `audience` of that entry                                                                                                  |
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

**How much.** Each client of a user has its own count, of as many calls a minute as the person in the browser. The numbers are in `apps/app/hosting/limits.ts`. One busy agent stops neither the person nor another agent.

**What stays on record.** Each audit event has the client in `agent_client_id`. It is null for a person in a browser, and for each event from before that column. The log has only `agent_client`, the start of the SHA-256 of the client ID, from `printf %s '<client ID>' | shasum -a 256 | cut -c1-32`.

**A first call.** The first page of `GET /api/v1/tenants` makes a personal workspace for a caller who is in no workspace. Someone who was added to a shared one gets no other from it.

## Clerk

Read on their pages on 28 Dec 2026. **Never run by us with a real Clerk account.** Try it with a test account first.

What their pages say:

1. The token of an agent comes from an [OAuth application](https://clerk.com/docs/guides/configure/auth-strategies/oauth/how-clerk-implements-oauth). It can also be a client that Clerk knows by the `https` address of its description.
2. In **OAuth applications**, on the tab **Settings**, keep **Access token format** at **JWT access tokens**. The API cannot read the opaque ones.
3. On the same tab, turn on [**Include Audience**](https://clerk.com/docs/guides/configure/auth-strategies/oauth/verify-oauth-tokens). Clerk then puts the `resource` that the client asked for into `aud`. A client that sends no `resource` gets a token with no `aud`, and the API refuses it.
4. So `audience` in `SIGN_IN` is the address of your server, and each agent sends that same address as `resource`.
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
