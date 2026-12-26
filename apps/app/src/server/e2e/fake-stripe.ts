// Local modes and tests only: the part of Stripe that sells through Checkout. Never part of the
// production Worker.
//
// It answers as docs.stripe.com/api says for version 2026-12-16.endive: a session starts open and
// unpaid, a key gives its first answer again and refuses other fields, and a list has `has_more`.

type Refund = "pending" | "requires_action" | "succeeded" | "failed" | "canceled";

interface Payment {
  readonly id: string;
  status: "processing" | "succeeded" | "requires_payment_method";
  readonly refunds: Array<{ readonly id: string; readonly amount: number; status: Refund }>;
  readonly disputes: Array<{ readonly id: string; status: string }>;
}

interface Session {
  readonly id: string;
  client_reference_id: string | null;
  readonly success_url: string | null;
  amount_total: number;
  currency: string | null;
  status: "open" | "complete" | "expired";
  payment_status: "paid" | "unpaid";
  email: string | null;
  payment: Payment | null;
}

interface Answer {
  readonly status: number;
  readonly body: object;
}

const failure = (status: number, type: string): Answer => ({ status, body: { error: { type } } });

const listOf = (data: ReadonlyArray<object>): Answer => ({
  status: 200,
  body: { object: "list", data, has_more: false },
});

const PAY_PAGE = "https://checkout.stripe.test/c/pay/";

const bodyOf = ({ payment, email, ...session }: Session): Answer => ({
  status: 200,
  body: {
    object: "checkout.session",
    ...session,
    url: session.status === "open" ? `${PAY_PAGE}${session.id}` : null,
    customer_details: email === null ? null : { email },
    payment_intent: payment === null ? null : { id: payment.id, status: payment.status },
  },
});

const newSession = (form: URLSearchParams): Session => ({
  id: `cs_test_${crypto.randomUUID()}`,
  client_reference_id: form.get("client_reference_id"),
  success_url: form.get("success_url"),
  amount_total:
    Number(form.get("line_items[0][price_data][unit_amount]")) *
    Number(form.get("line_items[0][quantity]")),
  currency: form.get("line_items[0][price_data][currency]"),
  status: "open",
  payment_status: "unpaid",
  email: null,
  payment: null,
});

const newPayment = (status: Payment["status"]): Payment => ({
  id: `pi_${crypto.randomUUID()}`,
  status,
  refunds: [],
  disputes: [],
});

// What a buyer, a bank or the owner does at Stripe.
const peopleOf = (sessions: ReadonlyMap<string, Session>) => {
  const sessionAt = (payAt: string): Session => {
    const session = sessions.get(payAt.replace(PAY_PAGE, ""));

    if (session === undefined) {
      throw new Error("There is no such place to pay");
    }

    return session;
  };

  const complete = (payAt: string, isInstant: boolean): Session => {
    const session = sessionAt(payAt);

    if (session.status !== "open") {
      throw new Error("This session is closed, so nobody can pay in it");
    }

    session.status = "complete";
    session.payment_status = isInstant ? "paid" : "unpaid";
    session.email = "ana@example.com";
    session.payment = newPayment(isInstant ? "succeeded" : "processing");

    return session;
  };

  return {
    pay: (payAt: string) => complete(payAt, true),
    // With a bank debit, which takes days. `endDebit` says how it ended.
    startDebit: (payAt: string) => complete(payAt, false),
    endDebit: (session: Session, isPaid: boolean) => {
      session.payment_status = isPaid ? "paid" : "unpaid";
      session.payment!.status = isPaid ? "succeeded" : "requires_payment_method";
    },
    expire: (payAt: string) => {
      sessionAt(payAt).status = "expired";
    },
    refund: ({ payment }: Session, amount: number, status: Refund = "succeeded") => {
      const refund = { id: `re_${crypto.randomUUID()}`, amount, status };

      payment?.refunds.push(refund);

      return refund;
    },
    dispute: ({ payment }: Session, status: string) => {
      const dispute = { id: `du_${crypto.randomUUID()}`, status };

      payment?.disputes.push(dispute);

      return dispute;
    },
  };
};

export const createFakeStripe = (secretKey: string, version: string) => {
  const sessions = new Map<string, Session>();
  const keys = new Map<string, { readonly fields: string; readonly answer: Answer }>();

  const create = (key: string, form: URLSearchParams): Answer => {
    const earlier = keys.get(key);
    const fields = form.toString();

    if (earlier !== undefined) {
      return earlier.fields === fields ? earlier.answer : failure(400, "idempotency_error");
    }

    const session = newSession(form);
    const answer = bodyOf(session);

    sessions.set(session.id, session);
    keys.set(key, { fields, answer });

    return answer;
  };

  const read = ({ pathname, searchParams }: URL): Answer => {
    const session = sessions.get(pathname.replace("/v1/checkout/sessions/", ""));

    if (session !== undefined) {
      return bodyOf(session);
    }

    const payment = [...sessions.values()]
      .map((held) => held.payment)
      .find((held) => held?.id === searchParams.get("payment_intent"));

    const lists = new Map([
      ["/v1/refunds", payment?.refunds],
      ["/v1/disputes", payment?.disputes],
    ]);

    const list = lists.get(pathname);

    return list === undefined ? failure(404, "invalid_request_error") : listOf(list);
  };

  const answerTo = (url: string, { method, headers }: RequestInit, body: string): Answer => {
    const sent = new Headers(headers);

    if (sent.get("authorization") !== `Bearer ${secretKey}`) {
      return failure(401, "invalid_request_error");
    }

    if (sent.get("stripe-version") !== version) {
      return failure(400, "invalid_request_error");
    }

    return method === "POST"
      ? create(sent.get("idempotency-key") ?? "", new URLSearchParams(body))
      : read(new URL(url));
  };

  return {
    ...peopleOf(sessions),
    sessions,
    // As Stripe does after a day.
    forgetKeys: () => {
      keys.clear();
    },
    fetcher: async (url: string, init: RequestInit): Promise<Response> => {
      const sent = await new Response(init.body ?? null).text();
      const { status, body } = answerTo(url, init, sent);

      return Response.json(body, { status });
    },
  };
};
