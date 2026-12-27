# Jobs, mails, and parts to add

How to run work after the answer and how to send a mail. Then what to do when you need more than that, and how to build the parts that are not here. What the app has today is listed in `docs/system.md`.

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
- A step can be paid for twice only when it is cut off after the other service did the work.
- The input and the outputs are deleted when the job is done. A failed job keeps them. Both are deleted 30 days after the end.
- During a deploy, two releases take jobs. One that does not know a step, or has mail off, leaves the step to the other. If no release can run it, the job fails after 23 hours, with a code such as `unknown-step`, `unknown-job` or `mail-is-off`.
- A job is found by its name. To change the steps of a job that is live, make a job with a new name, and keep the old one until its last row ended.

A failed job has `job_failed: true` in its log line, with the code in `job_code` and the start of its ID in `job_ref`. To find the row, use `WHERE id LIKE '<job_ref>%'`. Nothing tries a failed job again by itself.

`MAX_RUNNING_JOBS` in `settings.ts` holds how many run at once. There is no limit for each day yet, so a public action that starts a paid job needs `costs: true` and the check against bots, or a payment.

## Send a mail

Mails are in English. The text is in `messages/en.json`, and every other language needs the key too.

1. Declare the mail in `emails` of the feature, with `email({ name, does, values, subject, paragraphs, link })`.
2. In a job, spread `mailSteps` last. `write_mail` returns `email.write(kind, { to, values, path })`, and `send_mail` returns `email.send(made("write_mail"), key)`.
3. For a mail with no other work, give `newMailJob(kind, mail, { cause, now })` to `startJob`.

The sender is the name of the product, `app.name` in the messages, with the address in `EMAIL`. A text that needs the support address gets it as a value, from `SUPPORT_EMAIL` in `settings.ts`.

`path` is an address in this app, such as `/r?id=<id>`. Put the link in the mail, never the result itself.

Locally, no mail leaves the machine. See it at http://localhost:5173/__e2e/mail. In production, set `EMAIL` in `settings.ts`, as `docs/deploy.md` says. Resend keeps the history, and shows bounces and complaints in its dashboard. The app does not hear about them.

## How jobs start

One runner takes the jobs that are due from the `jobs` table. A schedule starts it every minute, and `JobWake` starts it after a request. Runs may overlap: each job goes to one of them. When a run is killed, another one takes its job over 30 seconds after the limit of the step. A step may take 10 minutes at most.

<!-- only: cloudflare -->

On Cloudflare, the schedule is a cron trigger, and work after a request ends after 30 seconds. So a step with a limit above 25 seconds waits for the next minute. Local development does not fire cron triggers, so `vp run dev` calls the runner every 10 seconds.

Not used, and why:

- **Workflows** has retries and a state of its own beside our rows, so the two could disagree. It runs only on Cloudflare.
- **Queues** may deliver twice, so the table would stay. A message can later be one more way to start the runner sooner.

<!-- end -->

<!-- only: own-server -->

On your own server, the runner is in the process of the server: `hosting/own-server/jobs.ts`. A timer starts it, and it needs no other container. During a deploy the old and the new container both take jobs. When a container is stopped, it takes no new step, and those that run have 18 seconds to end. A longer one is cut off and given back with the code `host-stopped`, which uses up one of its tries. So a step that costs money can be paid for twice when a deploy cuts it off.

<!-- end -->

## When you outgrow the job runner

Stay with it while it fits. It has no extra service, no extra bill and no second place to look.

**It is good at:**

- starting with your change to the database, so there is never one without the other
- doing each step once when all goes well, and trying a broken one again
- a step of a minute or more, such as a call to an AI model, up to 10 minutes

**It cannot:**

- sleep for days between two steps, or wait for a person or an event
- run hundreds of steps in one job
- show you a dashboard
- keep old jobs on the old code after a deploy

Moving a few kinds of work to another engine is enough. **Keep the jobs table as the start**, in all of them:

1. Add a job with `startJob`, in the same step as your change, as always.
2. Give the job one step. It asks the engine to start, and sends `jobId` as the key that lets a start happen once.
3. If the engine says that it has this key already, the step is done. An earlier try got through.
4. The engine does the long work, and saves the result with an action of the app.

So a crash between your database and the engine loses nothing. A job that is `done` then means "handed over", not "finished".

<!-- only: cloudflare -->

