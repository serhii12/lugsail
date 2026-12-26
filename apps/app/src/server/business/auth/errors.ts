// business: trusted auth errors. Safe for the client to see.
import { Schema } from "effect";

// The login took too long, or its callback was already used.
export class LoginExpired extends Schema.TaggedError<LoginExpired>()("LoginExpired", {}) {}
