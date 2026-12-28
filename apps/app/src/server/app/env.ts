// app: the Hono environment shared by every route and middleware.
import type { ManagedRuntime } from "effect";

import type { HostEnv } from "../../../hosting/host.ts";
import type { SignInProvider } from "../../../settings.ts";
import type { DataPage } from "../../site/site.ts";
import type { Membership, User } from "../business/action/action.ts";
import type { PublicId } from "../foundation/ids.ts";
import type { WideEvent } from "../foundation/telemetry.ts";
import type { BotCheck } from "./bot-check.ts";
import type { Services } from "./services.ts";

export interface AppEnv {
  Bindings: HostEnv;
  Variables: {
    requestId: string;
    event: WideEvent;
    // Where the request came from, as the host saw it.
    callerAddress: string | undefined;
    principal?: User;
    // What the provider of the token calls its scopes. Unset for a session.
    tokenScopes?: SignInProvider["scopes"];
    // The caller's place in the tenant of the URL. Unset when there is none.
    membership?: Membership;
    // Null when the check is off.
    botCheck: BotCheck | null;
    runtime: ManagedRuntime.ManagedRuntime<Services, never>;
    // No new work starts after this time. The signal then cancels the calls to other services.
    deadline: number;
    signal: AbortSignal;
    // Set when the database did not answer this request.
    unanswered?: boolean;
    // Set when the request may claim an idempotency key.
    holdsKey?: boolean;
    // Set by a route that answers with a page made from data.
    page?: DataPage;
    // The open order that a page was refused for.
    unpaidOrder?: PublicId;
  };
}
