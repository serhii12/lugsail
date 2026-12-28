import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { makerWith } from "../../database/postgres/cloudflare/make.ts";
import { APP_ROLE } from "../../database/postgres/migrations.ts";
import { askCf } from "../../hosting/cloudflare/cf.ts";
import { type CloudflareApi, startCloudflareApi } from "../support/cloudflare-api.ts";
import { askFastCf } from "../support/cloudflare-cf.ts";
import {
  CREATE,
  ID,
  listPath,
  MADE,
  madeText,
  OTHER_ID,
  PASSWORD,
  ZEROS,
} from "../support/postgres-cloudflare-deploy.ts";

// One test starts the real `cf` binary.
vi.setConfig({ testTimeout: 30_000 });

const WORKER = "harbor";

const PLANETSCALE =
  "postgresql://owner.nk35mx55qq:secret@xxxxxxxxxx-useast1-1.horizon.psdb.cloud/harbor?sslmode=verify-full";

const SUPABASE =
  "postgresql://owner.abcdefghijklmnop:secret@aws-0-eu-central-1.pooler.supabase.com:5432/harbor?sslmode=verify-full";

const PLAIN = "postgresql://owner:secret@db.harbor.example/harbor?sslmode=verify-full";

const CA = { HYPERDRIVE_CA_CERTIFICATE_ID: "2458ce5a-0c35-4c7f-82c7-8e9487d3ff60" };

let api: CloudflareApi;
let folder = "";
let bodies: unknown[] = [];
let calls: string[] = [];
let privateDirs: string[] = [];

beforeAll(async () => {
  api = await startCloudflareApi();

  return () => api.stop();
});

const exists = (id = ID, name = WORKER) => {
  api.answer(listPath(1), [
    { id: OTHER_ID, name: "marked" },
    { id, name },
  ]);
};

beforeEach(() => {
  api.reset();
  bodies = [];
  calls = [];
  privateDirs = [];
  folder = mkdtempSync(join(tmpdir(), "hyperdrive-make-"));
  writeFileSync(join(folder, "made.json"), madeText(ZEROS));
  api.answer(listPath(1), []);
  api.serve(CREATE, (asked) => {
    bodies.push(JSON.parse(asked.body));
    exists();

    return Promise.resolve({
      status: 200,
      result: { id: ID, name: WORKER, caching: { disabled: true } },
    });
  });
});

afterEach(() => {
  const left = privateDirs.filter((dir) => existsSync(dir));

  rmSync(folder, { recursive: true, force: true });

  if (left.length > 0) {
    throw new Error(`The command left this behind: ${left.join(", ")}`);
  }
});

const saved = () => readFileSync(join(folder, "made.json"), "utf8");

const expectNothing = () => {
  expect(calls).toEqual([]);
  expect(bodies).toEqual([]);
  expect(saved()).toBe(madeText(ZEROS));
};

const found = () =>
  `The account already has a Hyperdrive config ${WORKER}, with the ID ${ID}. If this is the config of this app, put the ID in ${MADE}.`;

const step = async (
  address: string,
  more: Readonly<Record<string, string>> = {},
  real = false,
): Promise<string> => {
  const baseAsk = real ? askCf : askFastCf;

  const ask: typeof askCf = (values, args) => {
    if (args[1] === "create") {
      calls.push(args.join(" "));

      const fileIndex = args.indexOf("--body:file");
      const file = fileIndex === -1 ? undefined : args[fileIndex + 1];

      if (file !== undefined) {
        privateDirs.push(dirname(file));
      }
    }

    return baseAsk(values, args);
  };

  const maker = makerWith({ ask, folder, env: {} });

  const values = {
    ...api.env,
    DATABASE_OWNER_URL: address,
    [maker.secret?.name ?? ""]: PASSWORD,
    ...more,
  };

  const lines: string[] = [];

  try {
    const { problems, notes } = await maker.look(WORKER, values);

    lines.push([...problems, ...notes].join("\n"));

    if (problems.length === 0) {
      lines.push(
        await maker.make(WORKER, values, (line) => {
          lines.push(line);
        }),
      );
    }
  } catch (error) {
    lines.push(error instanceof Error ? error.message : String(error));
  }

  return lines.join("\n");
};

// What Cloudflare answers to the create call. It makes nothing.
const refuse = (status: number, code?: number, message?: string) => {
  api.serve(CREATE, () =>
    Promise.resolve({
      status,
      raw: JSON.stringify({
        success: false,
        errors: [{ code, message }],
        messages: [],
        result: null,
      }),
    }),
  );
};

// A full page.
const FULL = Array.from({ length: 100 }, () => ({ id: OTHER_ID, name: "marked" }));

