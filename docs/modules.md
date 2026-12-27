# Jobs, mails and payments

How to run work after the answer, how to send a mail and how to sell something. What the app has today is listed in `docs/system.md`.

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

## Sell something once

1. Declare the job that makes it, with `input: PaidOrder` from `business/payments/payments.ts`. It may have only `mailSteps`, when the thing is there already.
2. Its first step calls `Orders.readPaid(action, orderId)`, which gives the input and the email. Fail with `give-up` when it refuses. So an order that was refunded in the meantime makes nothing.
3. Give the action a `price`, with that job as `makes`. It has no run function. An unpaid call gets a 402 with `payAt`, the page where the buyer pays.
4. On the page after Checkout, ask `GET /api/public/orders?id=<id>` until the status is `paid`, and then follow its `job` with `GET /api/public/jobs?id=<job>`.
5. Set `PAYMENTS` in `settings.ts`, and follow `docs/deploy.md`.

The order saves the input, so put no personal data in it. The job starts in the same step that marks the order paid, and never a second time, also when the money comes back after a refund or a dispute. The order also saves the name and the steps of the job. So keep an old job until the last order that names it has ended.

`src/server/e2e/purchase.ts` is a whole example. See it at http://localhost:5173/__e2e/shop.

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
