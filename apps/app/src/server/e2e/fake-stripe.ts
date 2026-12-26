type RefundStatus = "pending" | "requires_action" | "succeeded" | "failed" | "canceled";

interface Refund {
  readonly id: string;
  readonly amount: number;
  status: RefundStatus;
}

interface Dispute {
  readonly id: string;
  status: string;
}

interface Payment {
  readonly id: string;
  readonly metadata: Readonly<Record<string, string>>;
  status: "processing" | "succeeded" | "requires_payment_method";
  // Oldest first.
  readonly refunds: Refund[];
  readonly disputes: Dispute[];
}

interface Session {
  readonly id: string;
  client_reference_id: string | null;
  readonly success_url: string;
  readonly cancel_url: string | null;
  readonly metadata: Readonly<Record<string, string>>;
  // Stripe gives these to the payment that it makes when the buyer pays.
  readonly paymentMetadata: Readonly<Record<string, string>>;
  readonly productName: string;
  amount_total: number;
  currency: string;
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

const INVALID = failure(400, "invalid_request_error");

// Newest first, ten at a time unless asked otherwise.
const pageOf = (items: ReadonlyArray<Refund | Dispute>, asked: URLSearchParams): Answer => {
  const limit = Number(asked.get("limit") ?? 10);
  const after = asked.get("starting_after");
  const newestFirst = items.toReversed();
  const last = newestFirst.findIndex(({ id }) => id === after);

  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || (after !== null && last === -1)) {
    return INVALID;
  }

  const rest = newestFirst.slice(last + 1);

  return {
    status: 200,
    body: { object: "list", data: rest.slice(0, limit), has_more: rest.length > limit },
  };
};

const PAY_PAGE = "https://checkout.stripe.test/c/pay/";

const paymentIn = (payment: Payment | null, isExpanded: boolean) =>
  payment !== null && isExpanded
    ? { id: payment.id, status: payment.status, metadata: payment.metadata }
    : (payment?.id ?? null);

const bodyOf = (session: Session, asked: URLSearchParams): Answer => {
  const { payment, email, paymentMetadata: _given, productName: _name, ...shown } = session;
  const expanded = asked.getAll("expand[]");

  return expanded.some((field) => field !== "payment_intent")
    ? INVALID
    : {
        status: 200,
        body: {
          object: "checkout.session",
          ...shown,
          url: session.status === "open" ? `${PAY_PAGE}${session.id}` : null,
          customer_details: email === null ? null : { email },
          payment_intent: paymentIn(payment, expanded.length > 0),
        },
      };
};

const metadataIn = (form: URLSearchParams, prefix: string): Record<string, string> =>
  Object.fromEntries(
    [...form].flatMap(([name, value]) =>
      name.startsWith(`${prefix}[`) ? [[name.slice(prefix.length + 1, -1), value]] : [],
    ),
  );

const REQUIRED = [
  "success_url",
  "line_items[0][quantity]",
  "line_items[0][price_data][currency]",
  "line_items[0][price_data][unit_amount]",
  "line_items[0][price_data][product_data][name]",
];

const newSession = (form: URLSearchParams): Session | null =>
  form.get("mode") !== "payment" || REQUIRED.some((name) => (form.get(name) ?? "") === "")
    ? null
    : {
        id: `cs_test_${crypto.randomUUID()}`,
        client_reference_id: form.get("client_reference_id"),
        success_url: form.get("success_url") ?? "",
        cancel_url: form.get("cancel_url"),
        metadata: metadataIn(form, "metadata"),
        paymentMetadata: metadataIn(form, "payment_intent_data[metadata]"),
        productName: form.get("line_items[0][price_data][product_data][name]") ?? "",
        amount_total:
          Number(form.get("line_items[0][price_data][unit_amount]")) *
          Number(form.get("line_items[0][quantity]")),
        currency: form.get("line_items[0][price_data][currency]") ?? "",
        status: "open",
        payment_status: "unpaid",
        email: null,
        payment: null,
      };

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
    session.payment = {
      id: `pi_${crypto.randomUUID()}`,
      metadata: session.paymentMetadata,
      status: isInstant ? "succeeded" : "processing",
      refunds: [],
      disputes: [],
    };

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
    refund: ({ payment }: Session, amount: number, status: RefundStatus = "succeeded") => {
      const refund: Refund = { id: `re_${crypto.randomUUID()}`, amount, status };

      payment?.refunds.push(refund);

      return refund;
    },
    dispute: ({ payment }: Session, status: string) => {
      const dispute: Dispute = { id: `du_${crypto.randomUUID()}`, status };

      payment?.disputes.push(dispute);

      return dispute;
    },
  };
};

