// Generated from messages/*.json. Do not edit.
export const languages = ["en"] as const;

type Texts = Promise<{ default: Messages }>;

export const catalogs = {
  "en": { direction: "ltr" as const, load: () => import("../../messages/en.json") as Texts },
};

// The English text itself, so that a call knows the placeholders of its message.
export type Messages = {
  "app": {
    "name": "Lugsail",
    "signOut": "Sign out"
  },
  "signIn": {
    "title": "Sign in",
    "hint": "Use your company account to continue.",
    "continue": "Continue to sign in",
    "expired": "Your sign-in took too long. Please try again.",
    "failed": "We could not sign you in. Please try again."
  },
  "home": {
    "title": "Home",
    "signedInAs": "Signed in as <user>{name}</user>"
  },
  "notFound": {
    "title": "Page not found",
    "goHome": "Go to the home page"
  },
  "error": {
    "title": "Something went wrong",
    "tryAgain": "Try again",
    "reference": "Reference: <code>{id}</code>"
  },
  "problem": {
    "unknown": "That did not work. Please try again.",
    "unauthenticated": "Sign in to continue.",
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
    "session-changed": "Someone else signed in with this browser. Reload the page.",
    "internal": "Something broke on our side. Please try again."
  },
  "field": {
    "unknown": "This is not right.",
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
