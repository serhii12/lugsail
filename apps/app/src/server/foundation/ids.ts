import { Schema } from "effect";

import { randomToken } from "./crypto.ts";

// Two separate types, so that code cannot pass one where the other belongs.
export const TenantId = Schema.String.check(Schema.isUUID()).pipe(Schema.brand("TenantId"));

export type TenantId = typeof TenantId.Type;

export const UserId = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  // Not every database can store a zero character.
  Schema.isPattern(/^\P{Cc}*$/u),
).pipe(Schema.brand("UserId"));

export type UserId = typeof UserId.Type;

export const newUserId = (): UserId => UserId.make(crypto.randomUUID());

// Who acts, and in which tenant.
export interface TenantScope {
  readonly tenantId: TenantId;
  readonly userId: UserId;
}

// Names something that belongs to no account: 256 random bits, so whoever has the ID may read it.
export const PublicId = Schema.String.check(
  Schema.isPattern(/^[\w-]{43}$/u),
  Schema.isMaxLength(43),
).pipe(Schema.brand("PublicId"));

export type PublicId = typeof PublicId.Type;

export const newPublicId = (): PublicId => PublicId.make(randomToken());
