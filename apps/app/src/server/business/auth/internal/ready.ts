import { Effect } from "effect";

import { implement } from "../../action/action.ts";
import { actions, Auth } from "../auth.ts";

export const auth = implement(actions, {
  signOutEverywhere: ({ caller }) =>
    Auth.use((service) => service.endAllSessionsOf(caller.user.userId)).pipe(Effect.as(null)),
});
