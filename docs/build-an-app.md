# Build an app

How to go from this repo to an app that people use and pay for. It has one example: a public quiz with a paid report and no accounts. Give your agent this page and your idea.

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
| What starts jobs     | A cron trigger each minute, and a run after a change             | A timer in the server process each minute, and a run after a change           |
| A long step of a job | Over 25 seconds, it waits for the next minute                    | It starts at once. A deploy cuts it off after 18 seconds, and it starts again |
| Limits on calls      | Counted by Cloudflare, apart at each of its locations            | Counted in the memory of the process. A restart or a deploy starts from zero  |

`docs/database.md` helps you choose the database.

<!-- end -->

## The words to know

- **Action.** One thing that a caller can do, such as "buy the report". Every action passes the same gate, which checks who may do it, the input and the payment.
- **Feature.** One folder in `src/server/business/`. Its interface file, `business/<feature>/<feature>.ts`, says what it offers. You read that file. Agents read the rest.
- **Job.** Work that runs after the answer, in steps that try again.
- **`PublicId`.** A long random ID. Whoever has it may read the thing, so it works in place of an account.

## The example: a public quiz

A visitor answers ten questions and sees a free result at once. Then they can pay once for the full report. They pay at Stripe, land on the report, and get its link by mail. Nobody signs in.

### 1. Turn sign-in off

Set `SIGN_IN` to `null` in `apps/app/settings.ts`. Then there is no `/auth` route, no sign-in page and no provider to pay for.

### 2. Put the quiz logic in a package of its own

The browser needs the logic for the free result. The server needs it for the paid report. But the browser may not import server code, and lint stops it. So put the logic in a third place that both can import.

1. Make `packages/<name>/package.json` with a `name` such as `@lugsail/quiz`, `"private": true`, `"type": "module"`, and `"exports"` with the path of your source file.
2. Add `"@lugsail/quiz": "workspace:*"` to `dependencies` in `apps/app/package.json`, and run `pnpm install`.
3. Write plain functions: answers in, result out. No network, no database, no clock. Do not import `effect` there, because the browser would download it.
4. Return data, such as a score and the key of a text. The words go in `messages/`, like all other text.
5. Put its tests in `apps/app/test/server/`. CI runs the tests of the app only.

<!-- only: own-server -->

On your own server, add this line to the `Dockerfile`, below the same line for `apps/app/package.json`. Add one for each new package:

```dockerfile
    --mount=type=bind,source=packages/<name>/package.json,target=packages/<name>/package.json \
```

The first install then knows the package. Without the line, that install leaves it out, and the build step after it has to install everything a second time. We tried it: the image still builds, but each change of code takes longer.

<!-- end -->

### 3. Make the public pages

The landing page says what the quiz gives and for whom. It is finished HTML, so search engines and agents can read it. `docs/rules/public-pages.md` shows how to add one.

The quiz itself needs clicks, so it is a page of the app. Add it to `client/routes/`, add its name to `client-routes.ts`, and link to it from the landing page with an ordinary link.

The free result is worked out in the browser with your package. There is no request, so it is instant and costs you nothing.

### 4. Sell the report with a priced action

Declare the action in `business/<feature>/<feature>.ts`:

```ts
export const actions = {
  buyReport: action({
    name: "buy_report",
    does: "Buy the full report of a quiz.",
    allowed: "anyone",
    once: true,
    costs: true,
    input: Schema.Struct({ answers: Answers }),
    output: Sold,
    refuses: [],
    price: {
      amount: 900,
      currency: "usd",
      title: "Full report",
      page: (id) => `/r?id=${id}`,
      backTo: "/quiz",
      makes: sendReport,
    },
  }),
};
```

- `amount` is in the smallest unit: 900 with `usd` is 9.00 USD. The price is in the code. No caller can send one.
- The action has no run function. The gate asks for the money, and you never call Stripe yourself. The start-up refuses a priced action that breaks a rule.
- `input` is saved in the order. So send the answers, never the score: a caller can make up a score. Give each text and list a maximum.
- `makes` is the job that starts when the order is paid. Step 6 declares it.
- `page` is where the buyer lands after paying. `backTo` is where they land when they go back.

Give it a route with `serveJson`, in `publicArea`. The page calls it with two headers: `idempotency-key`, a new `crypto.randomUUID()` for each purchase, and `x-pay-with: checkout`. The answer is 402, which means "pay first". `call` from `src/client/api.ts` throws an `ApiError`, and its `problem` has `payment.payAt`. Send the browser there.

A priced action must have `costs: true`, and that needs the check against bots. `docs/deploy.md` has the steps.

Payments are off until you set `PAYMENTS` in `settings.ts` and give the app its two secrets of Stripe. `docs/deploy.md` has the steps. Locally, a fake Stripe takes the money: http://localhost:5173/__e2e/shop shows a purchase from start to end.

