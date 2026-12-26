import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vite-plus/test";

import cloudflareConfig from "../../cloudflare.config.ts";
import {
  missingValues,
  placeholderProblems,
  PLACEHOLDERS,
  secretNames,
} from "../../scripts/deploy-rules.ts";

const [DOMAIN = "", PROJECT = ""] = PLACEHOLDERS;

const hyperdrive = { type: "hyperdrive", id: "7f3a5c1e9b2d4f60817263544a5b6c7d" };

const settings = {
  name: "harbor",
  domains: ["harbor.dev"],
  env: {
    APP_ORIGIN: { type: "text", value: "https://harbor.dev" },
    AUTH_ISSUER: { type: "text", value: "https://login.harbor.dev/" },
    AUTH_CLIENT_SECRET: { type: "secret" },
    DB: hyperdrive,
  },
};

describe("placeholders", () => {
  it.each([
    ["Hyperdrive", hyperdrive],
    ["D1", { type: "d1", name: "harbor-db" }],
  ])("passes a finished config on %s", (_name, DB) => {
    expect(placeholderProblems({ ...settings, env: { ...settings.env, DB } })).toEqual([]);
  });

  it("names every setting that still has one, and nothing else", () => {
    const problems = placeholderProblems({
      ...settings,
      name: PROJECT,
      domains: [`app.${DOMAIN}`],
      env: {
        ...settings.env,
        AUTH_ISSUER: { type: "text", value: `https://auth.${DOMAIN}/` },
        DB: { type: "d1", name: `${PROJECT}-db` },
      },
    });

    expect(problems).toEqual([
      `The production setting name still has the placeholder "${PROJECT}".`,
      `The production setting domains still has the placeholder "${DOMAIN}".`,
      `The production setting env.AUTH_ISSUER still has the placeholder "${DOMAIN}".`,
      `The production setting env.DB still has the placeholder "${PROJECT}".`,
    ]);
  });
});

describe("secrets", () => {
  it("finds the names that the Worker declares", () => {
    expect(secretNames(settings)).toEqual(["AUTH_CLIENT_SECRET"]);
  });

  it("names each missing or empty value, and prints no value", () => {
    const env = { AUTH_CLIENT_SECRET: "", CLOUDFLARE_API_TOKEN: "hunter2" };
    const names = ["AUTH_CLIENT_SECRET", "CLOUDFLARE_API_TOKEN", "OTHER"];
    const problems = missingValues(names, env);

    expect(problems).toEqual([
      "AUTH_CLIENT_SECRET has no value. Add it to the production environment on GitHub.",
      "OTHER has no value. Add it to the production environment on GitHub.",
    ]);
    expect(problems.join()).not.toContain("hunter2");
  });

  it("are all passed by the deploy job, to the check and to the Worker", () => {
    const workflow = readFileSync(
      join(import.meta.dirname, "../../../../.github/workflows/ci.yml"),
      "utf8",
    );

    const names = secretNames(cloudflareConfig({ mode: "production", isPreview: false }).worker);
    const uploaded = /\$ENV \| \{([^}]*)\}/u.exec(workflow)?.[1]?.split(/,\s*/u) ?? [];

    expect(names).toContain("AUTH_CLIENT_SECRET");
    expect(uploaded).toEqual(names);

    for (const name of names) {
      expect(workflow.split(`${name}: \${{ secrets.${name} }}`)).toHaveLength(3);
    }
  });
});
