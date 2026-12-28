import { APP_DIR, CF } from "./cf.ts";
import { liveVersions } from "./deploy/live-versions.ts";
import { startAtTerminal } from "./person.ts";
import { secrets, worker } from "./production.ts";
import { runRollback } from "./rollback-run.ts";
import { isAnswering } from "./verify.ts";

// `vp run rollback <commit>`: a person puts an older commit back in front of visitors. It must start while
// a feature is broken, so it loads no code of one. That is why it does not import deploy-target.ts.
await startAtTerminal((io) =>
  runRollback(io, {
    worker: worker.name,
    secrets,
    cloud: liveVersions(worker.name, CF),
    folder: APP_DIR,
    isAnswering: (commit) => isAnswering(commit, 2),
  }),
);
