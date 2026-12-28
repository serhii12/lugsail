import { runDeployGithub } from "./deploy-github-run.ts";
import { startAtTerminal } from "./person.ts";

// `vp run deploy:github`: a person sets up the GitHub side of the project.
await startAtTerminal(runDeployGithub);
