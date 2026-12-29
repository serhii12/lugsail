import { Option, Schema } from "effect";

export interface Verdict {
  // Each one stops the deploy.
  readonly problems: ReadonlyArray<string>;
  // The deploy goes on.
  readonly notes: ReadonlyArray<string>;
}

export const PASS: Verdict = { problems: [], notes: [] };

export const refuse = (problem: string): Verdict => ({ problems: [problem], notes: [] });

export const tell = (note: string): Verdict => ({ problems: [], notes: [note] });

// "denied" is a right that the token lacks. "outage" can be over in a minute.
type FailureKind = "denied" | "outage" | "other";

const kindOf = (status: number): FailureKind => {
  if (status === 401 || status === 403) {
    return "denied";
  }

  return status === 429 || status >= 500 ? "outage" : "other";
};

interface Refusal {
  readonly status?: number | undefined;
  readonly says?: string;
}

export class CloudflareFailure extends Error {
  override readonly name = "CloudflareFailure";
  readonly kind: FailureKind;
  readonly status: number | undefined;
  readonly says: string;

  constructor(message: string, kind: FailureKind, { status, says = "" }: Refusal = {}) {
    super(message);
    this.kind = kind;
    this.status = status;
    this.says = says;
  }
}

const noAnswer = () => new CloudflareFailure("Cloudflare gave no answer.", "outage");

const decodeErrors = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ errors: Schema.Array(Schema.Struct({ message: Schema.String })) }),
  ),
);

const saysIn = (body: string): string =>
  Option.match(decodeErrors(body), {
    onNone: () => "",
    onSome: ({ errors }) => errors.map(({ message }) => message).join(" "),
  });

interface Write {
  readonly method: "POST" | "PATCH" | "DELETE";
  readonly body?: Schema.Json;
}

// Throws only a CloudflareFailure.
export const askCloudflare = async (
  path: string,
  env: NodeJS.ProcessEnv,
  { method, body }: Write | { method: "GET"; body?: never } = { method: "GET" },
): Promise<string> => {
  const base = env["CLOUDFLARE_API_BASE_URL"] ?? "https://api.cloudflare.com/client/v4";

  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${env["CLOUDFLARE_API_TOKEN"] ?? ""}`,
      "content-type": "application/json",
    },
    body: body === undefined ? null : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {
    throw noAnswer();
  });

  if (!response.ok) {
    throw new CloudflareFailure(
      `Cloudflare answered HTTP ${response.status}.`,
      kindOf(response.status),
      { status: response.status, says: saysIn(await response.text().catch(() => "")) },
    );
  }

  return response.text().catch(() => {
    throw noAnswer();
  });
};
