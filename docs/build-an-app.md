# Build an app

How to go from this repo to an app that people use and pay for. It has one example: a public page that sells a ticket, with no accounts. Give your agent this page and your idea.

## What you need, and what you can ignore

| Part             | A simple app with no accounts                                          | An app with teams                       |
| ---------------- | ---------------------------------------------------------------------- | --------------------------------------- |
| Sign-in          | Turn it off: set `SIGN_IN` to `null` in `settings.ts`                  | Needed                                  |
| Tenants, members | Ignore them. With sign-in off, their routes are gone                   | Needed                                  |
| Public pages     | Needed                                                                 | Needed                                  |
| Jobs and mail    | Needed when work is slow, or when you send a link                      | The same                                |
| Payments         | Needed when you sell something                                         | One-time only. Subscriptions: not built |
| Languages        | Not optional. Each text goes in every language, and an agent can do it | The same                                |
| Bot check        | Needed when a public action costs you money                            | The same                                |

Leave the code of a part that you ignore. It costs nothing, and you can turn it on later.

<!-- only: template -->

## Pick where it runs

You pick a host and a database when you make the project. The code of your product is the same on both hosts, and so is this page. This is what differs:

|                      | Cloudflare                                                       | Your own server                                                               |
| -------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Take it when         | You want no server to look after. Take it if you are not sure    | You have a server, or want one place for the app and its data                 |
| Database             | Postgres at a database host, or D1                               | Postgres, on the same server                                                  |
| First deploy         | `docs/deploy.md`                                                 | `own-server/docs/deploy.md`                                                   |
| Who deploys          | The CI workflow, after you set `DEPLOY_ENABLED`                  | A workflow of Slipway, after you move and pin its files                       |
| Secrets              | In the `production` environment on GitHub. The deploy sends them | In Infisical, and named in `config/deploy.yml` and `.kamal/secrets`           |
| What starts jobs     | A cron trigger each minute or hour, and a run after a change     | A timer in the server process each minute, and a run after a change           |
| A long step of a job | Over 25 seconds, it waits for the cron trigger                   | It starts at once. A deploy cuts it off after 18 seconds, and it starts again |
| Limits on calls      | Counted by Cloudflare, apart at each of its locations            | Counted in the memory of the process. A restart or a deploy starts from zero  |

`docs/database.md` helps you choose the database.

<!-- end -->

## The words to know

- **Action.** One thing that a caller can do, such as "buy a ticket". Every action passes the same gate, which checks who may do it, the input and the payment.
- **Feature.** One folder in `src/server/business/`. Its interface file, `business/<feature>/<feature>.ts`, says what it offers. You read that file. Agents read the rest.
- **Job.** Work that runs after the answer, in steps that try again.
- **`PublicId`.** A long random ID. Whoever has it may read the thing, so it works in place of an account.

## The example: a ticket

A visitor picks a day and pays once. They pay at Stripe, land on the ticket, and get its link by mail. Nobody signs in.

### 1. Turn sign-in off

Set `SIGN_IN` to `null` in `apps/app/settings.ts`. Then there is no `/auth` route, no sign-in page and no provider to pay for.

### 2. Make the public pages

The landing page says what the ticket is for. It is finished HTML, so search engines and agents can read it. `docs/rules/public-pages.md` shows how to add one.

The page where the visitor picks a day needs clicks, so it is a page of the app. Add it to `client/routes/`, add its name to `client-routes.ts`, and link to it from the landing page with an ordinary link.

### 3. Sell the ticket with a priced action

Declare the action in `business/<feature>/<feature>.ts`:

```ts
export const actions = {
  buyTicket: action({
    name: "buy_ticket",
    does: "Buy a ticket for one day.",
    allowed: "anyone",
    once: true,
    costs: true,
    input: Schema.Struct({ day: Day }),
    output: Sold,
    refuses: [],
    price: {
      amount: 900,
      currency: "usd",
      title: "Ticket",
      page: (id) => `/t?id=${id}`,
      backTo: "/tickets",
      makes: sendTicket,
    },
  }),
};
```

- `amount` is in the smallest unit: 900 with `usd` is 9.00 USD. The price is in the code. No caller can send one.
- The action has no run function. The gate asks for the money, and you never call Stripe yourself. The start-up refuses a priced action that breaks a rule.
- `input` is saved in the order. So send what the buyer chose, never something that you work out from it: a caller can make that up. Give each text and list a maximum. Put nothing in it that you may not keep.
- `makes` is the job that starts when the order is paid. Step 5 declares it.
- `page` is where the buyer lands after paying. `backTo` is where they land when they go back.

