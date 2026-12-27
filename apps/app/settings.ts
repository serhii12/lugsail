// Where this app lives and what it turns on. The server, its config, the pages and the deploy check
// all read it here.

// The address of the app in production. Session cookies and the links of public pages work only there.
export const PRODUCTION_ORIGIN = "https://app.example.com";

export interface SignInProvider {
  readonly issuer: string;
  readonly jwksUrl: string;
  // Of the API's access tokens. It must differ from clientId, or an ID token would work as one.
  // Each token for it gets the full access of its user, whatever its scope or client, so issue them
  // only to clients that you fully trust.
  readonly audience: string;
  readonly clientId: string;
  readonly idTokenAlgorithm: string;
}

// The OpenID Connect provider that signs people in. Set it to null for an app with only public
// actions: then there is no /auth route, no sign-in page and no secret to give. Another issuer needs a
// migration of every account: docs/accounts.md.
export const SIGN_IN: SignInProvider | null = {
  issuer: "https://auth.example.com/",
  jwksUrl: "https://auth.example.com/.well-known/jwks.json",
  audience: "lugsail-api",
  clientId: "lugsail",
  idTokenAlgorithm: "RS256",
};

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
// end
