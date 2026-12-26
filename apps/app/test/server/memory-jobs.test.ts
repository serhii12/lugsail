import { memoryJobStore } from "../../src/server/business/jobs/internal/stores/memory.ts";
import type { JobRows } from "../../src/server/business/jobs/internal/stores/memory.ts";
import { jobStoreContract } from "../contracts/job-store.ts";

const rows: JobRows = new Map();

jobStoreContract(() => memoryJobStore(rows), null);