Give it a route with `serveJson`, in `publicArea`. The page calls it with two headers: `idempotency-key`, a new `crypto.randomUUID()` for each purchase, and `x-pay-with: checkout`. The answer is 402, which means "pay first". `call` from `src/client/api.ts` throws an `ApiError`, and its `problem` has `payment.payAt`. Send the browser there.

A priced action must have `costs: true`, and that needs the check against bots. `docs/deploy.md` has the steps.

Payments are off until you set `PAYMENTS` in `settings.ts` and give the app its two secrets of Stripe. `docs/deploy.md` has the steps. Locally, a fake Stripe takes the money: http://localhost:5173/__e2e/shop shows a purchase from start to end.

### 4. Show the ticket at `/t?id=<id>`

The ID is the order ID. It is in the query string and never in the path, because the traces of the host keep each path.

1. Declare a second public action, one that takes the ID and shows the ticket. Give it no price.
2. In its run function, call `Orders.read` first. While the order is open, it asks Stripe. Then call `Orders.readPaid`. It gives back the input of a paid order, and nothing for any other.
3. Make the ticket from that input.
4. List `not-paid` and `order-closed` in `refuses`, and let `Orders.readPaid` refuse. The page then says in the language of the reader that the order is not paid yet, and links to Checkout as long as the order can still be paid. An order that was refunded, is in dispute or has expired says so, with no link to pay.
5. Draw the page with `pagesAt` and `showPage`. The part "Add a page made from data" in `docs/rules/public-pages.md` has the steps.

The ticket is made from the order each time, so there is no table for tickets. Add a table only for a thing that cannot be made again, such as a text from an AI model.

After a refund, `Orders.readPaid` stops giving the input, so the page closes by itself.

### 5. Start the job after the payment

The buyer may close the browser right after paying. So the mail cannot depend on the page. It is a job, and the payment starts it. This one only sends the link, because the page makes the ticket by itself:

```ts
const sendTicket = job({
  name: "send_ticket",
  does: "Send the link of a ticket that was paid for.",
  input: PaidOrder,
  steps: mailSteps,
});
```

- List the job in `jobs` of the feature, with `mailSteps` as its last steps. `docs/modules.md` shows how.
- Name the job in the price, as `makes`. The step that marks the order as paid adds the job, so there is never a paid order without its job. Its input is `PaidOrder`, which holds the order ID.
- Call `readPaidInJob` in the first step. While an order is refunded or in dispute, its job waits. It also gives the `email` that the buyer typed at Stripe.
- If something slow has to be made first, that is one more step in front of the mail, and a step that saves the result.

### 6. Send the link by mail

Declare the mail in `emails` of the feature. Its `path` is `/t?id=<id>`. Send the link, never the ticket itself: a mail gets forwarded and stays in an inbox for years.

Stripe sends the receipt. Your mail sends only the link.

A buyer who lost the mail types their address and gets the links again, with the action `resend_links`. The mail goes to the address that was used at Checkout, not to the typed one, and at most once a day.

### 7. When Stripe is late

You do not build this part. It is here so that you know what happens:

- The page asks Stripe, at most once in five seconds, while the order is open.
- Stripe also calls the app when something changes. The app does not trust the call. It asks Stripe what is true.
- Every hour, a job looks for orders that both of these missed.

### 8. Try it, then ship it

Run `vp run dev` and go through it as a visitor. Mails do not leave your machine: see them at http://localhost:5173/__e2e/mail. Then run `vp run check`.

Then deploy, and go through `docs/launch.md` before you tell people.

<!-- only: cloudflare -->

On Cloudflare, `docs/deploy.md` has the first deploy. The secrets of this example, for Turnstile, Resend and Stripe, go in the `production` environment on GitHub. The jobs start from a cron trigger, which can take 15 minutes to begin after the first deploy.

<!-- end -->

<!-- only: own-server -->

On your own server, the deploy guide has the first deploy. The secrets of this example, for Turnstile, Resend and Stripe, go in Infisical, and their names in `config/deploy.yml` and `.kamal/secrets`. The jobs start from a timer in the server itself, so there is nothing to set up. A deploy cuts off a step of a job after 18 seconds, and it runs again. If a step asks an AI model for a long text, you then pay for that twice.

