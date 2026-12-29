import { readFileSync } from "node:fs";
import { join } from "node:path";

import { migrationFiles } from "../../database/d1/migrations.ts";
import { type CloudflareApi, startCloudflareApi } from "./cloudflare-api.ts";
import { createProduct, type Product } from "./cloudflare-product.ts";

export const ID = "5b0c6a1e-7d3f-4c52-9a86-0f1e2d3c4b5a";
export const OTHER_ID = "0d9c1b2a-7d3f-4c52-9a86-0f1e2d3c4b5a";
export const ZEROS = "00000000-0000-0000-0000-000000000000";
export const MADE = "database/d1/cloudflare/made.json";
export const CREATE = "/d1/database";

export const madeText = (id: string) => `${JSON.stringify({ id }, null, 2)}\n`;

export interface D1Deploy {
  readonly api: CloudflareApi;
  readonly product: Product;
  readonly list: string;
  readonly realCf: () => void;
  readonly saved: () => string;
  readonly commitId: (id: string) => void;
  readonly exists: (id?: string, name?: string) => void;
  readonly answerNew: () => void;
  readonly deploy: () => ReturnType<Product["run"]>;
  readonly names: () => ReadonlyArray<string>;
  readonly creates: () => ReadonlyArray<string>;
  readonly found: () => string;
  readonly start: () => void;
  readonly stop: () => Promise<void>;
}

export const createD1Deploy = async (): Promise<D1Deploy> => {
  const api = await startCloudflareApi();
  const product = createProduct(api.env, "d1");
  const list = `${CREATE}?name=${product.worker}&per_page=10000`;

  const exists = (id = ID, name = product.worker) => {
    api.answer(list, [{ uuid: id, name }]);
  };

  const commitId = (id: string) => {
    product.write(MADE, madeText(id));
    product.git("add", "--all");
    product.git("commit", "--quiet", "--allow-empty", "--message", "id");
  };

  const answerRows = (query: string, rows: ReadonlyArray<string>) => {
    const results = { columns: ["name"], rows: rows.map((row) => [row]) };

    api.answer(`/d1/database/${ID}/raw`, [{ results, success: true, meta: {} }], query);
  };

  const saved = () => readFileSync(join(product.app, MADE), "utf8");

  return {
    api,
    product,
    list,
    realCf: () => product.useRealCf(true),
    exists,
    commitId,
    saved,
    answerNew: () => {
      api.answer(`/d1/database/${ID}`, { uuid: ID, name: product.worker });
      api.answer(`/d1/database/${ID}/query`, [{ results: [], success: true, meta: {} }]);
      answerRows("sqlite_master", []);
      api.when(`/d1/database/${ID}/query`, () => {
        answerRows("sqlite_master", ["d1_migrations"]);
        answerRows(
          "FROM d1_migrations",
          migrationFiles().map(({ name }) => name),
        );
      });
    },
    deploy: () => product.run("deploy-run", { typed: "yes" }),
    names: () => product.calls().map((call) => call.split(" ").slice(0, 2).join(" ")),
    creates: () => api.asked().filter((path) => path === CREATE),
    found: () =>
      `The account already has a D1 database ${product.worker}, with the ID ${ID}. If this is the database of this app, put the ID in ${MADE}.`,
    start: () => {
      api.reset();
      product.reset();
      product.useRealCf(false);

      if (saved() !== madeText(ZEROS)) {
        commitId(ZEROS);
      }

      api.answer(list, []);
      api.answer(CREATE, { uuid: ID, name: product.worker, version: "production" });
      api.when(CREATE, () => exists());
    },
    stop: async () => {
      await api.stop();
      product.remove();
    },
  };
};
