import { Schema } from "effect";

import { randomToken } from "./crypto.ts";

// Two separate types, so that code cannot pass one where the other belongs.
export const TenantId = Schema.String.check(Schema.isUUID()).pipe(Schema.brand("TenantId"));

export type TenantId = typeof TenantId.Type;

// Made by this app: a random UUID in lower case, and never the `sub` of a provider. Not a secret.
export const UserId = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u),
  Schema.isMaxCodePoints(36),
).pipe(Schema.brand("UserId"));

export type UserId = typeof UserId.Type;

// The ID of a new user: 122 random bits, so it tells nothing about the person or the time.
export const newUserId = (): UserId => UserId.make(crypto.randomUUID());

// The software that a token was given to, as the sign-in provider names it. Often a random name, and
// sometimes an https address. It is compared letter by letter.
export const ClientId = Schema.String.check(
  Schema.isPattern(/^[!-~]{1,512}$/u),
  Schema.isMaxCodePoints(512),
).pipe(Schema.brand("ClientId"));

export type ClientId = typeof ClientId.Type;

// Who acts, and in which tenant.
export interface TenantScope {
  readonly tenantId: TenantId;
  readonly userId: UserId;
  // The software that acts for the user. Null when the person acts, in a browser.
  readonly agentClientId: ClientId | null;
}

// Names something that belongs to no account: 256 random bits, so whoever has the ID may read it.
export const PublicId = Schema.String.check(
  Schema.isPattern(/^[\w-]{43}$/u),
  Schema.isMaxCodePoints(43),
).pipe(Schema.brand("PublicId"));

export type PublicId = typeof PublicId.Type;

export const newPublicId = (): PublicId => PublicId.make(randomToken());
