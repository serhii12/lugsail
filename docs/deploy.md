# First deploy

Do the steps in order. Nothing deploys until step 8. `vp run deploy:check` says what is still missing, and the pipeline runs it again before it touches the database.

Run the `vp exec cf` commands in `apps/app`, after `vp exec cf auth login`. Values such as `<domain>` are yours to fill in.

| Step                  | Who                                             |
| --------------------- | ----------------------------------------------- |
| 1. Database and roles | A person creates them. They hold passwords      |
| 2. Hyperdrive         | A person runs it. An agent puts the ID in Git   |
| 3. Sign-in provider   | A person registers the app. An agent edits      |
| 4. Domain and names   | An agent                                        |
| 5. API token          | A person                                        |
| 6. GitHub environment | An agent, with permission. A person for secrets |
| 7. Check              | An agent                                        |
| 8. Turn on deploys    | A person decides                                |
| 9. Watch              | An agent                                        |

## 1. Database and its two roles

Create a Postgres 15 or newer database. Then run this in `psql`, connected to it as its admin:

```sql
CREATE ROLE lugsail_owner LOGIN;
CREATE ROLE lugsail_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
GRANT CREATE ON SCHEMA public TO lugsail_owner;
\password lugsail_owner
\password lugsail_app
```

The owner role runs migrations. The Worker connects as `lugsail_app`, which owns nothing. Never give the Worker the admin role: on some hosts it skips row-level security.

On D1, run `vp exec cf d1 create --name <name>` instead, put the name in `database/d1/binding.ts`, and skip step 2.

## 2. Hyperdrive, with caching off

Put the app role's password in a file with no line break at the end, outside the repo. Delete it afterwards.

```sh
vp exec cf hyperdrive create --name <name> --origin-scheme postgres --origin-host <host> --origin-port 5432 --origin-database <database> --origin-user lugsail_app --origin-password:file <file>
vp exec cf hyperdrive edit <hyperdrive-id> --caching-disabled
```

The second command matters. Caching is on by default and serves reads up to a minute old, sessions included.

In `database/postgres/binding.ts`, set the ID, and set `placement` to the region of the database.

## 3. Sign-in provider

Register a web app with a client secret at any OpenID Connect provider:

- Redirect URI: `https://<domain>/auth/callback`
- Flow: authorization code with PKCE
- Client authentication: `client_secret_basic`

In `cloudflare.config.ts`, set `AUTH_ISSUER`, `AUTH_JWKS_URL`, `AUTH_CLIENT_ID`, `AUTH_ID_TOKEN_ALG` and `AUTH_AUDIENCE`. The audience must differ from the client ID.

## 4. Domain and names

The domain's zone must be active in the same Cloudflare account. In `cloudflare.config.ts`, under `production`, set `name`, `domains` and `origin`. The first deploy creates the DNS record and the certificate.

## 5. API token

Create an account API token in the Cloudflare dashboard with only these rights:

| Right                                | Why                                               |
| ------------------------------------ | ------------------------------------------------- |
| Workers, `Admin`, all Workers        | Only `Admin` can create a Worker                  |
| Zone, Workers Routes Write, one zone | Attaches the domain                               |
| Hyperdrive Read                      | `deploy:check` reads the role and the caching     |
| D1 Write, only on D1                 | Applies migrations. Then Hyperdrive is not needed |

After the first deploy, replace the Workers right with `Editor` on this one Worker.

## 6. GitHub environment

```sh
gh api --method PUT repos/{owner}/{repo}/environments/production
gh variable set CLOUDFLARE_ACCOUNT_ID --env production --body <account-id>
gh secret set CLOUDFLARE_API_TOKEN --env production
gh secret set DATABASE_OWNER_URL --env production
gh secret set AUTH_CLIENT_SECRET --env production
```

Each `gh secret set` asks for the value, so it stays out of the shell history. `DATABASE_OWNER_URL` is the owner role's direct connection string, not one through a pooler. On D1, set the variable `D1_DATABASE_ID` instead.

In the repo settings, let only `main` use this environment. Add a required reviewer if a person must approve each deploy.

The deploy job sends the Worker's secrets with each version. For a new secret, declare it in `cloudflare.config.ts` and add it to the deploy job in `.github/workflows/ci.yml`. A test fails when the two differ.

## 7. Check

```sh
vp run deploy:check
```

It needs the values of step 6 as environment variables. With none set, it still lists every setting that needs work.

## 8. Turn on deploys

`DEPLOY_ENABLED` is a variable of the repo, not of the environment. GitHub reads it before the environment opens.

```sh
gh variable set DEPLOY_ENABLED --body true
```

The next push to `main` checks, migrates and deploys. To stop deploys, set it to `false`.

## 9. Watch the deploy

The job ends with `deploy:verify`. It waits up to five minutes for `/api/health/ready` to answer with the new commit, and fails if it does not. To ask by hand:

```sh
vp run @lugsail/app#deploy:verify <commit>
```

Then sign in once in a browser. No tool here checks the real provider.

# Roll back

An agent may prepare this. A person decides. List the deployments, newest first, and take the `version_id` of the one before:

```sh
vp exec cf workers deployments list --worker <name>
```

Then put it back:

```sh
vp exec cf workers deployments create --worker <name> --strategy percentage --versions '[{"version_id":"<version-id>","percentage":100}]'
```

Check it with `deploy:verify` and the older commit. Then revert the bad commit on `main`, or the next push deploys it again.

A rollback does not undo:

- **Migrations and data.** The older code runs on the newer schema. That works because migrations only add. To change the schema back, write a new migration.
- **Hyperdrive, the domain and the provider's settings.** They are outside the version.

Cloudflare can refuse when a secret changed since that version. `--bypass-deployment-checks` skips this. Use it only when the old secret still works.
