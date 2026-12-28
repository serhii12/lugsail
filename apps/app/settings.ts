// Where this app lives and what it turns on. The server, its config, the pages and the deploy check
// all read it here.

// The address of the app in production. Session cookies and the links of public pages work only there.
export const PRODUCTION_ORIGIN = "https://app.example.com";

export interface SignInProvider {
  // Exactly as the provider writes it in its tokens, with the last slash if it has one.
  readonly issuer: string;
  readonly jwksUrl: string;
  // Of the API's access tokens. It must differ from clientId, or an ID token would work as one. The MCP
  // door takes only tokens for its own address. Give that one here, and one token opens both.
  // A token for it acts as its user, as far as `scopes` below lets it.
  readonly audience: string;
  // The client that signs people in. Its secret is AUTH_CLIENT_SECRET. It must not be /mcp at the origin
  // of the app: that is the audience of the MCP door, and an ID token would open it.
  readonly clientId: string;
  // The one algorithm that this provider signs with. It holds for ID tokens and for access tokens: a
  // token with another one is refused, also when the key is right.
  readonly idTokenAlgorithm: "RS256" | "ES256" | "EdDSA";
  // Who may come in: "open" makes a user for each new person. "linked" lets in only people whose
  // identity there is tied to a user already.
  readonly registration: "open" | "linked";
  // What this provider calls the two rights of a token: "read" and "write" at most, or a longer name such
  // as "api/write". A token with neither can do nothing behind sign-in, and write includes read. Null
  // turns the check off for this provider: each of its tokens may then do all that its user may, but for
  // what only a person in a browser can do. docs/agents.md says more.
  readonly scopes: { readonly read: string; readonly write: string } | null;
}

// The OpenID Connect providers whose tokens the API takes. The browser signs in at the first. More than
// one is for a change of provider: docs/accounts.md. Set it to null for an app with only public
// actions: then there is no /auth route, no sign-in page and no secret to give.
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

// Cloudflare Turnstile in front of public actions that cost money. It needs TURNSTILE_SECRET_KEY,
// and its widget on the page that calls them.
export const BOT_CHECK: boolean = false;

// Where people get help, such as help@example.com. Mails, public pages and legal pages take it from
// here. The name of the product is `app.name` in messages/, and its address is PRODUCTION_ORIGIN above.
export const SUPPORT_EMAIL: string | null = null;

export interface EmailSender {
  // Such as hello@mail.example.com, on a subdomain that Resend verified.
  readonly from: string;
  // Where an answer goes, such as SUPPORT_EMAIL. Null for none.
  readonly replyTo: string | null;
}

// Mail through Resend. It needs RESEND_API_KEY, a key that can only send. Null for an app that sends
// no mail.
export const EMAIL: EmailSender | null = null;

// One-time payments through Stripe Checkout, for the actions with a price. It needs STRIPE_SECRET_KEY
// and STRIPE_WEBHOOK_SECRET. Null for an app that sells nothing, which then carries no code for Stripe.
export const PAYMENTS: {} | null = null;

// How many jobs may run at once, in all runs together. Each one may wait for a paid AI call.
export const MAX_RUNNING_JOBS = 20;

// only: cloudflare
// Sends a copy to any tool that takes OpenTelemetry. Each name is a destination that you made in the
// Cloudflare dashboard. Null sends nothing.
export const TELEMETRY_EXPORT: Readonly<Record<"traces" | "logs", ReadonlyArray<string> | null>> = {
  traces: null,
  logs: null,
};

export interface EdgeSettings {
  // Codes of two letters, such as DE.
  readonly challengeCountries: ReadonlyArray<string>;
  // Numbers of networks (ASN), such as those of hosting companies.
  readonly challengeNetworks: ReadonlyArray<number>;
}

// Who solves a challenge of Cloudflare before a page opens. Off by default. It also stops agents and
// previews of shared pages from there, but not the API. docs/deploy.md says how to choose.
export const EDGE: EdgeSettings = { challengeCountries: [], challengeNetworks: [] };
// end
