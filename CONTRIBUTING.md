<!-- only: template -->

# Contributing

Thanks for looking. One person maintains this template, so here is what helps most:

| You                            | Do this                                                                                         |
| ------------------------------ | ----------------------------------------------------------------------------------------------- |
| Found a bug                    | [Open an issue](https://github.com/serhii12/lugsail/issues/new/choose) with the steps to see it |
| Have an idea or a question     | The same. Say what you want to do, not only what to add                                         |
| Found a security problem       | Do not open an issue. Follow [SECURITY.md](SECURITY.md)                                         |
| Want to change it for yourself | Fork it, or [make a project from it](README.md#quick-start). The license allows both            |
| Want to send a pull request    | Open an issue first. For now, GitHub lets only collaborators open one here                      |

Be kind. The [code of conduct](CODE_OF_CONDUCT.md) holds in every issue and pull request.

The rest of this page is for collaborators, for forks, and for the agents that work for them.

## Set up

You need Node.js 26.15.1 or newer, pnpm, and Docker for the local Postgres. `mise.toml` pins Node.js, pnpm and `vp` (Vite+). With [mise](https://mise.jdx.dev), run `mise install` first.

1. Run `pnpm install`. It switches to the pnpm version in `package.json`, installs `vp` in the project and adds the pre-commit hook.
2. Run `docker compose up -d --wait`. It starts Postgres 18 on port 15432 and a pooler on 16432.
3. Run `vp run dev` and open http://localhost:5173. Sign-in uses a fake identity provider, so it needs no account. A test holds that provider out of production builds.
4. For the browser tests, install Chromium once: `cd apps/app`, then `vp exec playwright install chromium`.

`vp` is in `node_modules/.bin`. If your shell does not find it, put `pnpm exec` in front: `pnpm exec vp run check`.

## Run the checks

| When                                                          | Run                            |
| ------------------------------------------------------------- | ------------------------------ |
| After each change                                             | `vp run test --since-last-run` |
| Before you say that it is done                                | `vp run check`                 |
| You changed the client, the entry of the server or `hosting/` | `vp run @lugsail/app#e2e`      |
| You changed the setup script, or what it copies               | `vp run template:check`        |

The last one makes a real project and runs its checks. With no flag, it takes Cloudflare with Postgres.

The tests cover every database that is present. To run the app itself on another one, change one line in `apps/app/package.json`:

- **Database:** change `postgres` to `d1` in the `#database/*` line. The config, the Worker, the scripts and the browser tests all follow it.
- **Host:** change `cloudflare` to `own-server` in the `#hosting/*` line, then run `vp run @lugsail/app#e2e`.

Do not commit that change.

## Rules

[AGENTS.md](AGENTS.md) has the rules, for people and for agents. Read it before you write code. Most rules name the check that holds them. When a check fails, fix the code and not the check.

These surprise people the most:

- What belongs to one host or one database is in a folder or file with its name, or between two markers. The end of `AGENTS.md` says how. Without that, it lands in every new project.
- A migration that is on `main` never changes. Add a new one.
- `docs/system.md` and `docs/actions.json` are made from the code. Do not edit them by hand.
- Docs may name only what exists. `vp run check:docs` holds this.

`docs/adr/` says why things are as they are. If your change goes against one of them, say so in the issue first.

## A good pull request

- **It does one thing.** Two fixes are two pull requests.
- **The title says what changes** for someone who uses the template.
- **The text says why**, and links the issue.
- **It has a test** that fails without the change. For a security control, the test fails when the control is removed.
- **It says what you did not check.** That is more useful than a full list of green marks.
- **It has no secrets and no real data**, in the code, the tests or the screenshots.

CI has one required check, `checks-passed`. It is green only when every other job is. Your branch must also be up to date with `main`.

By sending a change, you agree that it has the license of this repo, [Apache-2.0](LICENSE).

<!-- end -->
