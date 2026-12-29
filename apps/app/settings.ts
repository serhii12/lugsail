// Session cookies and the links of public pages work only at this address.
export const PRODUCTION_ORIGIN = "https://app.example.com";

export interface SignInProvider {
  // Exactly as the provider writes it in its tokens, with the last slash if it has one.
  readonly issuer: string;
  readonly jwksUrl: string;
  // Of the API's access tokens. It must differ from clientId, or an ID token would work as one.
  // With the address of the MCP door here, one token opens both.
  readonly audience: string;
  // Its secret is AUTH_CLIENT_SECRET. It must not be /mcp at the origin of the app: that is the
  // audience of the MCP door, and an ID token would open it.
  readonly clientId: string;
  // For ID tokens and access tokens. A token with another one is refused, also when the key is
  // right.
  readonly idTokenAlgorithm: "RS256" | "ES256" | "EdDSA";
  // "open" makes a user for each new person. "linked" lets in only people whose identity there is
  // tied to a user already.
  readonly registration: "open" | "linked";
  // What this provider calls the two rights of a token. Write includes read. Null turns the check
  // off: a token may then do all that its user may, except what needs a browser.
  readonly scopes: { readonly read: string; readonly write: string } | null;
}

// The browser signs in at the first. More than one is for a change of provider: docs/accounts.md.
// Null is for an app with only public actions.
export const SIGN_IN: readonly [SignInProvider, ...SignInProvider[]] | null = [
  {
    issuer: "https://auth.example.com/",
    jwksUrl: "https://auth.example.com/.well-known/jwks.json",
    audience: "lugsail-api",
    clientId: "lugsail",
    idTokenAlgorithm: "RS256",
    registration: "open",
    scopes: { read: "read", write: "write" },
  },
];

// Cloudflare Turnstile. It needs TURNSTILE_SECRET_KEY, and its widget on the page that calls the
// action.
export const BOT_CHECK: boolean = false;

// Such as help@example.com. Mails, public pages and legal pages show it.
export const SUPPORT_EMAIL: string | null = null;

export interface EmailSender {
  // Such as hello@mail.example.com, on a subdomain that Resend verified.
  readonly from: string;
  readonly replyTo: string | null;
}

// It needs RESEND_API_KEY, a key that can only send. Null for an app that sends no mail.
export const EMAIL: EmailSender | null = null;

// Stripe Checkout, for the actions with a price. It needs STRIPE_SECRET_KEY and
// STRIPE_WEBHOOK_SECRET. Null for an app that sells nothing.
export const PAYMENTS: {} | null = null;

// In all runs together. Each one may wait for a paid AI call.
export const MAX_RUNNING_JOBS = 20;

// only: cloudflare
// Each name is a destination that you made in the Cloudflare dashboard. Null sends nothing.
export const TELEMETRY_EXPORT: Readonly<Record<"traces" | "logs", ReadonlyArray<string> | null>> = {
  traces: null,
  logs: null,
};

// The share of requests with a trace, from 0 to 1. Logs and Issues always get every request.
export const TRACE_SAMPLE_RATE: number = 0.1;

// How often the jobs wake up. "hourly" lets a database sleep that bills for its time awake, but
// then a retry, or a step with a limit above 25 seconds, can wait an hour.
export const JOB_SCHEDULE: "every-minute" | "hourly" = "every-minute";

export interface EdgeSettings {
  // Codes of two letters, such as DE.
  readonly challengeCountries: ReadonlyArray<string>;
  // Numbers of networks (ASN), such as those of hosting companies.
  readonly challengeNetworks: ReadonlyArray<number>;
}

// Who solves a challenge of Cloudflare before a page opens. It also stops agents and previews of
// shared pages from there, but not the API.
export const EDGE: EdgeSettings = { challengeCountries: [], challengeNetworks: [] };
// end
