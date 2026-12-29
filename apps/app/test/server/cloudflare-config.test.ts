import { describe, expect, it } from "vite-plus/test";

import cloudflareConfig, { CRON, rateLimitNamespace } from "../../cloudflare.config.ts";
import { settingProblems } from "../../hosting/cloudflare/deploy-rules.ts";
import { JOB_SCHEDULE } from "../../settings.ts";
import { readyJobs } from "../../src/server/app/jobs.ts";

const { worker } = cloudflareConfig({ mode: "production", isPreview: false });

const LIMITERS = ["API_LIMITER", "IP_LIMITER", "AUTH_LIMITER"] as const;

const namespacesOf = (app: string) => LIMITERS.map((limiter) => rateLimitNamespace(app, limiter));

it("gives a run 30 seconds of CPU time", () => {
  expect(worker.limits).toEqual({ cpuMs: 30_000, subrequests: 1_000 });
});

it("wakes the jobs up as often as settings.ts says, each minute or each hour", () => {
  expect(CRON).toEqual({ "every-minute": "* * * * *", hourly: "30 * * * *" });
  expect(worker.triggers).toEqual([expect.objectContaining({ schedule: CRON[JOB_SCHEDULE] })]);
});

const oftenerThan = (minutes: number) =>
  readyJobs.flatMap(({ job: { name, everyMinutes = Infinity } }) =>
    everyMinutes < minutes ? [name] : [],
  );

describe("the schedule", () => {
  it("is never too rare for a job that starts itself", () => {
    expect(oftenerThan(JOB_SCHEDULE === "hourly" ? 60 : 1)).toEqual([]);
  });

  // only: template
  it("may be hourly for each job of the template, because a new project can start that way", () => {
    expect(oftenerThan(60)).toEqual([]);
  });
  // end
});

describe("the namespaces of the rate limits", () => {
  it("differ between two apps, and stay the same for one", () => {
    const ids = [...namespacesOf("harbor"), ...namespacesOf("quay")];

    expect(new Set(ids).size).toBe(6);
    expect(namespacesOf("harbor")).toEqual(ids.slice(0, 3));
    expect(ids.filter((id) => !/^[1-9]\d*$/u.test(id) || Number(id) >= 2 ** 31)).toEqual([]);
  });

  it("come from the name of the production Worker", () => {
    const { API_LIMITER, IP_LIMITER, AUTH_LIMITER } = worker.env;

    expect([API_LIMITER, IP_LIMITER, AUTH_LIMITER].map(({ namespace }) => namespace)).toEqual(
      namespacesOf(worker.name),
    );
  });
});

type Observability = NonNullable<Parameters<typeof settingProblems>[0]["observability"]>;

const problemsWith = (change: Observability) =>
  settingProblems({ ...worker, observability: { ...worker.observability, ...change } }).filter(
    (problem) => problem.includes("enabled"),
  );

describe("logs and Issues", () => {
  it("are on, and a release passes only with both", () => {
    expect(worker.observability).toMatchObject({ enabled: true, issues: { enabled: true } });
    expect(problemsWith({})).toEqual([]);
  });

  it.each([
    ["observability is off", { enabled: false }, "observability.enabled"],
    ["observability is not set", { enabled: undefined }, "observability.enabled"],
    ["only its logs are off", { logs: { enabled: false } }, "observability.logs.enabled"],
    ["Issues is off", { issues: { enabled: false } }, "observability.issues.enabled"],
    ["Issues is not set", { issues: undefined }, "observability.issues.enabled"],
  ])("stop a release when %s", (_name, change, setting) => {
    expect(problemsWith(change)).toEqual([
      expect.stringContaining(`The production setting ${setting} must be true`),
    ]);
  });
});