describe("no second config", () => {
  it("looks right before it makes one, because somebody else can be faster", async () => {
    let looks = 0;

    api.when(listPath(1), () => {
      looks += 1;

      if (looks === 2) {
        exists();
      }
    });

    expect(await step(PLAIN)).toContain(found());
    expectNothing();
  });

  it.each([
    ["is longer", (name: string) => `${name}-old`],
    ["has capitals", (name: string) => name.toUpperCase()],
    ["has a space at its end", (name: string) => `${name} `],
  ])("does not take a name for the same one that %s", async (_name, change) => {
    exists(OTHER_ID, change(WORKER));

    const said = await step(PLAIN);

    expect(said).toContain(`Made the Hyperdrive config ${WORKER}, with the ID ${ID}.`);
    expect(said).not.toContain(OTHER_ID);
  });

  it("stops after 20 full pages", async () => {
    for (let page = 1; page <= 20; page += 1) {
      api.answer(listPath(page), FULL);
    }

    expect(await step(PLAIN)).toContain("The account has 2000 Hyperdrive configs or more");
    expect(api.asked()).toHaveLength(20);
    expectNothing();
  });

  it.each([
    ["is refused", () => api.fail(listPath(1), 403)],
    ["has the placeholder as an ID", () => exists(ZEROS)],
  ])("makes nothing when the list %s", async (_name, set) => {
    set();

    expect(await step(PLAIN)).toContain(
      "cf could not tell whether the account has a Hyperdrive config",
    );
    expectNothing();
  });
});

describe("the address for Hyperdrive", () => {
  it("has the branch of PlanetScale in the user", async () => {
    await step(PLANETSCALE);

    expect(bodies).toMatchObject([
      {
        origin: {
          host: "xxxxxxxxxx-useast1-1.horizon.psdb.cloud",
          port: 5432,
          database: "harbor",
          user: `${APP_ROLE}.nk35mx55qq`,
        },
      },
    ]);
  });

  it("is the direct one of Supabase, with its root certificate", async () => {
    const said = await step(SUPABASE, CA);

    expect(said).toContain("- host: db.abcdefghijklmnop.supabase.co\n- port: 5432\n");
    expect(bodies).toMatchObject([
      {
        origin: { host: "db.abcdefghijklmnop.supabase.co", port: 5432, user: APP_ROLE },
        mtls: { ca_certificate_id: CA.HYPERDRIVE_CA_CERTIFICATE_ID, sslmode: "verify-full" },
      },
    ]);
  });

  it.each([
    ["Supabase without a root certificate", SUPABASE, "in step 1 of docs/deploy.md first"],
    [
      "the other pooler of Supabase",
      SUPABASE.replace(":5432", ":6543"),
      "DATABASE_OWNER_URL needs port 5432",
    ],
    [
      "PlanetScale without a branch",
      PLANETSCALE.replace(".nk35mx55qq", ""),
      "DATABASE_OWNER_URL has none",
    ],
  ])("is refused before the question for %s", async (_name, owner, reason) => {
    expect(await step(owner)).toContain(reason);
    expectNothing();
  });
});

describe("a make step that does not end well", () => {
  it.each([
    [400, 2010, "Marked reason", "Cloudflare cannot reach the host."],
    [400, 2012, "Marked reason", "The database has no TLS"],
    [400, 1, "TLS handshake failed: cert validation failed.", "does not trust its certificate"],
    [400, 2014, "Marked reason", "The host has no database with that name."],
    [403, 10_000, "Marked reason", "Give the API token Hyperdrive Write."],
    [400, 2015, "Marked reason", "nothing was made. Fix that"],
    // `cf` can leave out the message or the code.
    [400, 2016, undefined, "its test query failed"],
    [400, undefined, "Marked reason", "nothing was made. Fix that"],
  ])("says what to do after %i with the code %j and %j", async (status, code, message, hint) => {
    refuse(status, code, message);

    const said = await step(PLAIN);

    expect(said).toContain(message ?? String(code));
    expect(said).toContain("Cloudflare said no, so nothing was made.");
    expect(said).toContain(hint);
    expect(saved()).toBe(madeText(ZEROS));
  });

  it.each([408, 500])("says after %i that a config can be there", async (status) => {
    refuse(status, 1);

    const said = await step(PLAIN, {}, status === 500);

    expect(said).toContain("may be made, and nobody can tell.");
    expect(said).toContain("vp exec cf hyperdrive list");
    expect(said).not.toContain("nothing was made");
    expect(saved()).toBe(madeText(ZEROS));
  });

  it("names the config when only the answer was lost", async () => {
    refuse(500, 1);
    api.when(CREATE, () => exists());

    expect(await step(PLAIN)).toContain(`it is there now. ${found()}`);
    expect(saved()).toBe(madeText(ZEROS));
  });

  it("saves no ID of a config with another name", async () => {
    api.serve(CREATE, () =>
      Promise.resolve({
        status: 200,
        result: { id: OTHER_ID, name: "marked", caching: { disabled: true } },
      }),
    );

    const said = await step(PLAIN);

    expect(said).toContain("may be made, and nobody can tell.");
    expect(said).not.toContain(OTHER_ID);
    expect(saved()).toBe(madeText(ZEROS));
  });

  it.each([[{ disabled: false }], [{}]])(
    "is loud and saves no ID when Cloudflare answers with the caching %j",
    async (caching) => {
      api.serve(CREATE, () =>
        Promise.resolve({ status: 200, result: { id: ID, name: WORKER, caching } }),
      );

      const said = await step(PLAIN);

      expect(said).toContain("DO NOT USE IT YET");
      expect(said).toContain(`vp exec cf hyperdrive edit ${ID} --caching-disabled`);
      expect(saved()).toBe(madeText(ZEROS));
    },
  );
});
