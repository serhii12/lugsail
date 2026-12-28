import { Option, Schema } from "effect";

import { askCf, isPipeline, type Print } from "../../../hosting/cloudflare/cf.ts";
import { inPrivateFile } from "../../../hosting/cloudflare/private-file.ts";
import type { Values } from "../../../hosting/deploy.ts";
import { type CfFailure, saveMade, tryCf } from "../../cloudflare-make.ts";
import type { DatabaseDeploy } from "../../cloudflare.ts";
import { APP_ROLE } from "../migrations.ts";
import { HyperdriveId } from "./hyperdrive-check.ts";
import { isSupabaseDirect, originFor } from "./hyperdrive-origin.ts";
import { type OwnerTarget, readOwnerUrl } from "./owner-url.ts";
import { CA_ID, PASSWORD } from "./secrets.ts";

const MADE = "database/postgres/cloudflare/made.json";
const BY_HAND = "as step 1 of docs/deploy.md says";

// The most that one page of Cloudflare holds, and the most pages that this reads.
const PAGE = 100;
const PAGES = 20;

const Config = Schema.Struct({ id: HyperdriveId, name: Schema.String });

const decodeList = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Config)));

const decodeCreated = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      ...Config.fields,
      caching: Schema.optionalKey(Schema.Struct({ disabled: Schema.optionalKey(Schema.Boolean) })),
    }),
  ),
);

type AskCf = typeof askCf;

const readPage = async (page: number, values: Values, ask: AskCf = askCf) => {
  const list = ["hyperdrive", "list", "--page", String(page), "--per-page", String(PAGE)];

  try {
    return decodeList(await ask(values, list));
  } catch {
    // Without the cause: it holds the whole answer.
    return undefined;
  }
};

// The IDs of the configs with exactly this name, from this page on. Cloudflare cannot search for a name.
const idsOf = async (
  name: string,
  values: Values,
  ask: AskCf = askCf,
  page = 1,
): Promise<ReadonlyArray<string>> => {
  if (page > PAGES) {
    throw new Error(
      `The account has ${PAGE * PAGES} Hyperdrive configs or more, and this looks at no more than that. Make the config by hand, ${BY_HAND}.`,
    );
  }

  const configs = await readPage(page, values, ask);

  if (configs === undefined) {
    throw new Error(
      `cf could not tell whether the account has a Hyperdrive config ${name} already. Give the API token Hyperdrive Read, or Hyperdrive Write to make one, and try again.`,
    );
  }

  const ids = configs.flatMap((config) => (config.name === name ? [config.id] : []));

  // Only a page that is not full is the last one.
  return configs.length < PAGE ? ids : [...ids, ...(await idsOf(name, values, ask, page + 1))];
};

// It can serve something else, so only a person can say whose it is.
const alreadyThere = (name: string, ids: ReadonlyArray<string>): string =>
  `The account already has a Hyperdrive config ${name}, with the ID ${ids.join(" and ")}. If this is the config of this app, put the ID in ${MADE}. If not, make one with another name by hand, ${BY_HAND}.`;

type Planned =
  | { readonly ok: true; readonly origin: OwnerTarget; readonly caId: string | undefined }
  | { readonly ok: false; readonly problem: string };

const planOf = (owner: OwnerTarget, values: Values): Planned => {
  const found = originFor(APP_ROLE, owner);

  if (!found.ok) {
    return found;
  }

  const caId = values[CA_ID]?.trim() ?? "";

  return caId === "" && isSupabaseDirect(found.origin.host)
    ? {
        ok: false,
        problem: `Supabase signs its certificate itself, so follow "A root certificate of your own" in step 1 of docs/deploy.md first, and set ${CA_ID}.`,
      }
    : { ok: true, origin: found.origin, caId: caId === "" ? undefined : caId };
};

const describe = (name: string, { origin, caId }: Extract<Planned, { ok: true }>): string =>
  [
    `The Hyperdrive config ${name} will connect to this database, with caching off:`,
    `- host: ${origin.host}`,
    `- port: ${origin.port}`,
    `- database: ${origin.database}`,
    `- user: ${origin.user}`,
    ...(caId === undefined ? [] : [`- root certificate: the one of ${CA_ID}`]),
  ].join("\n");

// The codes are in https://developers.cloudflare.com/hyperdrive/observability/troubleshooting/
const hintFor = ({ status, errors }: CfFailure): string => {
  const has = (...codes: ReadonlyArray<number>) =>
    errors.some(({ code }) => code !== undefined && codes.includes(code));

  if (has(2013)) {
    return `The password or the user is wrong. It must be the password of ${APP_ROLE}, not the one of the owner.`;
  }

  if (has(2008, 2009, 2010, 2011)) {
    return "Cloudflare cannot reach the host. The database must have a public address, and its firewall must let Cloudflare in.";
  }

  if (has(2012) || errors.some(({ message }) => message?.includes("TLS handshake failed"))) {
    return `The database has no TLS, or Cloudflare does not trust its certificate. For a host that signs its own, see "A root certificate of your own" in step 1 of docs/deploy.md.`;
  }

  if (has(2014)) {
    return "The host has no database with that name.";
  }

  if (has(2016)) {
    return `Cloudflare could connect, but its test query failed. Check that ${APP_ROLE} may run queries in this database.`;
  }

  return status === 403 ? "Give the API token Hyperdrive Write." : "";
};

