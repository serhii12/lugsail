# There is one environment, production

**What.** A change goes from a pull request to production. There is no staging. The local modes run the whole app with fake services, and `deploy:check` runs before each deploy and `deploy:verify` after it.

**Why.** A staging copy is one more database, one more set of secrets and one more place that is out of date. A small team stops looking at it. Tests on a real database, a check of the settings and a fast rollback find more, for less work.

**What we gave up.** Nobody can click through a release before users see it. A fault that only shows with real services shows in production first. So `docs/launch.md` asks you to decide when to roll back before you need it.
