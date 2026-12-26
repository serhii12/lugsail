import { Layer } from "effect";

import { onceActions } from "../contracts/once-actions.ts";
import { onceContract } from "../contracts/once.ts";
import { postersContract } from "../contracts/posters.ts";
import { memoryPosterStore } from "../support/posters.ts";
import { memoryServices } from "../support/server.ts";

const live = memoryServices();

onceActions.forEach((action) => {
  onceContract(action, live, null);
});

const posters = memoryPosterStore();

postersContract(() => Layer.merge(live(), posters), null);
