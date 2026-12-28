// Generated from messages/*.json. Do not edit.
export const languages = ["de","en","es","fr","ja"] as const;

export const catalogs = {
  "de": () => import("../../messages/de.json", { with: { type: "json" } }),
  "en": () => import("../../messages/en.json", { with: { type: "json" } }),
  "es": () => import("../../messages/es.json", { with: { type: "json" } }),
  "fr": () => import("../../messages/fr.json", { with: { type: "json" } }),
  "ja": () => import("../../messages/ja.json", { with: { type: "json" } }),
} as const;

// The English text itself, so that a call knows the placeholders of its message.
export type Messages = {
  "app": {
    "name": "Lugsail",
    "signOut": "Sign out",
    "languages": "Languages"
  },
  "landing": {
    "title": "Lugsail, a new web app",
    "description": "This is the first page of Lugsail. Say here what it does and who it is for.",
    "openApp": "Open the app"
  },
  "blog": {
    "title": "Blog",
    "description": "News and guides from Lugsail."
  },
  "signIn": {
    "title": "Sign in",
    "hint": "Use your company account to continue.",
    "continue": "Continue to sign in",
    "expired": "Your sign-in took too long. Please try again.",
    "failed": "We could not sign you in. Please try again.",
    "session-changed": "This browser is still signed in, because someone used another account here after you opened that page. Open the app and sign out there.",
    "openApp": "Open the app"
  },
  "home": {
    "title": "Home",
    "signedInAs": "Signed in as {name}"
  },
  "notFound": {
    "title": "Page not found",
    "goHome": "Go to the home page"
  },
  "error": {
    "title": "Something went wrong",
    "tryAgain": "Try again",
    "reference": "Reference: {id}",
    "payNow": "Pay now"
  },
  "userChanged": {
    "title": "Someone else signed in",
    "explain": "This page was open for the person who was signed in before. Reload it to continue as the person who is signed in now.",
    "reload": "Reload the page"
  },
  "orderLinks": {
    "subject": "Your links",
    "found": "Here is what you bought with this address.",
    "open": "Open"
  },
  "problem": {
    "unknown": "That did not work. Please try again.",
    "unauthenticated": "Sign in to continue.",
    "client-required": "The access token does not say which app it belongs to.",
    "insufficient-scope": "The access token does not allow this.",
    "forbidden": "You are not allowed to do this.",
    "not-found": "We could not find this.",
    "invalid-input": "Some fields are not right. Check them and try again.",
    "malformed-json": "We could not read this request. Please try again.",
    "unsupported-media-type": "We could not read this request. Please try again.",
    "body-too-large": "This is too large to send.",
    "rate-limited": "Too many requests. Wait a minute and try again.",
    "idempotency-key-required": "This could not be sent safely. Reload the page and try again.",
    "idempotency-key-in-use": "This is still being saved. Wait a moment.",
    "idempotency-key-reused": "This was already sent with other details. Reload the page and try again.",
    "needs-confirmation": "A person has to do this in the app.",
    "bot-check-failed": "We could not check that you are a person. Reload the page and try again.",
    "payment-required": "This has to be paid for first.",
    "not-paid": "This is not paid yet.",
    "order-closed": "This order is closed. The payment was returned, or it never arrived.",
    "session-changed": "Someone else signed in with this browser. Reload the page.",
    "version-conflict": "Someone changed this in the meantime. Reload the page and try again.",
    "already-member": "This person is already in here.",
    "is-owner": "This person is an owner. Only an owner can remove them.",
    "last-owner": "There has to be at least one owner. Add another one first.",
    "personal-workspace": "Nobody can leave their own personal workspace.",
    "internal": "Something broke on our side. Please try again."
  },
  "field": {
    "required": "Fill this in.",
    "unexpected": "This is not accepted here.",
    "invalid": "This is not right.",
    "too-short": "Use at least {min, plural, one {# character} other {# characters}}.",
    "too-long": "Use at most {max, plural, one {# character} other {# characters}}.",
    "too-few": "Add at least {min, plural, one {# item} other {# items}}.",
    "too-many": "Keep at most {max, plural, one {# item} other {# items}}.",
    "too-small": "Use {min} or more.",
    "too-large": "Use {max} or less.",
    "out-of-range": "Use a number from {min} to {max}."
  }
};
