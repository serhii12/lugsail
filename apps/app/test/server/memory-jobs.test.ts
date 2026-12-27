import {
  type JobRows,
  memoryJobStore,
} from "../../src/server/business/jobs/internal/stores/memory.ts";
import { holdJob, releaseJob } from "../../src/server/business/jobs/start/memory.ts";
import { jobHoldContract } from "../contracts/job-hold.ts";
import { jobStoreContract } from "../contracts/job-store.ts";
import { reportsContract } from "../contracts/reports.ts";
import { memoryReports } from "../support/reports.ts";

const rows: JobRows = new Map();
const reports = memoryReports();

jobStoreContract(() => memoryJobStore(rows));

jobHoldContract(() => memoryJobStore(rows), {
  hold: async (id, now) => holdJob(rows, id, now),
  letGo: async (id, now) => releaseJob(rows, id, now),
  read: async (id) => rows.get(id)!,
});

reportsContract(() => reports);
