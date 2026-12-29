# Jobs, mails, payments, and parts to add

How to run work after the answer, how to send a mail and how to sell something. Then what to do when you need more than that, and how to build the parts that are not here. What the app has today is listed in `docs/system.md`.

## Add a job

A job is for work that takes longer than a request may, such as a call to an AI model, or that must not get lost, such as a mail. A request ends after 15 seconds.

1. Declare the job in `business/<feature>/<feature>.ts`, in `jobs`. Give each call to another service a step of its own, so a later step that fails never runs it again.
2. Write the step functions with `implementJob` in the `internal/ready.ts` of the feature, and add the result to `readyJobs` in `src/server/app/jobs.ts`. The start-up fails without it.
3. In the store, add the job in the same step as the change, with `startJob` from `business/jobs/start/`. So there is never a change without its job, or a job without its change. The last argument finds the row that the change wrote, so other statements may stand between the two, and one step may start more than one job. The same job and cause start once.
4. After the change, ask for a run: `yield* JobWake.use((wake) => wake.soon)`. Without it, the job starts within a minute.
5. Give the ID of the job to the page. It asks `GET /api/public/jobs?id=<id>` every few seconds, until the status is `done` or `failed`.

```ts
export const jobs = {
  makeReport: job({
    name: "make_report",
    does: "Make the report, keep it and send its link.",
    input: Schema.Struct({ reportId: PublicId, email: EmailAddress }),
    steps: {
      work_out: { output: Numbers, timeoutMs: 5_000 },
      ask_ai: { output: Schema.String, timeoutMs: 180_000 },
      save: { output: Schema.Null, timeoutMs: 5_000 },
      ...mailSteps,
    },
  }),
};
```

What holds for each step:

- It can run more than once, so a second run must do no harm. Give `key` to the other service as its idempotency key, and `signal` to the call.
- A step that breaks or takes too long runs again after 15 seconds, then after 1, 5 and 30 minutes, then after 2, 6 and 12 hours. After 8 tries, or 23 hours, the job is `failed`. Fail with `StepFailed` and `give-up` when a new try cannot help.
- A job of an order that is refunded or disputed is on hold. When it goes on, its step has all of its time again, so it can run more than 23 hours after its first try. By then the other service may have forgotten the `key`. So a step that costs money asks the service first what the earlier try did, as Actions 8 in `AGENTS.md` says.
- A step can be paid for twice only when it is cut off after the other service did the work.
- The input and the outputs are deleted when the job is done. A failed job keeps them. Both are deleted 30 days after the end.
- During a deploy, two releases take jobs. One that does not know a step, or has mail off, leaves the step to the other. If no release can run it, the job fails after 23 hours, with a code such as `unknown-step`, `unknown-job` or `mail-is-off`.
- A job is found by its name. To change the steps of a job that is live, make a job with a new name, and keep the old one until its last row ended.

A failed job has `job_failed: true` in its log line, with the code in `job_code` and the start of its ID in `job_ref`. To find the row, use `WHERE id LIKE '<job_ref>%'`. Nothing tries a failed job again by itself. A person can, with the command in `docs/operations.md`: the job goes on at the step that failed, with all of its tries. After 23 hours, the other service may have forgotten the `key`, as for a job that was on hold.

`MAX_RUNNING_JOBS` in `settings.ts` holds how many run at once. There is no limit for each day yet, so a public action that starts a paid job needs `costs: true` and the check against bots, or a payment.

## Send a mail

Mails are in English. The text is in `messages/en.json`, and every other language needs the key too.

1. Declare the mail in `emails` of the feature, with `email({ name, does, values, subject, paragraphs, link })`.
2. In a job, spread `mailSteps` last. `write_mail` writes the text, and `send_mail` hands it to Resend. End `send_mail` with `Effect.as(null)`, because a step with nothing to hand on gives null. The sample below has both.
3. For a mail with no other work, give `newMailJob(kind, mail, { cause, now })` to `startJob`.

The steps of the job from the start of this page. `reportReady` is the mail of step 1, and `workOut`, `askAi` and `saveReport` are functions of your own:

```ts
export const makeReport = implementJob(jobs.makeReport, {
  work_out: workOut,
  ask_ai: ({ made, key, signal }) => askAi(made("work_out"), { key, signal }),
  save: ({ input, made }) => saveReport(input.reportId, made("ask_ai")).pipe(Effect.as(null)),
  write_mail: ({ input }) =>
    Email.use((mails) =>
      mails.write(reportReady, {
        to: input.email,
        values: {},
        path: `/r?id=${input.reportId}`,
      }),
    ),
  send_mail: ({ made, key }) =>
    Email.use((mails) => mails.send(made("write_mail"), key)).pipe(Effect.as(null)),
});
```