### 5. Show the report at `/r?id=<id>`

The ID is the order ID. It is in the query string and never in the path, because the traces of the host keep each path.

1. Declare a second public action, one that takes the ID and shows the report. Give it no price.
2. In its run function, call `Orders.read` first. While the order is open, it asks Stripe. Then call `Orders.readPaid`. It gives back the input of a paid order, and nothing for any other.
3. Work out the full report from that input, with the package of step 2.
4. List `not-paid` in `refuses`, and let `Orders.readPaid` refuse. The page then says in the language of the reader that the order is not paid yet, and links to Checkout as long as the order can still be paid.
5. Draw the page with `pagesAt` and `showPage`. The part "Add a page made from data" in `docs/rules/public-pages.md` has the steps.

The quiz gives the same report for the same answers, so there is no table for reports. Add one only when a report cannot be made again, such as a text from an AI model.

After a refund, `Orders.readPaid` stops giving the input, so the page closes by itself.

### 6. Start the job after the payment

The buyer may close the browser right after paying. So the mail cannot depend on the page. It is a job, and the payment starts it. This one only sends the link, because the page works the report out by itself:

```ts
const sendReport = job({
  name: "send_report",
  does: "Send the link of a report that was paid for.",
  input: PaidOrder,
  steps: mailSteps,
});
```

- List the job in `jobs` of the feature, with `mailSteps` as its last steps. `docs/modules.md` shows how.
- Name the job in the price, as `makes`. The step that marks the order as paid adds the job, so there is never a paid order without its job. Its input is `PaidOrder`, which holds the order ID.
- Call `Orders.readPaid` in the first step. Then a refunded order makes nothing. It also gives the `email` that the buyer typed at Stripe.
- If an AI writes the report, that is one more step in front of the mail, and a step that saves the text.

### 7. Send the link by mail

Declare the mail in `emails` of the feature. Its `path` is `/r?id=<id>`. Send the link, never the report itself: a mail gets forwarded and stays in an inbox for years.

Stripe sends the receipt. Your mail sends only the link.

A buyer who lost the mail types their address and gets the links again, with the action `resend_links`. It sends one mail a day to an address.

### 8. When Stripe is late

You do not build this part. It is here so that you know what happens:

- The page asks Stripe, at most once in five seconds, while the order is open.
- Stripe also calls the app when something changes. The app does not trust the call. It asks Stripe what is true.
- Every hour, a job looks for orders that both of these missed.

### 9. Try it, then ship it

Run `vp run dev` and go through it as a visitor. Mails do not leave your machine: see them at http://localhost:5173/__e2e/mail. Then run `vp run check`.

Then deploy, and go through `docs/launch.md` before you tell people.

<!-- only: cloudflare -->

On Cloudflare, `docs/deploy.md` has the first deploy. The secrets of this example, for Turnstile, Resend and Stripe, go in the `production` environment on GitHub. The jobs start from a cron trigger, which can take 15 minutes to begin after the first deploy.

<!-- end -->

<!-- only: own-server -->

On your own server, the deploy guide has the first deploy. The secrets of this example, for Turnstile, Resend and Stripe, go in Infisical, and their names in `config/deploy.yml` and `.kamal/secrets`. The jobs start from a timer in the server itself, so there is nothing to set up. A deploy cuts off a step of a job after 18 seconds, and it runs again. If a step asks an AI model for a long text, you then pay for that twice.

<!-- end -->

The limits on calls stop bursts. They are no cap on what you spend. For that, you have the bot check and the payment.

## When the answers must stay in the browser

Some answers are too private to send, such as health or a birth date. An order saves its input. So a paid action that takes the answers also stores them.

Change three things:

1. **The paid action carries nothing personal.** Give it `input: noInput`, and a route with `serve`. The order then says that someone paid, and nothing about them. Stripe still knows the address and the name of the payer.
2. **The answers stay in the browser.** Keep them in `localStorage` before you send the buyer to Stripe, because the page goes away.
3. **The paid page works on the device.** Make `/r` a page in `client/routes/`, not one with `pagesAt`. It asks `GET /api/public/orders?id=<id>`. When `status` is `paid`, it computes the report from the saved answers.

Say these limits to your buyers and to yourself:

- The link in the mail opens the report only in the browser that has the answers. On another device, the page has to ask the questions again.
- The code of the paid report is in the browser. A person who reads code can get it without paying. If that is not acceptable, the answers have to go to the server.
- Do not put the answers in an event, a log or an address.

## Growing later

You add. You do not rewrite.

- **Accounts:** set `SIGN_IN`. Everyone who signs in gets a personal workspace.
- **Teams:** the same workspace with more members. Actions then name roles in `allowed`.
- **A second product:** one more priced action.
- **Longer work:** the part "When you outgrow the job runner" in `docs/modules.md` has the signs, and where to go.
