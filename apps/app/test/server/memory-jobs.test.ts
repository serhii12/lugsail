import {
  type JobRows,
  memoryJobStore,
} from "../../src/server/business/jobs/internal/stores/memory.ts";
import { holdJob, releaseJob } from "../../src/server/business/jobs/start/memory.ts";
import { type HoldTools, jobHoldContract } from "../contracts/job-hold.ts";
import { jobRunAgainContract } from "../contracts/job-run-again.ts";
import { jobStoreContract } from "../contracts/job-store.ts";
import { reportsContract } from "../contracts/reports.ts";
import { memoryReports } from "../support/reports.ts";

const rows: JobRows = new Map();
const reports = memoryReports();

jobStoreContract(() => memoryJobStore(rows));

const holdTools: HoldTools = {
  hold: async (id, now) => holdJob(rows, id, now),
  letGo: async (id, now) => releaseJob(rows, id, now),
  read: async (id) => rows.get(id)!,
};

jobHoldContract(() => memoryJobStore(rows), holdTools);

jobRunAgainContract(() => memoryJobStore(rows), holdTools);

reportsContract(() => reports);