<!-- end -->

The limits on calls stop bursts. They are no cap on what you spend. For that, you have the bot check and the payment.

## Call an action from a page

Use `useWrite` from `src/client/write.ts` for everything that changes data. It makes the idempotency key, sends one request for a double click, and loads the changed data again. `api` and `pageUser` come from `Route.useRouteContext()`, and `call` from `src/client/api.ts`.

```tsx
const { submit, retry, status, data, error, refreshError } = useWrite({
  pageUser,
  send: (tenant: { name: string }, options) =>
    call(api.v1.tenants.$post({ json: tenant }, options)),
  refresh: { queryKey: ["tenants"] },
  onSaved,
});
```

Call `submit(input)` in the `action` of a form. React then empties the fields that it does not control, also after a refusal. `status` says what to show:

| Status    | What happened                                                                | What to show                                      |
| --------- | ---------------------------------------------------------------------------- | ------------------------------------------------- |
| `idle`    | Nothing yet                                                                  | The form                                          |
| `pending` | The write or the refresh is on its way. Another `submit` does nothing        | A button that is off                              |
| `saved`   | The server did it. With a `refreshError`, only the page still has old data   | The new data, or that the page needs a reload     |
| `refused` | The server said no, with a code in `error`. After a `retry`, the data is new | The text of the code, and the form                |
| `unsure`  | No clear answer came, or the server said to try again later                  | A button that calls `retry`, in place of the form |

- `data` is what the server answered, such as the new ID, and is there only while `saved`. To go to another page, use `onSaved(data)`, which is optional. It runs after the refresh, also when that failed. It never runs after the person has left the page. The write and the refresh still finish then. A form that is only hidden when the write ends, by `<Activity>` or a Suspense fallback, gets it when it shows again. A route that stays on the page while its params change keeps the same form, so `onSaved` still runs there.
- `retry` sends the same input with the same key, so the server does not do the work twice. After `unsure`, `submit` does nothing until a `retry` ends in another status.
- Take every field that you send from `input`, never from other state of the page. Otherwise a retry sends another body, and the server refuses it. The hook keeps a copy of `input`, so it must be plain data.
- `useProblemText` from `src/client/error-text.ts` gives the text of a refusal, from the `problem` of an `ApiError`. A 4xx in the shape of our problems is final, also with a code that the page does not know.
- When `error` is an `ApiError` with `retryAfterSeconds`, wait that long before `retry`.
- For a priced action, hand on `{ ...options, headers: { ...options.headers, "x-pay-with": "checkout" } }`. Without the first part, the call has no time limit. The answer 402 is `refused`, and `error` has the link to pay.

## Logic that the browser and the server share

Sometimes both sides need the same rule, such as a total that the page shows and the server checks. The browser may not import server code, and lint stops it. So put the rule in a third place that both can import.

1. Make `packages/<name>/package.json` with a `name` such as `@lugsail/rules`, `"private": true`, `"type": "module"`, and `"exports"` with the path of your source file.
2. Add `"@lugsail/rules": "workspace:*"` to `dependencies` in `apps/app/package.json`, and run `pnpm install`.
3. Write plain functions: data in, data out. No network, no database, no clock. Do not import `effect` there, because the browser would download it.
4. Return data, such as a number and the key of a text. The words go in `messages/`, like all other text.
5. Put its tests in `apps/app/test/server/`. CI runs the tests of the app only.

<!-- only: own-server -->

On your own server, add this line to the `Dockerfile`, below the same line for `apps/app/package.json`. Add one for each new package:

```dockerfile
    --mount=type=bind,source=packages/<name>/package.json,target=packages/<name>/package.json \
```

The first install then knows the package. Without the line, that install leaves it out, and the build step after it has to install everything a second time. We tried it: the image still builds, but each change of code takes longer.

<!-- end -->

## Growing later

You add. You do not rewrite.

- **Accounts:** set `SIGN_IN`. Everyone who signs in gets a personal workspace.
- **Teams:** the same workspace with more members. Actions then name roles in `allowed`.
- **A second product:** one more priced action.
- **Longer work:** the part "When you outgrow the job runner" in `docs/modules.md` has the signs, and where to go.
