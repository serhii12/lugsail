import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { captureEvents } from "../support/logs.ts";
import type { openPurchases } from "../support/purchases.ts";

const MINUTE = 60_000;

// Only the clock stands still. The databases need their timers.
const setClock = (now: number) => vi.useFakeTimers({ toFake: ["Date"], now });

const address = () => `${crypto.randomUUID()}@reader.example`;

// How the app hears of a payment when nobody looks at the page.
export const newsContract = (open: () => ReturnType<typeof openPurchases>) => {
  // Apart, so that the clock of these tests is not the clock of the others in the file.
  describe("when Stripe or the buyer comes later", () => {
    // Before the jobs and orders of every other test, which share the database. So a run here has only
    // the work of its own test.
    beforeEach(() => {
      setClock(Date.UTC(2019, 0, 20, 10));
    });

    afterEach(() => {
      vi.useRealTimers();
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
      it("makes what was paid for once, also when it is paid again after a refund", async () => {
        const { bought, mailsFor, runJobs, statusOf, stripe, sync } = open();
        const { id, session } = await bought();
        const refund = stripe.refund(session, 1200);

        await Promise.all([sync(session.id), sync(session.id)]);
        // The job was there before the refund, and its first step sees it.
        await runJobs();
        expect(mailsFor(id)).toBe(0);

        const other = await bought();

        await runJobs();
        expect(mailsFor(other.id)).toBe(1);

        const again = stripe.refund(other.session, 1200);

        await sync(other.session.id);
        [refund.status, again.status] = ["failed", "failed"];
        await sync(other.session.id);
        await runJobs();
        expect([await statusOf(other.id), mailsFor(other.id)]).toEqual(["paid", 1]);
      });
    });

    describe("asking for the links again", () => {
      it("mails the paid orders of that address only, once a day", async () => {
        setClock(Date.UTC(2019, 1, 1, 10));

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

        const sent = mailsTo(mine.toUpperCase()).concat(mailsTo(mine).slice(before));

        expect(sent).toHaveLength(1);
        links.push(...(sent[0]?.match(/id=[\w-]{43}/gu) ?? []));
        expect(new Set(links)).toEqual(new Set([`id=${first.id}`, `id=${second.id}`]));
        expect(sent[0]).not.toContain(theirs.id);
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
        // Earlier than the other tests here, so that no open order of theirs is old enough.
        const start = Date.UTC(2019, 0, 5, 10, 30);

        setClock(start);

        const { ask, bought, mailsFor, runJobs, savedStatus, stripe } = open();
        const { id, payAt } = await ask();

        stripe.pay(payAt);
        setClock(start + 5 * MINUTE);

        const young = await ask();

        stripe.pay(young.payAt);

        const refunded = await bought();
        const disputed = await bought();

        stripe.refund(refunded.session, 1200);
        stripe.dispute(disputed.session, "lost");
        setClock(start + 12 * MINUTE);
        await runJobs();
        expect(await Promise.all([id, young.id].map(savedStatus))).toEqual(["paid", "open"]);
        expect(await Promise.all([refunded.id, disputed.id].map(savedStatus))).toEqual([
          "refunded",
          "disputed",
        ]);

        setClock(start + 72 * MINUTE);
        await runJobs();
        expect(await savedStatus(young.id)).toBe("paid");
        expect([id, young.id].map(mailsFor)).toEqual([1, 1]);
      });
    });
  });
};
