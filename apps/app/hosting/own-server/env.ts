import { SIGN_IN } from "../../settings.ts";
import { isBlank } from "../../src/server/app/settings-rules.ts";
import type { HostEnv } from "../host.ts";
import { limitsFor } from "../limits.ts";
import { type Mode, ORIGINS } from "../modes.ts";
import { memoryRateLimiter } from "./rate-limiter.ts";

export interface OwnServerEnv extends HostEnv {
  // The other end of the connection of this request.
  readonly PEER: string | undefined;
}

export interface ServerSettings {
  readonly port: number;
  readonly databaseUrl: string;
  // The certificate of the database server, in PEM.
  readonly databaseCa: string | undefined;
  readonly commit: string;
  readonly clientSecret: string | undefined;
  readonly turnstileKey: string | undefined;
  // Undefined when nothing collects traces.
  readonly collector: { readonly endpoint: string; readonly service: string } | undefined;
}

const given = (value: string | undefined): string | undefined =>
  isBlank(value) ? undefined : value;

export const readDatabase = (
  env: NodeJS.ProcessEnv,
): Pick<ServerSettings, "databaseUrl" | "databaseCa"> => {
  const databaseUrl = given(env["DATABASE_URL"]);

  if (databaseUrl === undefined) {
    throw new Error("DATABASE_URL has no value.");
  }

  // Kamal writes each line break of a secret as the two characters \n.
  const databaseCa = given(env["DATABASE_CA"])?.replaceAll(String.raw`\n`, "\n");

  return { databaseUrl, databaseCa };
};

// The only reader of the environment of the process, once, at the start.
export const readSettings = (env: NodeJS.ProcessEnv): ServerSettings => {
  const port = Number(given(env["PORT"]) ?? 3000);

  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error("PORT must be a number from 0 to 65535.");
  }

  const endpoint = given(env["OTEL_EXPORTER_OTLP_ENDPOINT"]);
  const service = given(env["OTEL_SERVICE_NAME"]) ?? "lugsail";

  return {
    ...readDatabase(env),
    port,
    commit: given(env["GIT_SHA"]) ?? "unknown",
    clientSecret: given(env["AUTH_CLIENT_SECRET"]),
    turnstileKey: given(env["TURNSTILE_SECRET_KEY"]),
    collector: endpoint === undefined ? undefined : { endpoint, service },
  };
};

export const envFor = (
  { commit, clientSecret, turnstileKey }: ServerSettings,
  mode: Mode,
  files: HostEnv["ASSETS"],
): HostEnv => ({
  APP_ORIGIN: ORIGINS[mode],
  VERSION: { id: commit, tag: commit },
  API_LIMITER: memoryRateLimiter(limitsFor(mode).API_LIMITER),
  IP_LIMITER: memoryRateLimiter(limitsFor(mode).IP_LIMITER),
  AUTH_LIMITER: memoryRateLimiter(limitsFor(mode).AUTH_LIMITER),
  ASSETS: files,
  AUTH_ISSUER: SIGN_IN?.issuer,
  AUTH_AUDIENCE: SIGN_IN?.audience,
  AUTH_JWKS_URL: SIGN_IN?.jwksUrl,
  AUTH_CLIENT_ID: SIGN_IN?.clientId,
  AUTH_CLIENT_SECRET: clientSecret,
  AUTH_ID_TOKEN_ALG: SIGN_IN?.idTokenAlgorithm,
  TURNSTILE_SECRET_KEY: turnstileKey,
});
