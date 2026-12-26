import { describe, expect, it } from "vite-plus/test";

import {
  type CheckoutSession,
  type Reading,
  statusFrom,
} from "../../src/server/business/orders/internal/moves.ts";

const reading = (
  status: CheckoutSession["status"],
  payment_status: CheckoutSession["payment_status"],
  more: Partial<Omit<Reading, "session">> = {},
  payment: NonNullable<CheckoutSession["payment_intent"]>["status"] = "processing",
): Reading => ({
  session: {
    id: "cs_1",
    client_reference_id: "order",
    amount_total: 1200,
    currency: "usd",
    status,
    payment_status,
    url: null,
    customer_details: null,
    payment_intent: { id: "pi_1", status: payment },
  },
  refunds: [],
  disputes: [],
  isWhole: true,
  ...more,
});

const paidWith = (more: Partial<Omit<Reading, "session">>) => reading("complete", "paid", more);

const refund = (amount: number, status: Reading["refunds"][number]["status"] = "succeeded") => ({
  id: "re_1",
  amount,
  status,
});

const disputeThat = (status: Reading["disputes"][number]["status"]) => ({ id: "du_1", status });

describe("the status of an order", () => {
  // Every pair that Stripe can send. The two pairs that contradict themselves open and close nothing.
  it.each([
    ["open", "unpaid", "open"],
    ["open", "paid", "open"],
    ["open", "no_payment_required", "open"],
    ["complete", "unpaid", "open"],
    ["complete", "paid", "paid"],
    ["complete", "no_payment_required", "open"],
    ["expired", "unpaid", "expired"],
    ["expired", "paid", "open"],
    ["expired", "no_payment_required", "open"],
  ] as const)("a session that is %s and %s makes it %s", (session, payment, status) => {
    expect(statusFrom(reading(session, payment))).toBe(status);
  });

  it.each([
    ["requires_payment_method", "expired"],
    ["canceled", "expired"],
    ["processing", "open"],
    ["requires_action", "open"],
  ] as const)("a payment that takes days and is %s makes it %s", (payment, status) => {
    expect(statusFrom(reading("complete", "unpaid", {}, payment))).toBe(status);
  });

  it("is refunded only when the refunds that succeeded add up to the amount", () => {
    expect(statusFrom(paidWith({ refunds: [refund(700), refund(499)] }))).toBe("paid");
    expect(statusFrom(paidWith({ refunds: [refund(700), refund(500)] }))).toBe("refunded");

    for (const status of ["pending", "requires_action", "failed", "canceled", null] as const) {
      expect(statusFrom(paidWith({ refunds: [refund(1200, status)] }))).toBe("paid");
    }
  });

  it.each([
    ["warning_needs_response", "paid"],
    ["warning_under_review", "paid"],
    ["warning_closed", "paid"],
    ["needs_response", "disputed"],
    ["under_review", "disputed"],
    ["appeal_needs_response", "disputed"],
    ["appeal_under_review", "disputed"],
    ["won", "paid"],
    ["lost", "disputed"],
    ["prevented", "paid"],
  ] as const)("a dispute that is %s makes it %s", (dispute, status) => {
    expect(statusFrom(paidWith({ disputes: [disputeThat("won"), disputeThat(dispute)] }))).toBe(
      status,
    );
  });

  it("is disputed also when it was refunded", () => {
    expect(
      statusFrom(paidWith({ refunds: [refund(1200)], disputes: [disputeThat("under_review")] })),
    ).toBe("disputed");
  });
});
