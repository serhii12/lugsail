import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { APP_ROLE } from "../../database/postgres/migrations.ts";
import {
  CREATE,
  createPostgresDeploy,
  ID,
  listPath,
  MADE,
  madeText,
  OTHER_ID,
  type PostgresDeploy,
  ZEROS,
} from "../support/postgres-cloudflare-deploy.ts";

// Each one starts real programs.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const PLANETSCALE =
  "postgresql://owner.nk35mx55qq:secret@xxxxxxxxxx-useast1-1.horizon.psdb.cloud/harbor?sslmode=verify-full";

const SUPABASE =
  "postgresql://owner.abcdefghijklmnop:secret@aws-0-eu-central-1.pooler.supabase.com:5432/harbor?sslmode=verify-full";

const PLAIN = "postgresql://owner:secret@db.harbor.example/harbor?sslmode=verify-full";

const CA = { HYPERDRIVE_CA_CERTIFICATE_ID: "2458ce5a-0c35-4c7f-82c7-8e9487d3ff60" };

let rig: PostgresDeploy;

beforeAll(async () => {
  rig = await createPostgresDeploy();

  // Runs at the end, and only when the line above went well.
  return () => rig.stop();
});

beforeEach(() => rig.start());

afterEach(() => rig.end());

const expectNothing = () => {
  expect(rig.calls()).toEqual([]);
  expect(rig.bodies()).toEqual([]);
  expect(rig.saved()).toBe(madeText(ZEROS));
};

const found = () =>
  `The account already has a Hyperdrive config ${rig.product.worker}, with the ID ${ID}. If this is the config of this app, put the ID in ${MADE}.`;

// What Cloudflare answers to the create call. It makes nothing.
const refuse = (status: number, code?: number, message?: string) => {
  rig.api().serve(CREATE, () =>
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

    rig.api().when(listPath(1), () => {
      looks += 1;

      if (looks === 2) {
        rig.exists();
      }
    });

    expect(await rig.step(PLAIN)).toContain(found());
    expectNothing();
  });

  it.each([
    ["is longer", (name: string) => `${name}-old`],
    ["has capitals", (name: string) => name.toUpperCase()],
    ["has a space at its end", (name: string) => `${name} `],
  ])("does not take a name for the same one that %s", async (_name, change) => {
    rig.exists(OTHER_ID, change(rig.product.worker));

    const said = await rig.step(PLAIN);

    expect(said).toContain(`Made the Hyperdrive config ${rig.product.worker}, with the ID ${ID}.`);
    expect(said).not.toContain(OTHER_ID);
  });

  it("stops after 20 full pages", async () => {
    for (let page = 1; page <= 20; page += 1) {
      rig.api().answer(listPath(page), FULL);
    }

    expect(await rig.step(PLAIN)).toContain("The account has 2000 Hyperdrive configs or more");
    expect(rig.api().asked()).toHaveLength(20);
    expectNothing();
  });

  it.each([
    ["is refused", () => rig.api().fail(listPath(1), 403)],
    ["has the placeholder as an ID", () => rig.exists(ZEROS)],
  ])("makes nothing when the list %s", async (_name, set) => {
    set();

    expect(await rig.step(PLAIN)).toContain(
      "cf could not tell whether the account has a Hyperdrive config",
    );
    expectNothing();
  });
});

describe("the address for Hyperdrive", () => {
  it("has the branch of PlanetScale in the user", async () => {
    await rig.step(PLANETSCALE);

    expect(rig.bodies()).toMatchObject([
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
    const said = await rig.step(SUPABASE, CA);

    expect(said).toContain("- host: db.abcdefghijklmnop.supabase.co\n- port: 5432\n");
    expect(rig.bodies()).toMatchObject([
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
    expect(await rig.step(owner)).toContain(reason);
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

    const said = await rig.step(PLAIN);

    expect(said).toContain(message ?? String(code));
    expect(said).toContain("Cloudflare said no, so nothing was made.");
    expect(said).toContain(hint);
    expect(rig.saved()).toBe(madeText(ZEROS));
  });

  it.each([408, 500])("says after %i that a config can be there", async (status) => {
    refuse(status, 1);

    const said = await rig.step(PLAIN);

    expect(said).toContain("may be made, and nobody can tell.");
    expect(said).toContain("vp exec cf hyperdrive list");
    expect(said).not.toContain("nothing was made");
    expect(rig.saved()).toBe(madeText(ZEROS));
  });

  it("names the config when only the answer was lost", async () => {
    refuse(500, 1);
    rig.api().when(CREATE, () => rig.exists());

    expect(await rig.step(PLAIN)).toContain(`it is there now. ${found()}`);
    expect(rig.saved()).toBe(madeText(ZEROS));
  });

  it("saves no ID of a config with another name", async () => {
    rig.api().serve(CREATE, () =>
      Promise.resolve({
        status: 200,
        result: { id: OTHER_ID, name: "marked", caching: { disabled: true } },
      }),
    );

    const said = await rig.step(PLAIN);

    expect(said).toContain("may be made, and nobody can tell.");
    expect(said).not.toContain(OTHER_ID);
    expect(rig.saved()).toBe(madeText(ZEROS));
  });

  it.each([[{ disabled: false }], [{}]])(
    "is loud and saves no ID when Cloudflare answers with the caching %j",
    async (caching) => {
      rig
        .api()
        .serve(CREATE, () =>
          Promise.resolve({ status: 200, result: { id: ID, name: rig.product.worker, caching } }),
        );

      const said = await rig.step(PLAIN);

      expect(said).toContain("DO NOT USE IT YET");
      expect(said).toContain(`vp exec cf hyperdrive edit ${ID} --caching-disabled`);
      expect(rig.saved()).toBe(madeText(ZEROS));
    },
  );
});
