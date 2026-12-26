// business: who is calling. Built only from a verified token, never from request input.
// No roles here: a role belongs to a membership in a tenant.
import { Schema } from "effect";

export const UserId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)).pipe(
  Schema.brand("UserId"),
);

export type UserId = typeof UserId.Type;

export const Principal = Schema.Struct({
  userId: UserId,
});

export type Principal = typeof Principal.Type;
