# Call the app from a script or an agent

`apps/app/scripts/cli.ts` reads `/api/openapi.json` from a running app, and calls what is in there. It needs Node.js and no package.

## Look around

This needs no token:

```sh
export API_ORIGIN=https://app.example
node apps/app/scripts/cli.ts list
node apps/app/scripts/cli.ts describe create_tenant
```

For the app on your own machine, use `http://localhost:5173`.

## Call an action

The input is one JSON object on stdin. `API_TOKEN` is an access token of your sign-in provider. `docs/agents.md` says what must be in it.

```sh
export API_IDEMPOTENCY_KEY=$(node -p 'crypto.randomUUID()')
echo '{"name":"Team"}' | node apps/app/scripts/cli.ts call create_tenant --key
```

- **Address:** `API_ORIGIN` is `https`, or `http` on this machine. The token and the key go nowhere else.
- **Secrets:** the token and the key come only from the environment, never from an argument. So they stay out of the shell history.
- **Key:** `--key` sends `API_IDEMPOTENCY_KEY`. An action with `"once": true` needs one. Make a new key for each new call. If no answer came, run the same call again with the same key: it does the work once, and gives the first answer.

## Read the result

| Exit code | Means                               | Where to look                                                                      |
| --------- | ----------------------------------- | ---------------------------------------------------------------------------------- |
| 0         | Done                                | The answer is JSON on stdout, for `list` and `describe` too                        |
| 1         | The server refused                  | The problem is on stderr. Read `code`, and wait `retryAfterSeconds` if it is there |
| 2         | Nothing was sent, or no answer came | `{ "code": "..." }` on stderr says why                                             |

`docs/system.md` lists every action, who may call it and how it can refuse.