type Created =
  | { readonly kind: "made"; readonly id: string }
  // It is there, and it can serve old answers.
  | { readonly kind: "caches"; readonly id: string }
  | { readonly kind: "refused"; readonly hint: string }
  // The config can be there.
  | { readonly kind: "unknown" };

const requestFor = (
  name: string,
  { origin, caId }: Extract<Planned, { ok: true }>,
  password: string,
) => ({
  name,
  // In this one call, because a config with caching on would serve old answers until a second one.
  caching: { disabled: true },
  origin: { scheme: "postgres", ...origin, password },
  // JSON leaves it out when it is undefined.
  mtls: caId === undefined ? undefined : { ca_certificate_id: caId, sslmode: "verify-full" },
});

const create = async (
  request: ReturnType<typeof requestFor>,
  values: Values,
  print: Print,
  ask: AskCf = askCf,
): Promise<Created> => {
  const tried = await inPrivateFile("hyperdrive.json", JSON.stringify(request), (path) =>
    tryCf(ask(values, ["hyperdrive", "create", "--body:file", path]), print),
  );

  if (!tried.ok) {
    return tried.isRefusal ? { kind: "refused", hint: hintFor(tried) } : { kind: "unknown" };
  }

  const made = Option.getOrUndefined(decodeCreated(tried.answer));

  if (made?.name !== request.name) {
    return { kind: "unknown" };
  }

  return { kind: made.caching?.disabled === true ? "made" : "caches", id: made.id };
};

const afterNoId = async (
  name: string,
  values: Values,
  created: Extract<Created, { kind: "refused" | "unknown" }>,
  ask: AskCf = askCf,
): Promise<string> => {
  const ids = await idsOf(name, values, ask).catch(() => []);

  if (ids.length > 0) {
    return `cf did not say that it made the config, but it is there now. ${alreadyThere(name, ids)}`;
  }

  return created.kind === "refused"
    ? [
        `Cloudflare said no, so nothing was made.`,
        created.hint,
        "Fix that, then run the command again.",
      ]
        .filter((sentence) => sentence !== "")
        .join(" ")
    : `The Hyperdrive config ${name} may be made, and nobody can tell. Before you run the command again, look at the account: in apps/app, vp exec cf hyperdrive list --per-page ${PAGE}.`;
};

interface MakerDeps {
  readonly ask?: AskCf;
  readonly folder?: string;
  readonly env?: Values;
}

const lookWith =
  (ask: AskCf, env: Values): NonNullable<DatabaseDeploy["maker"]>["look"] =>
  async (name, values) => {
    const ids = await idsOf(name, values, ask);
    const taken = ids.length === 0 ? [] : [alreadyThere(name, ids)];
    const owner = readOwnerUrl(values["DATABASE_OWNER_URL"]);

    // The check of the database says what is wrong with the address. The pipeline makes nothing, and its
    // log is no place for the address.
    if (!owner.ok || isPipeline(env)) {
      return { problems: taken, notes: [] };
    }

    const planned = planOf(owner.target, values);

    return planned.ok
      ? { problems: taken, notes: [describe(name, planned)] }
      : { problems: [...taken, planned.problem], notes: [] };
  };

const makeWith =
  (ask: AskCf, folder: string): NonNullable<DatabaseDeploy["maker"]>["make"] =>
  async (name, values, print) => {
    const owner = readOwnerUrl(values["DATABASE_OWNER_URL"]);
    const planned = owner.ok ? planOf(owner.target, values) : owner;
    const password = values[PASSWORD] ?? "";

    if (!planned.ok) {
      throw new Error(planned.problem);
    }

    if (password.trim() === "") {
      throw new Error(`Nobody typed the password of ${APP_ROLE}, so nothing was made.`);
    }

    // Again, right before: the checks after the first look take a while.
    const ids = await idsOf(name, values, ask);

    if (ids.length > 0) {
      throw new Error(alreadyThere(name, ids));
    }

    const created = await create(requestFor(name, planned, password), values, print, ask);

    if (created.kind === "refused" || created.kind === "unknown") {
      throw new Error(await afterNoId(name, values, created, ask));
    }

    const { id } = created;

    if (created.kind === "caches") {
      throw new Error(
        `DO NOT USE IT YET: the Hyperdrive config ${name} is made, with the ID ${id}, but Cloudflare does not say that its caching is off, so it can serve old answers. Run in apps/app: vp exec cf hyperdrive edit ${id} --caching-disabled. Then put the ID in ${MADE} and commit it.`,
      );
    }

    // First on the screen, because the save can break off.
    print(`The new Hyperdrive config ${name} has the ID ${id}.`);

    try {
      await saveMade(folder, id);
    } catch (error) {
      throw new Error(
        `The Hyperdrive config ${name} is made, with the ID ${id}, but ${MADE} could not be written. Put the ID in that file and commit it. Then run the command again.`,
        { cause: error },
      );
    }

    return `Made the Hyperdrive config ${name}, with the ID ${id}. Commit ${MADE}, which holds the ID now. Then run the command again.`;
  };

export const makerWith = ({
  ask = askCf,
  folder = import.meta.dirname,
  env = process.env,
}: MakerDeps = {}): NonNullable<DatabaseDeploy["maker"]> => ({
  secret: {
    name: PASSWORD,
    question: `Password of the database role ${APP_ROLE}, which does not show: `,
  },
  look: lookWith(ask, env),
  make: makeWith(ask, folder),
});

export const maker: NonNullable<DatabaseDeploy["maker"]> = makerWith();