**[Cloudflare Workflows](https://developers.cloudflare.com/workflows/).** For an app that stays on Workers. It [sleeps, and waits for an event](https://developers.cloudflare.com/workflows/build/events-and-parameters/), for [up to 5 years, and runs up to 10,000 steps](https://developers.cloudflare.com/workflows/reference/limits/) on the paid plan, or more if you set it. Give the job ID as the ID of the instance. A second start with the same ID [throws an error](https://developers.cloudflare.com/workflows/build/workers-api/) that you count as done. Write it as `job_<id>`, because an instance ID may not start with a dash and ours can. It keeps its own state, for 7 days after the end, and it runs only at Cloudflare.

<!-- end -->

**[Trigger.dev](https://trigger.dev/docs/how-it-works) or [Inngest](https://www.inngest.com/docs/learn/how-functions-are-executed).** For any host. Both keep the state on their side, have a dashboard, and can be hosted by yourself. Trigger.dev runs your code on its machines, can [wait for a person](https://trigger.dev/docs/wait-for-token), and [keeps a run on the version that it started with](https://trigger.dev/docs/versioning). It remembers an [idempotency key](https://trigger.dev/docs/idempotency) for 30 days. Inngest calls your app over HTTP for the steps, so your code stays where it is. Give it the job ID as the [ID of the event](https://www.inngest.com/docs/guides/handling-idempotency). It remembers that for 24 hours, and our runner stops trying after 23. With both, the input of the work leaves your database. Say so in your privacy page.

<!-- only: own-server -->

**[DBOS](https://docs.dbos.dev/architecture) or [Absurd](https://earendil-works.github.io/absurd/).** Both fit a server of your own, because it stays up. Both keep their state in your Postgres, so there is no new service. DBOS is a library inside your app. It [works in the background of the process](https://docs.dbos.dev/production/hosting-with-kubernetes) and [cannot be bundled](https://docs.dbos.dev/typescript/integrating-dbos), so the image needs its package next to the one file of code that it has today. The [workflow ID](https://docs.dbos.dev/typescript/tutorials/workflow-tutorial) is the key. Absurd is one SQL file, and a worker that [asks the queue for tasks](https://earendil-works.github.io/absurd/concepts/) all the time. It takes an idempotency key when you add a task. The app may not make tables in production, so a migration has to make theirs. In both, you have to plan what a deploy does to work that is under way.

<!-- end -->

Effect has a workflow module too. In version 4.2.2 it is marked unstable, so nothing here uses it.

## What else Resend can do

The app makes one call: send this mail now. Resend has more, for when you need it:

- **Tell you what happened to a mail.** A [webhook](https://resend.com/docs/webhooks/event-types) says when a mail bounced or when someone marked it as spam. Add it when you send to many people, and stop writing to those addresses. [Check the signature](https://resend.com/docs/webhooks/verify-webhooks-requests) on the raw body first. Then add a job with the ID of the event as its cause, and answer.
- **Send later.** Up to [30 days ahead](https://resend.com/docs/dashboard/emails/schedule-email), and you can cancel. Good for "your trial ends tomorrow". But the plan then lives at Resend and not in your database.
- **[Templates](https://resend.com/docs/dashboard/templates/introduction)**, which a person edits in the dashboard. Here the texts are in `messages/en.json`, so a check and a review see each change. Use one or the other.
- **An [MCP server](https://resend.com/docs/mcp-server)**, so your agent can read the log and the domains. Give it a key of its own, never the one of the app. An agent with a full key can write to all your customers.

## Not built: how to do it well

None of these is in the repo. Each one is a page of rules that people learned the hard way. Give the paragraph to your agent, with the page of the service.

**Invite by email.** The owner types an address, and the app sends a link. The link holds a random token. Save only its hash, with the tenant, the role, the address and an end date, such as 7 days. It works once: use it and add the member in the same atomic step. The person signs in first. Then compare the address that the provider sends, and only when the provider says that it is verified. If it is another address, refuse. Do not put the address in the link, because links end up in logs and histories. Give the same answer whether or not the address has an account. If the app is for invited people only, check that on every way in, not only on the invite page.

**Delete and export an account.** Make both a job. For a delete, stop the billing first. If you delete first and that step breaks, you charge a person that you no longer know. Then end the sessions, hand over or remove the workspaces where they are the only owner, and delete the rest. Ask for a fresh sign-in, use `confirm`, and wait some days before the real delete, because people change their mind and accounts get stolen. Keep what the law makes you keep, such as invoices, and say so. An export is a file that only its owner can open, with a link that ends after a day. `docs/launch.md` lists where data about a person is.

**File uploads.** The server decides the size and the type, never the browser. Make the name of the file yourself, and keep the name that the user gave only as text. Keep files private: an R2 bucket [is private until you open it](https://developers.cloudflare.com/r2/buckets/public-buckets/). To let the browser send straight to R2, sign an [upload address](https://developers.cloudflare.com/r2/api/s3/presigned-urls/) for one file and one type, that ends in minutes. Whoever has that address can use it, more than once. Cloudflare's page names no limit for the size there, so look at the size and the first bytes after the upload, and delete what is wrong before anyone can see it. Send a file back from another host name, or as a download, so that an HTML file cannot act as your app.

**Subscriptions.** Let Stripe own the plan, the dates and the card. Keep in your database only the ID of the customer, the status and the end of the paid time. A webhook is a reason to ask Stripe what is true now, and never the truth itself, as for an order. Give access when an invoice [is paid and the subscription is active](https://docs.stripe.com/billing/subscriptions/webhooks). Take it away at `canceled` and `unpaid`, and warn at [`past_due`](https://docs.stripe.com/billing/subscriptions/webhooks). Do not build pages to change a card or to cancel: Stripe's [customer portal](https://docs.stripe.com/customer-management) has them. [Make the session for it](https://docs.stripe.com/customer-management/integrate-customer-portal) on the server, for the customer ID of the signed-in tenant. If the browser may send that ID, anyone can open the bills of anyone.
