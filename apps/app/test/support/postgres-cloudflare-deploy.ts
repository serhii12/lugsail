import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";

import { createCertificate } from "./certificate.ts";
import { type CloudflareApi, startCloudflareApi } from "./cloudflare-api.ts";
import { createProduct, type Product } from "./cloudflare-product.ts";
import { startPostgresListener } from "./postgres-listener.ts";
import { createPostgres } from "./postgres.ts";

export const ID = "7f3a5c1e9b2d4f60817263544a5b6c7d";
export const OTHER_ID = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";
export const ZEROS = "00000000000000000000000000000000";
export const MADE = "database/postgres/cloudflare/made.json";
export const CREATE = "/hyperdrive/configs";

// With what JSON, a URL and a shell would each write in another way, and a space at its end, which counts.
export const PASSWORD = `Planted "app" p@ss/1%$HOME `;

export const madeText = (id: string) => `${JSON.stringify({ id }, null, 2)}\n`;

export const listPath = (page: number) => `${CREATE}?page=${page}&per_page=100`;

type RunOptions = NonNullable<Parameters<Product["run"]>[1]>;

type Answer = Awaited<ReturnType<Product["run"]>>;

export interface PostgresDeploy {
  readonly product: Product;
  // A fake account for each test. It has no config, and makes one when it is asked.
  readonly api: () => CloudflareApi;
  // The address in DATABASE_OWNER_URL, which is the real local Postgres behind TLS.
  readonly port: number;
  readonly database: string;
  readonly saved: () => string;
  readonly commitId: (id: string) => void;
  // The account has this config.
  readonly exists: (id?: string, name?: string) => void;
  readonly run: (
    script: Parameters<Product["run"]>[0],
    options?: RunOptions,
  ) => ReturnType<Product["run"]>;
  // A person who says yes and types the password.
  readonly deploy: (options?: RunOptions) => Promise<Answer>;
  // Only the make step, for an address that nobody can connect to here. It looks, and makes the config when
  // nothing stands in the way. Gives what it found and said.
  readonly step: (owner: string, env?: Readonly<Record<string, string>>) => Promise<string>;
  // The programs that ran in this test and change something.
  readonly calls: () => ReadonlyArray<string>;
  // The body of each create call.
  readonly bodies: () => ReadonlyArray<unknown>;
  readonly start: () => Promise<void>;
  // Fails when a temporary file or folder is left, whatever the test was about.
  readonly end: () => Promise<void>;
  readonly stop: () => Promise<void>;
}

const STEP = `
import { deployOf } from "./database/postgres/cloudflare/deploy.ts";

const { maker } = deployOf("${ZEROS}");
const [name] = process.argv.slice(1);
const values = { ...process.env, [maker.secret.name]: process.env.TYPED };
const { problems, notes } = await maker.look(name, values);

console.log([...problems, ...notes].join("\\n"));

if (problems.length === 0) {
  await maker.make(name, values, console.log).then(console.log, (error) => console.log(error.message));
}
`;

// The real deploy commands with Postgres. One copy of the app for all tests of a file: each test starts
// with a fresh account and with no ID.
export const createPostgresDeploy = async (): Promise<PostgresDeploy> => {
  // First, because it can fail, and then nothing else is left behind.
  const postgres = await createPostgres();
  const certificate = createCertificate("localhost");

  // The local Postgres has no TLS, and the server of a host does. So this stands in front of it.
  const front = await startPostgresListener(certificate, (tls) => {
    const { hostname, port } = new URL(postgres.owner);
    const behind = connect(Number(port), hostname);

    behind.on("error", () => tls.destroy());
    tls.on("close", () => behind.destroy());
    tls.pipe(behind).pipe(tls);
  });

  const product = createProduct({}, "postgres", "hyperdrive");
  const database = new URL(postgres.owner).pathname.slice(1);

  const owner = new URL(postgres.owner);

  owner.host = `localhost:${front.port}`;
  owner.searchParams.set("sslmode", "verify-full");

  let api: CloudflareApi;
  let bodies: unknown[] = [];
  let earlier = 0;
  let temporary = "";

  const exists = (id = ID, name = product.worker) => {
    api.answer(listPath(1), [
      { id: OTHER_ID, name: "marked" },
      { id, name },
    ]);
  };

  const commitId = (id: string) => {
    product.write(MADE, madeText(id));
    product.git("add", "--all");
    product.git("commit", "--quiet", "--allow-empty", "--message", "id");
  };

  const env = () => ({
    ...api.env,
    TMPDIR: temporary,
    DATABASE_OWNER_URL: owner.href,
    NODE_EXTRA_CA_CERTS: certificate.file,
  });

  const run: PostgresDeploy["run"] = (script, options = {}) =>
    product.run(script, { ...options, env: { ...env(), ...options.env } });

  return {
    product,
    port: front.port,
    database,
    exists,
    commitId,
    run,
    api: () => api,
    saved: () => readFileSync(join(product.app, MADE), "utf8"),
    deploy: (options) => run("deploy-run", { typed: "yes", secret: PASSWORD, ...options }),
    step: (address, more = {}) =>
      new Promise((resolve) => {
        execFile(
          process.execPath,
          ["--input-type=module", "--eval", STEP, product.worker],
          {
            cwd: product.app,
            env: {
              PATH: process.env["PATH"],
              HOME: join(product.app, ".."),
              ...env(),
              DATABASE_OWNER_URL: address,
              TYPED: PASSWORD,
              ...more,
            },
          },
          (_error, stdout, stderr) => {
            resolve(stdout + stderr);
          },
        );
      }),
    calls: () => product.calls().slice(earlier),
    bodies: () => bodies,
    start: async () => {
      api = await startCloudflareApi();
      bodies = [];
      earlier = product.calls().length;
      mkdirSync(join(product.app, "node_modules/tmp"), { recursive: true });
      temporary = mkdtempSync(join(product.app, "node_modules/tmp/"));
      product.onCf("hyperdrive", "");
      product.git("checkout", "--quiet", "--force", "HEAD");
      commitId(ZEROS);
      api.answer(listPath(1), []);
      api.serve(CREATE, (asked) => {
        bodies.push(JSON.parse(asked.body));
        exists();

        return Promise.resolve({
          status: 200,
          result: { id: ID, name: product.worker, caching: { disabled: true } },
        });
      });
    },
    end: async () => {
      await api.stop();

      const left = readdirSync(temporary);

      if (left.length > 0) {
        throw new Error(`The command left this behind: ${left.join(", ")}`);
      }
    },
    stop: async () => {
      front.stop();
      product.remove();
      certificate.dispose();
      await postgres.dispose();
    },
  };
};
