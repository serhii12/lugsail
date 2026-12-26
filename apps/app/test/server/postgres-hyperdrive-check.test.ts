import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { emptyIdProblems, hyperdriveProblems } from "../../database/postgres/hyperdrive-check.ts";
import { readOwnerUrl } from "../../database/postgres/owner-url.ts";
import { placeholderProblems, PLACEHOLDERS } from "../../scripts/deploy-rules.ts";
import { type CloudflareApi, startCloudflareApi } from "../support/postgres-hyperdrive-api.ts";

const ID = "7f3a5c1e9b2d4f60817263544a5b6c7d";
const ROLE = "lugsail_app";

const PLAIN = "db.harbor.dev";
const PLANETSCALE = "xxxxxxxxxx-useast1-1.horizon.psdb.cloud";
const SUPABASE_POOLER = "aws-0-eu-central-1.pooler.supabase.com";

let api: CloudflareApi;

beforeAll(async () => {
  api = await startCloudflareApi();
});

afterAll(() => api.stop());

const target = (user: string, host: string) => {
  const owner = readOwnerUrl(`postgresql://${user}:secret@${host}/harbor?sslmode=verify-full`);

  if (!owner.ok) {
    throw new Error(owner.problem);
  }

  return owner.target;
};

interface Origin {
  readonly scheme?: string;
  readonly host?: string;
  readonly port?: number;
  readonly database?: string;
  readonly user?: string;
}

const check = async (
  origin: Origin,
  owner = target("owner", PLAIN),
  caching: { disabled?: boolean } = { disabled: true },
) => {
  api.answer(`/hyperdrive/configs/${ID}`, {
    id: ID,
    name: "db",
    origin: {
      scheme: "postgres",
      host: PLAIN,
      port: 5432,
      database: "harbor",
      user: ROLE,
      ...origin,
    },
    caching,
  });

  return hyperdriveProblems({ id: ID, role: ROLE, owner }, api.env);
};

const WRONG_USER = `It must connect as ${ROLE}`;

describe("the Hyperdrive target", () => {
  it("passes when it is the database of the owner connection", async () => {
    expect(await check({})).toEqual([]);
    expect(await check({ host: "DB.Harbor.dev" })).toEqual([]);
  });

  it.each([
    ["host", { host: "db.other.dev" }],
    ["port", { port: 6432 }],
    ["database", { database: "other" }],
  ])("fails on another %s", async (part, origin) => {
    expect(await check(origin)).toEqual([
      `Hyperdrive ${ID} and DATABASE_OWNER_URL name another ${part}, so the check and the migrations would look at the wrong database.`,
    ]);
  });

  it("fails when Hyperdrive reaches the database through a service with no host", async () => {
    api.answer(`/hyperdrive/configs/${ID}`, {
      id: ID,
      name: "db",
      origin: { scheme: "postgres", database: "harbor", user: ROLE },
      caching: { disabled: true },
    });

    const owner = target("owner", PLAIN);

    expect(await hyperdriveProblems({ id: ID, role: ROLE, owner }, api.env)).toHaveLength(1);
  });
});

describe("the Hyperdrive scheme", () => {
  it("can be written in both ways of Postgres", async () => {
    expect(await check({ scheme: "postgresql" })).toEqual([]);
  });

  it("is refused for another database", async () => {
    expect(await check({ scheme: "mysql" })).toEqual([
      `Hyperdrive ${ID} is for mysql. It must be for postgres.`,
    ]);
  });
});

describe("an IPv6 address", () => {
  const owner = target("owner", "[2001:db8::1]");

  it.each(["2001:db8::1", "[2001:db8::1]", "2001:DB8:0:0:0:0:0:1"])(
    "%s is the same as [2001:db8::1]",
    async (host) => {
      expect(await check({ host }, owner)).toEqual([]);
    },
  );

  it("does not match another one", async () => {
    expect(await check({ host: "2001:db8::2" }, owner)).toHaveLength(1);
  });
});