The sender is the name of the product, `app.name` in the messages, with the address in `EMAIL`. A text that needs the support address gets it as a value, from `SUPPORT_EMAIL` in `settings.ts`.

`path` is an address in this app, such as `/r?id=<id>`. Put the link in the mail, never the result itself.

Locally, no mail leaves the machine. See it at http://localhost:5173/__e2e/mail. In production, set `EMAIL` in `settings.ts`, as `docs/deploy.md` says. Resend keeps the history, and shows bounces and complaints in its dashboard. The app does not hear about them.

## Sell something once

1. Declare the job that makes it, with `input: PaidOrder` from `business/payments/payments.ts`. It may have only `mailSteps`, when the thing is there already.
2. Its first step calls `readPaidInJob(action, orderId)` from `business/orders/ready.ts`, which gives the input and the email. While an order is refunded or in dispute, its job waits and spends no try. When the money is back, such as after a dispute that is won, the job goes on. A job that is done never runs again.
3. Give the action a `price`, with that job as `makes`. It has no run function. An unpaid call gets a 402 with `payAt`, the page where the buyer pays.
4. On the page after Checkout, ask `GET /api/public/orders?id=<id>` until the status is `paid`, and then follow its `job` with `GET /api/public/jobs?id=<job>`.
5. Set `PAYMENTS` in `settings.ts`, and follow `docs/deploy.md`.

The order saves the input, so put no personal data in it. The job starts in the same step that marks the order paid, and never a second time, also when the money comes back after a refund or a dispute. The order also saves the name and the steps of the job. So keep an old job until the last order that names it has ended.

`src/server/e2e/purchase.ts` is a whole example. See it at http://localhost:5173/__e2e/shop.

## How jobs start

One runner takes the jobs that are due from the `jobs` table. A schedule starts it, by default every minute, and `JobWake` starts it after a request. Runs may overlap: each job goes to one of them. When a run is killed, another one takes its job over 30 seconds after the limit of the step. A step may take 10 minutes at most. Give a job that starts itself an `everyMinutes` of 2 or more: with 1, a run that comes a moment early counts for the minute before, and a minute is skipped.

<!-- only: cloudflare -->

On Cloudflare, the schedule is a cron trigger, and work after a request ends after 30 seconds. So all steps of that run share 25 seconds, and a step whose limit does not fit in what is left waits for the schedule. A limit of 25 seconds never fits, because a moment has passed by then. Local development does not fire cron triggers, so `vp run dev` calls the runner every 10 seconds.

`JOB_SCHEDULE` in `settings.ts` makes the schedule hourly, for a database that bills for its time awake. It fits an app with little to do:

- A retry runs at the first run of the schedule after its wait ends. A wait that ends just after one run lasts until the next, an hour later.
- A job from a request runs at once only while each step fits in what is left of the 25 seconds. A step that does not fit, the first or a later one, waits up to an hour.
- With no other request that starts a job, these wait up to an hour too: a job started with `run-job-again` or `sync-order`, and one taken over after its runner died.
- A step that keeps failing gets about 7 tries before the stop at 23 hours, not 8.
- One run does at most 100 steps. When more are due, the rest waits for another run.
- Do not give a job an `everyMinutes` below 60 then. A test holds this.

Not used, and why:

- **Workflows** has retries and a state of its own beside our rows, so the two could disagree. It runs only on Cloudflare.
- **Queues** may deliver twice, so the table would stay. A message can later be one more way to start the runner sooner.

<!-- end -->

<!-- only: own-server -->

On your own server, the runner is in the process of the server: `hosting/own-server/jobs.ts`. A timer starts it, and it needs no other container. During a deploy the old and the new container both take jobs. When a container is stopped, it takes no new step, and those that run have 18 seconds to end. A longer one is cut off and given back with the code `host-stopped`, which uses up one of its tries. So a step that costs money can be paid for twice when a deploy cuts it off.

<!-- end -->

## When you outgrow the job runner

Our runner is one table and a few files in `business/jobs/`. Stay with it while it fits: it has no extra service and no second place to look.

**What it does:**

- It starts a job with your change to the database, so there is never one without the other.
- It runs one step at a time for each job, in order. A step takes at most 10 minutes, and hands on at most 64 KB.
- It tries a step up to 8 times, and starts no try later than 23 hours after the first.
- It runs at most 20 jobs at once. `MAX_RUNNING_JOBS` changes that.
- It looks for work on a schedule, by default every minute, and right after a change.

<!-- only: cloudflare -->

On Cloudflare, a cron trigger is the schedule. `JOB_SCHEDULE` can make it hourly.

