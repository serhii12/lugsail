import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { newPublicId } from "../../src/server/foundation/ids.ts";
import { captureEvents } from "../support/logs.ts";
import { ownTimes } from "../support/own-time.ts";
import type { openPurchases } from "../support/purchases.ts";
import type { ShopParts } from "../support/shop.ts";

const address = () => `${crypto.randomUUID()}@reader.example`;

// How the app hears of a payment when nobody looks at the page.
export const newsContract = (
  open: (parts?: Pick<ShopParts, "sendMail">) => ReturnType<typeof openPurchases>,
) => {
  // Apart, so that the clock of these tests is not the clock of the others in the file.
  describe("when Stripe or the buyer comes later", () => {
    const { goTo } = ownTimes();

    afterEach(() => {
      vi.restoreAllMocks();
    });

    describe("the webhook", () => {
      // The poster is bought with no input at all.
      it.each(["results", "posters"] as const)(
        "alone makes and mails the %s when the tab was closed",
        async (thing) => {
          const { askFor, mailsFor, runJobs, savedStatus, stripe, tell } = open();
          const { id, payAt } = await askFor(thing);

          expect((await tell("checkout.session.completed", stripe.pay(payAt))).status).toBe(200);
          await runJobs();
          expect([await savedStatus(id), mailsFor(id)]).toEqual(["paid", 1]);
        },
      );

      it("makes and mails it once when it comes three times, and the buyer at the same moment", async () => {
        const { ask, mailsFor, runJobs, statusOf, stripe, tell } = open();
        const { id, payAt } = await ask();
        const session = stripe.pay(payAt);

        const send = async () => {
          await tell("checkout.session.completed", session, "the-same");

          return runJobs();
        };

        await Promise.all([send(), statusOf(id), send(), send()]);
        await runJobs();
        expect([await statusOf(id), mailsFor(id)]).toEqual(["paid", 1]);
      });

      it("is only a reason to look, so an old event changes nothing", async () => {
        const { ask, readResult, runJobs, savedStatus, stripe, tell } = open();
        const { id, payAt } = await ask();

        // It says completed and paid, but Stripe says that the money went back since.
        const session = stripe.pay(payAt);

        stripe.refund(session, 1200);
        await tell("checkout.session.completed", session);
        await runJobs();
        expect([await savedStatus(id), (await readResult(id)).status]).toEqual(["refunded", 409]);
      });

      it("closes and opens an order with each refund and dispute", async () => {
        const { bought, readResult, runJobs, savedStatus, stripe, tell } = open();
        const { id, session } = await bought();

        const after = async (...news: Parameters<typeof tell>) => {
          expect((await tell(...news)).status).toBe(200);
          await runJobs();

          return [await savedStatus(id), (await readResult(id)).status];
        };

        expect(await after("refund.created", stripe.refund(session, 500))).toEqual(["paid", 200]);

        const rest = stripe.refund(session, 700);

        expect(await after("refund.created", rest)).toEqual(["refunded", 409]);
        rest.status = "failed";
        expect(await after("refund.failed", rest)).toEqual(["paid", 200]);

        const dispute = stripe.dispute(session, "needs_response");

        expect(await after("charge.dispute.created", dispute)).toEqual(["disputed", 409]);
        dispute.status = "won";
        expect(await after("charge.dispute.closed", dispute)).toEqual(["paid", 200]);
      });

      it("tells the owner once of a second payment for one order, and pays nothing back", async () => {
        const { ask, eventsOf, runJobs, savedStatus, stripe, tell } = open();
        const { id, payAt } = await ask();
        const again = stripe.openAgain(payAt);
        const events = captureEvents();

        await tell("checkout.session.completed", stripe.pay(payAt));

        const second = stripe.pay(again);

        await tell("checkout.session.completed", second);
        await tell("checkout.session.completed", second);
        await runJobs();

        expect(events.text().split('"job_note":"second-payment"')).toHaveLength(2);
        expect(await eventsOf(id)).toEqual(["order.opened", "order.paid", "order.second_payment"]);
        expect([await savedStatus(id), second.payment?.refunds]).toEqual(["paid", []]);
      });
    });

    describe("what was paid for", () => {
      it("waits while the payment is held, and is made once when the money is there again", async () => {
        const { bought, jobOf, mailsFor, runJobs, statusOf, stripe, sync } = open();
        const early = await bought();

        // Before the first step of its job.
        const dispute = stripe.dispute(early.session, "needs_response");

        await sync(early.session.id);
        await runJobs();
        expect([mailsFor(early.id), await jobOf(early.id)]).toEqual([0, "waiting"]);

        const late = await bought();

        await runJobs();
        expect(mailsFor(late.id)).toBe(1);

        const refund = stripe.refund(late.session, 1200);

        await sync(late.session.id);
        // Far beyond the time that a step has for all of its tries.
        goTo(3 * 24 * 60);
        await runJobs();
        expect([mailsFor(early.id), await jobOf(early.id)]).toEqual([0, "waiting"]);

        dispute.status = "won";
        refund.status = "failed";
        await Promise.all([early, late].map(({ session }) => sync(session.id)));
        await runJobs();

        for (const { id } of [early, late]) {
          expect(mailsFor(id)).toBe(1);
        }

        expect([await statusOf(early.id), await jobOf(early.id)]).toEqual(["paid", "done"]);
        expect([await statusOf(late.id), await jobOf(late.id)]).toEqual(["paid", "done"]);
      });

      // The refund comes after a runner took the job, and before its step reads the order.
      it("gives nothing to a step that runs while the payment goes, and lets it wait", async () => {
        const { bought, outcomeInJob, stripe, sync } = open();
        const { id, session } = await bought();

        expect(await outcomeInJob(id)).toBe("made");
        stripe.refund(session, 1200);
        await sync(session.id);
        expect(await outcomeInJob(id)).toBe("on-hold");
        expect(await outcomeInJob(newPublicId())).toBe("give-up");
      });

      it("goes on at the step where it was held, with all of its tries", async () => {
        let isDown = true;
        const sent: string[] = [];

        const { bought, jobOf, runJobs, stripe, sync } = open({
          sendMail: async (_url, init) => {
            if (isDown) {
              return Response.json({}, { status: 500 });
            }

            sent.push(await new Response(init.body).text());

            return Response.json({ id: "1" });
          },
        });

        const { id, session } = await bought();

        await runJobs();

        const refund = stripe.refund(session, 1200);

        await sync(session.id);
        isDown = false;
        goTo(30 * 60);
        await runJobs();
        expect([sent, await jobOf(id)]).toEqual([[], "waiting"]);

        refund.status = "failed";
        await sync(session.id);
        await runJobs();
        expect([sent.length, await jobOf(id)]).toEqual([1, "done"]);
      });
    });

    describe("a job whose runner went silent", () => {
      // The hold lifts after 30 hours, far beyond the time that a step has.
      it.each([30, 54])("is made when the next runner comes after %i hours", async (hours) => {
        const { bought, dieInStep, jobOf, mailsFor, runJobs, stripe, sync } = open();
        const { id, session } = await bought();

        expect(await dieInStep("make_result", Date.now())).toBe(true);

        const refund = stripe.refund(session, 1200);

        await sync(session.id);
        goTo(30 * 60);
        await runJobs();
        expect([mailsFor(id), await jobOf(id)]).toEqual([0, "running"]);

        refund.status = "failed";
        await sync(session.id);
        goTo(hours * 60);
        await runJobs();
        expect([mailsFor(id), await jobOf(id)]).toEqual([1, "done"]);
      });

      it("runs the step again with the same key, and drops the late answer of a slow runner", async () => {
        const keys: Array<string | null> = [];
        const entered = Promise.withResolvers<void>();
        const answer = Promise.withResolvers<void>();

        const { bought, jobOf, runJobs, stripe, sync } = open({
          sendMail: async (_url, init) => {
            keys.push(new Headers(init.headers).get("idempotency-key"));

            if (keys.length === 1) {
              entered.resolve();
              await answer.promise;
            }

            return Response.json({ id: "1" });
          },
        });

        const { id, session } = await bought();
        const slow = runJobs();

        await entered.promise;

        const refund = stripe.refund(session, 1200);

        await sync(session.id);
        // Its lease is over by then.
        goTo(10);
        refund.status = "failed";
        await sync(session.id);
        await runJobs();
        expect(await jobOf(id)).toBe("done");

        const events = captureEvents();

        answer.resolve();
        await slow;
        expect(events.text()).toContain('"job_outcome":"taken-over"');
        expect(await jobOf(id)).toBe("done");
        expect(keys).toEqual([expect.any(String), keys[0]]);
      });
    });

    describe("asking for the links again", () => {
      it("mails the paid orders of that address only, once a day", async () => {
        const { ask, mailsTo, resendLinks, runJobs, stripe, sync } = open();
        const [mine, other] = [address(), address()];
        const links: string[] = [];

        const buy = async (email: string) => {
          const { id, payAt } = await ask();
          const session = stripe.pay(payAt, email);

          await sync(session.id);

          return { id, session };
        };

        const [first, second, refunded] = [await buy(mine), await buy(mine), await buy(mine)];
        const theirs = await buy(other);

        stripe.refund(refunded.session, 1200);
        await sync(refunded.session.id);
        await runJobs();

        const before = mailsTo(mine).length;

        expect((await resendLinks(mine.toUpperCase())).status).toBe(200);
        await runJobs();
        await resendLinks(mine);
        await runJobs();

        const sent = mailsTo(mine).slice(before);

        expect(sent).toHaveLength(1);
        links.push(...(sent[0]?.match(/id=[\w-]{43}/gu) ?? []));
        expect(new Set(links)).toEqual(new Set([`id=${first.id}`, `id=${second.id}`]));
        expect(sent[0]).not.toContain(theirs.id);
      });

      it("mails each saved address its own links only, and never what the caller typed", async () => {
        const { ask, mailsTo, resendLinks, runJobs, stripe, sync } = open();
        const rest = address();
        const [large, one] = [`Ana.${rest}`, `ana.${rest}`];
        const typed = one.toUpperCase();

        const buy = async (email: string) => {
          const { id, payAt } = await ask();

          await sync(stripe.pay(payAt, email).id);

          return id;
        };

        const ids = [await buy(large), await buy(one)];

        await runJobs();

        const before = [large, one].map((to) => mailsTo(to).length);

        await resendLinks(typed);
        await runJobs();
        await resendLinks(large);
        await runJobs();

        const mails = [large, one].map((to, index) => mailsTo(to).slice(before[index]));

        expect(mails.map((each) => each.length)).toEqual([1, 1]);
        expect(mails.map(([text]) => ids.filter((id) => text?.includes(id)))).toEqual(
          ids.map((id) => [id]),
        );
        expect(mailsTo(typed)).toEqual([]);
      });

      it("answers the same for an address that bought nothing, and mails nothing", async () => {
        const { bought, mailsTo, resendLinks, runJobs } = open();
        const nobody = address();

        await bought();

        const [unknown, known] = [await resendLinks(nobody), await resendLinks("ana@example.com")];

        expect([unknown.status, await unknown.text()]).toEqual([known.status, await known.text()]);
        await runJobs();
        expect(mailsTo(nobody)).toEqual([]);
      });

      it("mails an address that paid later the same day", async () => {
        const { ask, mailsTo, resendLinks, runJobs, stripe, sync } = open();
        const buyer = address();

        await resendLinks(buyer);
        await runJobs();
        await sync(stripe.pay((await ask()).payAt, buyer).id);
        await runJobs();

        const before = mailsTo(buyer).length;

        await resendLinks(buyer);
        await runJobs();
        expect(mailsTo(buyer)).toHaveLength(before + 1);
      });

      it("never mails the links to an address that only looks the same", async () => {
        const { ask, mailsTo, resendLinks, runJobs, stripe, sync } = open();
        const buyer = `k${address()}`;
        // The Kelvin sign, which has the small letter k.
        const other = buyer.replace("k", "\u{212A}");

        await sync(stripe.pay((await ask()).payAt, buyer).id);
        await resendLinks(other);
        await runJobs();
        expect(mailsTo(other)).toEqual([]);
      });
    });

    describe("the hourly repair", () => {
      it("finds the payment that no webhook told of, and makes and mails it once", async () => {
        const { ask, bought, mailsFor, runJobs, savedStatus, stripe } = open();
        const { id, payAt } = await ask();

        stripe.pay(payAt);
        goTo(5);

        const young = await ask();

        stripe.pay(young.payAt);

        const refunded = await bought();
        const disputed = await bought();

        stripe.refund(refunded.session, 1200);
        stripe.dispute(disputed.session, "lost");
        goTo(12);
        await runJobs();
        expect(await Promise.all([id, young.id].map(savedStatus))).toEqual(["paid", "open"]);
        expect(await Promise.all([refunded.id, disputed.id].map(savedStatus))).toEqual([
          "refunded",
          "disputed",
        ]);

        goTo(72);
        await runJobs();
        expect(await savedStatus(young.id)).toBe("paid");
        expect([id, young.id].map(mailsFor)).toEqual([1, 1]);
      });
    });
  });
};
