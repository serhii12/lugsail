// Deletes what nobody needs any more. Each part is a job of its own, so one that fails stops no other.
import { Schema } from "effect";

import { noInput } from "../action/action.ts";
import { job } from "../jobs/jobs.ts";

const HOUR = 60;
const DAY = 24 * HOUR;

const steps = { purge: { output: Schema.Null, timeoutMs: 10_000 } };

// A job that ended is kept this long, so that a page can still show it.
export const JOBS_KEPT_MS = 30 * 24 * 60 * 60 * 1_000;

// Stripe closes a Checkout session after a day at the latest, and this leaves it an hour more.
export const UNPAYABLE_AFTER_MS = 25 * 60 * 60 * 1_000;

export const jobs = {
  purgeSessions: job({
    name: "purge_sessions",
    does: "Delete the sessions that ended by themselves.",
    input: noInput,
    steps,
    everyMinutes: DAY,
  }),
  purgeSignIns: job({
    name: "purge_sign_ins",
    does: "Delete the sign-ins that nobody finished.",
    input: noInput,
    steps,
    everyMinutes: HOUR,
  }),
  purgeKeys: job({
    name: "purge_idempotency_keys",
    does: "Delete the idempotency keys that are older than a day, with their answers.",
    input: noInput,
    steps,
    everyMinutes: HOUR,
  }),
  purgeOrders: job({
    name: "purge_orders",
    does: "Delete the orders that never got a place to pay, after 25 hours.",
    input: noInput,
    steps,
    everyMinutes: HOUR,
  }),
  purgeJobs: job({
    name: "purge_jobs",
    does: "Delete the jobs that ended more than 30 days ago.",
    input: noInput,
    steps,
    everyMinutes: DAY,
  }),
};