const SESSIONS = "/v1/checkout/sessions";

export const createFakeStripe = (secretKey: string, version: string) => {
  const sessions = new Map<string, Session>();
  const keys = new Map<string, { readonly request: string; readonly answer: Answer }>();
  let failures = 0;

  const create = (form: URLSearchParams): Answer => {
    if (failures > 0) {
      failures -= 1;

      return failure(500, "api_error");
    }

    const session = newSession(form);

    if (session === null) {
      return INVALID;
    }

    sessions.set(session.id, session);

    return bodyOf(session, form);
  };

  const expire = (id: string, form: URLSearchParams): Answer => {
    const session = sessions.get(id);

    if (session?.status !== "open") {
      return INVALID;
    }

    session.status = "expired";

    return bodyOf(session, form);
  };

  const write = (pathname: string, form: URLSearchParams): Answer => {
    const [, id] = /^\/v1\/checkout\/sessions\/([^/]+)\/expire$/u.exec(pathname) ?? [];

    if (id !== undefined) {
      return expire(id, form);
    }

    return pathname === SESSIONS ? create(form) : failure(404, "invalid_request_error");
  };

  // A key keeps its first answer, a 500 too, but not one to wrong parameters.
  const writeOnce = (pathname: string, body: string, key: string | null) => {
    const request = `${pathname}?${body}`;
    const earlier = key === null ? undefined : keys.get(key);

    if (earlier !== undefined) {
      return earlier.request === request
        ? { ...earlier.answer, isReplay: true }
        : failure(400, "idempotency_error");
    }

    const answer = write(pathname, new URLSearchParams(body));

    if (key !== null && answer !== INVALID) {
      keys.set(key, { request, answer });
    }

    return answer;
  };

  const read = ({ pathname, searchParams }: URL): Answer => {
    const session = sessions.get(pathname.replace(`${SESSIONS}/`, ""));

    if (session !== undefined) {
      return bodyOf(session, searchParams);
    }

    const payment = [...sessions.values()]
      .map((held) => held.payment)
      .find((held) => held?.id === searchParams.get("payment_intent"));

    const lists = new Map([
      ["/v1/refunds", payment?.refunds],
      ["/v1/disputes", payment?.disputes],
    ]);

    const list = lists.get(pathname);

    return list === undefined ? failure(404, "invalid_request_error") : pageOf(list, searchParams);
  };

  const answerTo = (
    url: URL,
    { method, headers }: RequestInit,
    body: string,
  ): Answer & { readonly isReplay?: boolean } => {
    const sent = new Headers(headers);

    if (sent.get("authorization") !== `Bearer ${secretKey}`) {
      return failure(401, "invalid_request_error");
    }

    if (sent.get("stripe-version") !== version) {
      return INVALID;
    }

    return method === "POST"
      ? writeOnce(url.pathname, body, sent.get("idempotency-key"))
      : read(url);
  };

  return {
    ...peopleOf(sessions),
    sessions,
    // As Stripe does after a day.
    forgetKeys: () => {
      keys.clear();
    },
    // The next calls that make a session break inside Stripe.
    breakNext: (count: number) => {
      failures = count;
    },
    fetcher: async (url: string, init: RequestInit): Promise<Response> => {
      const sent = await new Response(init.body ?? null).text();
      const { status, body, isReplay = false } = answerTo(new URL(url), init, sent);

      return Response.json(body, {
        status,
        headers: isReplay ? { "idempotent-replayed": "true" } : {},
      });
    },
  };
};