<!-- end -->

<!-- only: own-server -->

On your own server, a timer in the server process is the schedule, every minute.

<!-- end -->

**Signs that you outgrew it:**

- A step runs for hours.
- A job waits days for an event or a person.
- One job splits into thousands of small ones, and has to know when all are done.
- You need a page where you see each run, and start one again.

**The one rule for the move: start the other engine from a step of our job.** Add the job with `startJob`, as always. Its one step asks the engine to start, and gives it the `key` of the step, which is the same on every try. If the engine says that it knows the key, the step is done. So the work starts once, also after a crash. Check how long the engine remembers a key: it must be longer than our 23 hours. The job is then `done` when the work is handed over, not when it is finished.

These are places to look, in no order. Each one keeps its own record of a run, so the input is then in one more place. Say so in your privacy page. Each line says only what its docs said on 26 December 2026.

<!-- only: cloudflare -->

### On Cloudflare: engines that keep their state outside our database

- **[Cloudflare Workflows](https://developers.cloudflare.com/workflows/).** It [waits for an event](https://developers.cloudflare.com/workflows/build/events-and-parameters/), and [a step has no limit in time, a wait can last 5 years, and a run has up to 10,000 steps](https://developers.cloudflare.com/workflows/reference/limits/) on the paid plan. An [ID that is in use gives an error](https://developers.cloudflare.com/workflows/build/workers-api/). It takes no slash in an ID, so use `job_<id>` in place of `key`. It forgets a run 7 days after its end.
- **[Inngest](https://www.inngest.com/docs/learn/how-functions-are-executed).** It calls your app for each step, and keeps the state itself. [A step runs up to 2 hours, a sleep up to a year, and a function has up to 1,000 steps](https://www.inngest.com/docs/usage-limits/inngest), less on some plans. It can [run many failed runs again](https://www.inngest.com/docs/platform/replay). It knows [the ID of an event](https://www.inngest.com/docs/guides/handling-idempotency) for 24 hours.
- **[Restate](https://docs.restate.dev/foundations/key-concepts).** A server of its own, in their cloud or yours, keeps the state and calls your code, which [can be a Worker](https://docs.restate.dev/services/deploy/cloudflare-workers). It waits for events and has a page with all runs. It knows an [idempotency key](https://docs.restate.dev/services/invocation/http) for 24 hours after the end.
- **[Trigger.dev](https://trigger.dev/docs/how-it-works).** Your task runs on its machines, not in your app. It [waits for a person](https://trigger.dev/docs/wait-for-token), and [starts up to 1,000 runs in one call](https://trigger.dev/docs/triggering). It knows an [idempotency key](https://trigger.dev/docs/idempotency) for 30 days. Not confirmed: how to start a task from a Worker with no package of theirs.

<!-- end -->

<!-- only: own-server -->

### On your own server: engines that want a process that stays up

- **[DBOS](https://docs.dbos.dev/architecture).** A library in your own process, with its state in Postgres. [One workflow ID runs once](https://docs.dbos.dev/typescript/tutorials/workflow-tutorial). It [cannot be bundled](https://docs.dbos.dev/typescript/integrating-dbos), and our image holds one bundled file, so the image has to change. Not confirmed: which page shows the runs.
- **[Temporal](https://docs.temporal.io/workers).** A service of its own, [with a database such as Postgres](https://docs.temporal.io/self-hosted-guide/deployment), and a worker process of yours that asks it for tasks. It has a [page with all runs](https://docs.temporal.io/web-ui), where you can reset one. By default it [takes the same ID again](https://docs.temporal.io/workflow-execution/workflowid-runid) after a run ended, so set the policy to reject a duplicate. A worker that does not stay up [is in preview](https://docs.temporal.io/serverless-workers), for a few other clouds.
- **Effect's own workflow modules**, `effect/workflow` and `effect/cluster`. In version 4.2.2, the one in our catalog, every part of the workflow module is marked `@stability unstable` in the installed package. A workflow has an idempotency key. The engine that comes with it keeps its state in memory. The one that lasts is in the cluster module. Nobody has tried it here.

The engines that keep their state outside work here too: [Inngest](https://www.inngest.com/docs/self-hosting), [Restate](https://docs.restate.dev/foundations/key-concepts) and [Trigger.dev](https://trigger.dev/docs/how-it-works).

<!-- end -->

## What else Resend can do

The app makes one call: send this mail now. Resend has more, for when you need it:

- **Tell you what happened to a mail.** A [webhook](https://resend.com/docs/webhooks/event-types) says when a mail bounced or when someone marked it as spam. Add it when you send to many people, and stop writing to those addresses. [Check the signature](https://resend.com/docs/webhooks/verify-webhooks-requests) on the raw body first. Then add a job with the ID of the event as its cause, and answer.
- **Send later.** Up to [30 days ahead](https://resend.com/docs/dashboard/emails/schedule-email), and you can cancel. Good for "your trial ends tomorrow". But the plan then lives at Resend and not in your database.
- **[Templates](https://resend.com/docs/dashboard/templates/introduction)**, which a person edits in the dashboard. Here the texts are in `messages/en.json`, so a check and a review see each change. Use one or the other.
- **An [MCP server](https://resend.com/docs/mcp-server)**, so your agent can read the log and the domains. Give it a key of its own, never the one of the app. An agent with a full key can write to all your customers.

## Take the MCP door out

The door is on in every app. `docs/agents.md` says what it does. It adds no right: whatever a tool can do, the same call over HTTP can do too. To have none:

1. Delete `mcp.ts`, `mcp-token.ts` and `mcp-tools.ts` in `apps/app/src/server/app/`, and the call of `mcpDoor` in `shell.ts` there.
2. Take `/mcp` and `/.well-known/oauth-protected-resource/mcp` out of `SERVER_PATHS` in `apps/app/hosting/host.ts`, and the line about MCP out of `apps/app/src/site/internal/lists.ts`.
3. Take the two packages whose names start with `@modelcontextprotocol/` out of `apps/app/package.json` and `pnpm-workspace.yaml`, and run `pnpm install`.
4. In `apps/app/test/`, delete each file with `mcp` in its name. Then take the door out of the tests that `vp check` and `vp run test` name.
5. Take the parts about the door out of `AGENTS.md`, `docs/agents.md` and this page. Then run `node apps/app/scripts/check-docs.ts`: it names each file that a page still names and that is gone.

<!-- only: cloudflare -->

On Cloudflare, also take both addresses out of `MACHINES` and `countries` in `apps/app/hosting/cloudflare/edge/internal/rules.ts`. If not, the rules at the edge still let everyone through there. If the rules are on your zone already, run `vp run edge --put`.

<!-- end -->

The rest can stay: nothing calls it.

## Not built: how to do it well

None of these is in the repo. Each one is a page of rules that people learned the hard way. Give the paragraph to your agent, with the page of the service.

**Invite by email.** The owner types an address, and the app sends a link. The link holds a random token. Save only its hash, with the tenant, the role, the address and an end date, such as 7 days. It works once: use it and add the member in the same atomic step. The person signs in first. Then compare the address that the provider sends, and only when the provider says that it is verified. If it is another address, refuse. Do not put the address in the link, because links end up in logs and histories. Give the same answer whether or not the address has an account. If the app is for invited people only, check that on every way in, not only on the invite page.

**Delete and export an account.** Make both a job. For a delete, stop the billing first. If you delete first and that step breaks, you charge a person that you no longer know. Then end the sessions, hand over or remove the workspaces where they are the only owner, and delete the rest. Ask for a fresh sign-in, use `confirm`, and wait some days before the real delete, because people change their mind and accounts get stolen. Keep what the law makes you keep, such as invoices, and say so. An export is a file that only its owner can open, with a link that ends after a day. `docs/launch.md` lists where data about a person is.

**File uploads.** The server decides the size and the type, never the browser. Make the name of the file yourself, and keep the name that the user gave only as text. Keep files private: an R2 bucket [is private until you open it](https://developers.cloudflare.com/r2/buckets/public-buckets/). To let the browser send straight to R2, sign an [upload address](https://developers.cloudflare.com/r2/api/s3/presigned-urls/) for one file and one type, that ends in minutes. Whoever has that address can use it, more than once. Cloudflare's page names no limit for the size there, so look at the size and the first bytes after the upload, and delete what is wrong before anyone can see it. Send a file back from another host name, or as a download, so that an HTML file cannot act as your app.

**Subscriptions.** Let Stripe own the plan, the dates and the card. Keep in your database only the ID of the customer, the status and the end of the paid time. A webhook is a reason to ask Stripe what is true now, and never the truth itself, as for an order. Give access when an invoice [is paid and the subscription is active](https://docs.stripe.com/billing/subscriptions/webhooks). Take it away at `canceled` and `unpaid`, and warn at [`past_due`](https://docs.stripe.com/billing/subscriptions/webhooks). Do not build pages to change a card or to cancel: Stripe's [customer portal](https://docs.stripe.com/customer-management) has them. [Make the session for it](https://docs.stripe.com/customer-management/integrate-customer-portal) on the server, for the customer ID of the signed-in tenant. If the browser may send that ID, anyone can open the bills of anyone.
