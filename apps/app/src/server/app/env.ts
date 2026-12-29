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
    // As the host saw it.
    callerAddress: string | undefined;
    principal?: User;
    // Unset for a session.
    tokenScopes?: SignInProvider["scopes"];
    // Unset when there is none.
    membership?: Membership;
    // Null when the check is off.
    botCheck: BotCheck | null;
    runtime: ManagedRuntime.ManagedRuntime<Services, never>;
    // No new work starts after this time.
    deadline: number;
    signal: AbortSignal;
    // Set when the database did not answer this request.
    unanswered?: boolean;
    holdsKey?: boolean;
    page?: DataPage;
    unpaidOrder?: PublicId;
  };
}
