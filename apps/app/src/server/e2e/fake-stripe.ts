import { signEvent } from "./sign-event.ts";

type RefundStatus = "pending" | "requires_action" | "succeeded" | "failed" | "canceled";

interface OfPayment {
  readonly id: string;
  readonly payment_intent: string;
  // Unix seconds.
  readonly created: number;
}

interface Refund extends OfPayment {
  readonly object: "refund";
  readonly amount: number;
  status: RefundStatus;
}

interface Dispute extends OfPayment {
  readonly object: "dispute";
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

// The two filters of these lists that the app uses.
const matching = <A extends OfPayment>(items: ReadonlyArray<A>, asked: URLSearchParams) =>
  items.filter(
    ({ payment_intent: payment, created }) =>
      payment === (asked.get("payment_intent") ?? payment) &&
      created >= Number(asked.get("created[gte]") ?? 0),
  );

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

const paymentIn = (payment: Payment | null, isExpanded: boolean) =>
  payment !== null && isExpanded
    ? { id: payment.id, status: payment.status, metadata: payment.metadata }
    : (payment?.id ?? null);

const bodyOf = (session: Session, asked: URLSearchParams, payPage: string): Answer => {
  const { payment, email, paymentMetadata: _given, productName: _name, ...shown } = session;
  const expanded = asked.getAll("expand[]");

  return expanded.some((field) => field !== "payment_intent")
    ? INVALID
    : {
        status: 200,
        body: {
          object: "checkout.session",
          ...shown,
          url: session.status === "open" ? `${payPage}${session.id}` : null,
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

const newOf = (prefix: string, payment: Payment | null) => ({
  id: `${prefix}_${crypto.randomUUID()}`,
  payment_intent: payment?.id ?? "",
  created: Math.floor(Date.now() / 1_000),
});

// What a buyer, a bank or the owner does at Stripe.
const peopleOf = (sessions: Map<string, Session>, payPage: string) => {
  const sessionAt = (payAt: string): Session => {
    const session = sessions.get(payAt.replace(payPage, ""));

    if (session === undefined) {
      throw new Error("There is no such place to pay");
    }

    return session;
  };

  const complete = (payAt: string, isInstant: boolean, email = "ana@example.com"): Session => {
    const session = sessionAt(payAt);

    if (session.status !== "open") {
      throw new Error("This session is closed, so nobody can pay in it");
    }

    session.status = "complete";
    session.payment_status = isInstant ? "paid" : "unpaid";
    session.email = email;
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
    pay: (payAt: string, email?: string) => complete(payAt, true, email),
    // Another session for the same order, as when the answer of Stripe was lost. Gives its address.
    openAgain: (payAt: string) => {
      const id = `cs_test_${crypto.randomUUID()}`;
      const { payment: _paid, ...session } = sessionAt(payAt);

      sessions.set(id, {
        ...session,
        id,
        status: "open",
        payment_status: "unpaid",
        email: null,
        payment: null,
      });

      return `${payPage}${id}`;
    },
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
      const refund: Refund = { ...newOf("re", payment), object: "refund", amount, status };

      payment?.refunds.push(refund);

      return refund;
    },
    dispute: ({ payment }: Session, status: string) => {
      const dispute: Dispute = { ...newOf("du", payment), object: "dispute", status };

      payment?.disputes.push(dispute);

      return dispute;
    },
  };
};

const SESSIONS = "/v1/checkout/sessions";

interface FakeSettings {
  readonly secretKey: string;
  readonly webhookSecret: string;
  readonly version: string;
  // Where a person pays. The ID of the session comes after it.
  readonly payPage?: string;
}

export const createFakeStripe = ({
  secretKey,
  webhookSecret,
  version,
  payPage = "https://checkout.stripe.test/c/pay/",
}: FakeSettings) => {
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

    return bodyOf(session, form, payPage);
  };

  const expire = (id: string, form: URLSearchParams): Answer => {
    const session = sessions.get(id);

    if (session?.status !== "open") {
      return INVALID;
    }

    session.status = "expired";

    return bodyOf(session, form, payPage);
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
      return bodyOf(session, searchParams, payPage);
    }

    const payments = [...sessions.values()].flatMap(({ payment }) => payment ?? []);

    const lists = new Map<string, ReadonlyArray<Refund | Dispute>>([
      ["/v1/refunds", payments.flatMap(({ refunds }) => refunds)],
      ["/v1/disputes", payments.flatMap(({ disputes }) => disputes)],
    ]);

    const list = lists.get(pathname);

    return list === undefined
      ? failure(404, "invalid_request_error")
      : pageOf(matching(list, searchParams), searchParams);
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
    ...peopleOf(sessions, payPage),
    // What Stripe sends to the webhook. The same event has the same ID each time.
    event: async (
      type: string,
      about: Session | Refund | Dispute,
      id: string = crypto.randomUUID(),
    ) => {
      const object =
        "productName" in about ? bodyOf(about, new URLSearchParams(), payPage).body : about;

      const body = JSON.stringify({ id: `evt_${id}`, object: "event", type, data: { object } });

      return { body, signature: await signEvent(webhookSecret, body) };
    },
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