describe("Supabase with the session pooler for GitHub and the direct host for Hyperdrive", () => {
  const owner = target("owner.abcdefghijklmnop", SUPABASE_POOLER);
  const direct = { host: "db.abcdefghijklmnop.supabase.co", user: ROLE };

  it("passes for the same project", async () => {
    expect(await check(direct, owner)).toEqual([]);
  });

  it.each([
    ["another project", { ...direct, host: "db.other.supabase.co" }, owner],
    ["a longer project", { ...direct, host: "db.xabcdefghijklmnop.supabase.co" }, owner],
    ["an owner with no project", direct, target("owner", SUPABASE_POOLER)],
    ["a host that only looks direct", { ...direct, host: `${direct.host}.evil.dev` }, owner],
    ["the project in the role", { ...direct, user: `${ROLE}.abcdefghijklmnop` }, owner],
    ["the transaction pooler", direct, target("owner.abcdefghijklmnop", `${SUPABASE_POOLER}:6543`)],
    [
      "the transaction poolers on both sides",
      { ...direct, port: 6543 },
      target("owner.abcdefghijklmnop", `${SUPABASE_POOLER}:6543`),
    ],
    [
      "the two the wrong way round",
      { host: SUPABASE_POOLER, user: `${ROLE}.abcdefghijklmnop` },
      target("owner", direct.host),
    ],
  ])("fails with %s", async (_name, origin, from) => {
    expect((await check(origin, from)).length).toBeGreaterThan(0);
  });
});

describe("the Hyperdrive user", () => {
  it.each(["postgres", `${ROLE}.other`, `${ROLE}x`])(
    "%s is refused on a plain host",
    async (user) => {
      const problems = await check({ user });

      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(WRONG_USER);
    },
  );

  describe.each([
    ["PlanetScale adds the branch", PLANETSCALE],
    ["the shared pooler of Supabase adds the project", SUPABASE_POOLER],
  ])("%s", (_name, host) => {
    const owner = target("owner.nk35mx55qq", host);

    it("and the same one passes", async () => {
      expect(await check({ host, user: `${ROLE}.nk35mx55qq` }, owner)).toEqual([]);
    });

    it.each([ROLE, `${ROLE}.other`, `postgres.nk35mx55qq`, `${ROLE}.nk35mx55qq|replica`])(
      "and %s fails",
      async (user) => {
        const problems = await check({ host, user }, owner);

        expect(problems).toHaveLength(1);
        expect(problems[0]).toContain(`${WRONG_USER}.nk35mx55qq`);
      },
    );

    it("and an owner with no suffix fails", async () => {
      expect(await check({ host, user: ROLE }, target("owner", host))).toHaveLength(1);
    });
  });

  it.each(["horizon.psdb.cloud.evil.dev", "notpsdb.cloud"])("%s is a plain host", async (host) => {
    const owner = target("owner.nk35mx55qq", host);

    expect(await check({ host, user: `${ROLE}.nk35mx55qq` }, owner)).toHaveLength(1);
  });
});

describe("the Hyperdrive config", () => {
  it.each([{ disabled: false }, {}])("fails with caching %j", async (caching) => {
    expect(await check({}, target("owner", PLAIN), caching)).toEqual([
      `Query caching is on for Hyperdrive ${ID}, so a read can be a minute old. Run in apps/app: vp exec cf hyperdrive edit ${ID} --caching-disabled`,
    ]);
  });

  it("fails when Cloudflare has no such config", async () => {
    const id = "ffffffffffffffffffffffffffffffff";
    const owner = target("owner", PLAIN);

    expect(await hyperdriveProblems({ id, role: ROLE, owner }, api.env)).toEqual([
      `cf could not read Hyperdrive ${id}. Check the ID, and give the API token Hyperdrive Read.`,
    ]);
  });

  it.each(["", " ", "00000000000000000000000000000000"])("has no ID with %j", (id) => {
    expect(emptyIdProblems(id)).toEqual([
      "The production Hyperdrive ID is empty. Create the config, then put its ID in database/postgres/binding.ts.",
    ]);
  });

  it("has no placeholder in a finished binding", () => {
    const DB = { type: "hyperdrive", id: ID };

    expect(emptyIdProblems(ID)).toEqual([]);
    expect(placeholderProblems({ DB })).toEqual([]);
    expect(placeholderProblems({ DB: { ...DB, name: PLACEHOLDERS[1] ?? "" } })).toHaveLength(1);
  });
});
