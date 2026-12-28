import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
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
  // A fake account shared across the file, reset before each test.
  readonly api: () => CloudflareApi;
  // Switches this test to the real `cf` binary instead of the fast stand-in.
  readonly realCf: () => void;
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
  // The programs that ran in this test and change something.
  readonly calls: () => ReadonlyArray<string>;
  // The body of each create call.
  readonly bodies: () => ReadonlyArray<unknown>;
  readonly start: () => void;
  // Fails when a temporary file or folder is left, whatever the test was about.
  readonly end: () => void;
  readonly stop: () => Promise<void>;
}

// The real deploy commands with Postgres. One copy of the app and one stand-in API server for all tests
// of a file: each test starts with a reset account and with no ID.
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

  const api = await startCloudflareApi();
  const product = createProduct({}, "postgres", "hyperdrive");
  const database = new URL(postgres.owner).pathname.slice(1);

  const owner = new URL(postgres.owner);

  owner.host = `localhost:${front.port}`;
  owner.searchParams.set("sslmode", "verify-full");

  let bodies: unknown[] = [];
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
    realCf: () => product.useRealCf(true),
    saved: () => readFileSync(join(product.app, MADE), "utf8"),
    deploy: (options) => run("deploy-run", { typed: "yes", secret: PASSWORD, ...options }),
    calls: () => product.calls(),
    bodies: () => bodies,
    start: () => {
      api.reset();
      product.reset();
      product.useRealCf(false);
      bodies = [];
      mkdirSync(join(product.app, "node_modules/tmp"), { recursive: true });
      temporary = mkdtempSync(join(product.app, "node_modules/tmp/"));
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
    end: () => {
      const left = readdirSync(temporary);

      rmSync(temporary, { recursive: true, force: true });

      if (left.length > 0) {
        throw new Error(`The command left this behind: ${left.join(", ")}`);
      }
    },
    stop: async () => {
      await api.stop();
      front.stop();
      product.remove();
      certificate.dispose();
      await postgres.dispose();
    },
  };
};
