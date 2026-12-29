# Jobs run from a table in our own database

**What.** A job is a row, added in the same step as the change that causes it. One runner takes the rows that are due. A timer starts it, by default every minute, and a change can start it sooner. There is no queue and no workflow engine in the base.

**Why.** With a queue or an engine beside the database, the two can disagree: a change without its job, or a job without its change. One table cannot. And the same code works on any host.

**What we gave up.** No sleep for days, no waiting for a person, no dashboard. `docs/modules.md` says when to move work to an engine, with the table still as the start.

<!-- only: cloudflare -->

On Cloudflare, a slow step waits for the next run of the timer.

<!-- end -->
