import { Schema } from "effect";

// Two separate types, so that code cannot pass one where the other belongs.
export const TenantId = Schema.String.check(Schema.isUUID()).pipe(Schema.brand("TenantId"));

export type TenantId = typeof TenantId.Type;

export const UserId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)).pipe(
  Schema.brand("UserId"),
);

export type UserId = typeof UserId.Type;
