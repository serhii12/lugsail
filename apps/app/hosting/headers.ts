import type { ServingRules } from "./host.ts";

const PAGE_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "require-trusted-types-for 'script'",
  "trusted-types 'none'",
  "upgrade-insecure-requests",
].join("; ");

// A new version of such a file has a new name.
export const HASHED_FILE = /^(?:assets|site)\/.+-[\w-]{8}\.\w+$/u;

export const IMMUTABLE = "public, max-age=31536000, immutable";

// Only for files. An answer of the server sets its own headers, in src/server/app.
export const FILE_HEADERS: ServingRules["headers"] = new Map([
  [
    "/*",
    {
      "Content-Security-Policy": PAGE_POLICY,
      "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
      "X-Content-Type-Options": "nosniff",
      // The address of a public result is the only key to it, so no other site may see it.
      "Referrer-Policy": "no-referrer",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  ],
  // The Markdown of a page is for agents. Search engines get the page itself.
  ["/*.md", { "X-Robots-Tag": "noindex" }],
]);
