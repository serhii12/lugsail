// What differs between the hosts that can run this app. package.json picks one, for `#hosting/*`.
import type { PluginOption } from "vite-plus";

import type { Mode } from "./modes.ts";

export interface ServingRules {
  // The page that runs the app in the browser, and the addresses that get it, such as /boards/:id.
  readonly shell: string;
  readonly appAddresses: ReadonlyArray<string>;
  // Headers for the files at an address, where * stands for anything: /site/*. Every match counts.
  readonly headers: ReadonlyMap<string, Readonly<Record<string, string>>>;
}

// How a host builds the app and serves its files. On every host, /name is the file name.html, and an
// address with no file gets the nearest 404.html above it, with the status 404.
export interface Host {
  // The files to add to the build, so that this host follows the rules.
  readonly filesFor: (rules: ServingRules) => ReadonlyMap<string, string>;
  // The Vite plugins that run the server in dev and build it for this host.
  readonly pluginsFor: (mode: Mode) => PluginOption[];
  // Where the build puts the files for the browser, and the code of the server.
  readonly output: { readonly client: string; readonly server: string };
  // The command that starts the build of the e2e mode, for the browser tests.
  readonly startCommand: (port: number) => string;
}

// Counts calls for a key in a fixed time. Cloudflare counts at each of its locations, and the own
// server in one process.
export interface RateLimiter {
  // False when the key has used up its calls for now.
  readonly limit: (options: { readonly key: string }) => Promise<{ readonly success: boolean }>;
}

// The files of the build.
interface StaticFiles {
  // The file at this address. With no file: the app shell for an app address, or the nearest
  // 404.html with the status 404.
  readonly fetch: (request: Request) => Promise<Response>;
}

// What the server reads from its host. Cloudflare gives bindings. The own server reads its
// environment once, at the start.
export interface HostEnv {
  // The only origin that may use session cookies.
  readonly APP_ORIGIN: string;
  // `tag` is the commit. `id` is the deployed version, which on the own server is the commit too.
  readonly VERSION: { readonly id: string; readonly tag: string };
  readonly API_LIMITER: RateLimiter;
  readonly IP_LIMITER: RateLimiter;
  readonly AUTH_LIMITER: RateLimiter;
  readonly ASSETS: StaticFiles;
  // Sign-in, the bot check, mail and payments: all of each or none, as settings.ts turns them on.
  readonly AUTH_ISSUER?: string | undefined;
  readonly AUTH_AUDIENCE?: string | undefined;
  readonly AUTH_JWKS_URL?: string | undefined;
  readonly AUTH_CLIENT_ID?: string | undefined;
  readonly AUTH_CLIENT_SECRET?: string | undefined;
  readonly AUTH_ID_TOKEN_ALG?: string | undefined;
  readonly TURNSTILE_SECRET_KEY?: string | undefined;
  readonly RESEND_API_KEY?: string | undefined;
  readonly STRIPE_API?: string | undefined;
  readonly STRIPE_SECRET_KEY?: string | undefined;
  readonly STRIPE_WEBHOOK_SECRET?: string | undefined;
}

// Addresses that the server answers itself. Every other address is a file. Add the path of each page
// made from data, such as "/r" for /r?id=<id>. /assets/* is here for its cache header.
export const SERVER_PATHS: ReadonlyArray<string> = [
  "/api/*",
  "/auth/*",
  "/assets/*",
  "/up",
  "/version.json",
];
