import {
  type JobRows,
  memoryJobStore,
} from "../../src/server/business/jobs/internal/stores/memory.ts";
import { jobStoreContract } from "../contracts/job-store.ts";
import { reportsContract } from "../contracts/reports.ts";
import { memoryReports } from "../support/reports.ts";

const rows: JobRows = new Map();
const reports = memoryReports();

jobStoreContract(() => memoryJobStore(rows), null);

reportsContract(() => reports);
