// What differs between the hosts that can run this app.

import type { PluginOption } from "vite-plus";

import type { Mode } from "./modes.ts";

export interface ServingRules {
  readonly shell: string;
  readonly appAddresses: ReadonlyArray<string>;
  // A * stands for anything, such as /site/*. Every match counts.
  readonly headers: ReadonlyMap<string, Readonly<Record<string, string>>>;
}

// On every host, /name is the file name.html, and an address with no file gets the nearest 404.html
// above it.
export interface Host {
  readonly filesFor: (rules: ServingRules) => ReadonlyMap<string, string>;
  readonly pluginsFor: (mode: Mode) => PluginOption[];
  readonly output: { readonly client: string; readonly server: string };
  readonly startCommand: (port: number) => string;
}

// Cloudflare counts at each of its locations, and the own server in one process.
export interface RateLimiter {
  readonly limit: (options: { readonly key: string }) => Promise<{ readonly success: boolean }>;
}

interface StaticFiles {
  // With no file: the app shell for an app address, or the nearest 404.html with the status 404.
  readonly fetch: (request: Request) => Promise<Response>;
}

export interface HostEnv {
  // The only origin that may use session cookies.
  readonly APP_ORIGIN: string;
  // `id` is the deployed version. On the own server it is the commit, as `tag` is.
  readonly VERSION: { readonly id: string; readonly tag: string };
  readonly API_LIMITER: RateLimiter;
  readonly IP_LIMITER: RateLimiter;
  readonly AUTH_LIMITER: RateLimiter;
  readonly ASSETS: StaticFiles;
  // SIGN_IN of settings.ts as JSON text. It holds no secret.
  readonly AUTH_PROVIDERS?: string | undefined;
  // Of the first provider only.
  readonly AUTH_CLIENT_SECRET?: string | undefined;
  readonly TURNSTILE_SECRET_KEY?: string | undefined;
  readonly RESEND_API_KEY?: string | undefined;
  readonly STRIPE_API?: string | undefined;
  readonly STRIPE_SECRET_KEY?: string | undefined;
  readonly STRIPE_WEBHOOK_SECRET?: string | undefined;
}

// Every other address is a file. Add the path of each page made from data, such as "/r" for
// /r?id=<id>.
export const SERVER_PATHS: ReadonlyArray<string> = [
  "/api/*",
  "/auth/*",
  "/assets/*",
  "/up",
  "/version.json",
  "/mcp",
  "/.well-known/oauth-protected-resource/mcp",
];
