import { APP_DIR } from "./cf.ts";
import { rollback } from "./deploy-target.ts";
import { startAtTerminal } from "./person.ts";
import { runRollback } from "./rollback-run.ts";
import { isAnswering } from "./verify.ts";

// `vp run rollback <commit>`: a person puts an older commit back in front of visitors.
await startAtTerminal((io) =>
  runRollback(io, {
    ...rollback,
    folder: APP_DIR,
    isAnswering: (commit) => isAnswering(commit, 2),
  }),
);
