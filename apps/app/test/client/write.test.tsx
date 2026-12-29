import { useQuery } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { call, createApi, type Fetcher } from "../../src/client/api.ts";
import { createPageUser, type PageUser } from "../../src/client/page-user.ts";
import { useWrite } from "../../src/client/write.ts";
import { createApp } from "../../src/server/app/app.ts";
import type { Tenant } from "../../src/server/business/tenants/tenants.ts";
import { jsonOf } from "../support/http.ts";
import { signToken, testDependencies, testEnv } from "../support/server.ts";
import { eventually, renderPart } from "./harness.tsx";

type Reach = () => Promise<Response>;

// What happens to one write on its way. `reach` gives it to the real server.
type Way = (reach: Reach) => Promise<Response>;

const PATH = "/api/v1/tenants";

const problem = (status: number, code: string) =>
  Response.json({ type: "a", status, code, errors: null, traceId: "t-1" }, { status });

const openPage = async () => {
  const server = createApp(testDependencies());
  const authorization = `Bearer ${await signToken("ana")}`;
  const pageUser = createPageUser();
  const ways: Array<Way> = [];
  const keys: Array<string | null> = [];
  const page = { readsFail: false, reads: 0 };

  const fetcher: Fetcher = (input, init) => {
    const headers = new Headers(init?.headers);

    headers.set("authorization", authorization);

    const reach = async () => server.request(input, { ...init, headers }, testEnv());

    if (init?.method === "POST") {
      keys.push(headers.get("idempotency-key"));
      // Without a limit, an answer that never comes would block every later submit.
      expect(init.signal).toBeInstanceOf(AbortSignal);

      return (ways.shift() ?? ((go) => go()))(reach);
    }

    page.reads += 1;

    return page.readsFail ? Promise.resolve(problem(503, "internal")) : reach();
  };

  const namesOnServer = async () => {
    const response = await server.request(PATH, { headers: { authorization } }, testEnv());
    const { tenants } = await jsonOf<{ tenants: ReadonlyArray<Tenant> }>(response);

    return tenants.flatMap(({ name }) => (name === null ? [] : [name])).toSorted();
  };

  return { fetcher, pageUser, ways, keys, page, namesOnServer };
};

const Part = ({ fetcher, pageUser }: { fetcher: Fetcher; pageUser: PageUser }) => {
  const api = createApi("http://localhost/api", pageUser.send(fetcher));

  const tenants = {
    queryKey: ["tenants"],
    queryFn: () => call(api.v1.tenants.$get({ query: {} })),
    retry: false,
  };

  const list = useQuery(tenants);

  // docs/build-an-app.md shows the same lines. Change both together.
  const { submit, retry, status, error, refreshError } = useWrite({
    pageUser,
    send: (name: string, options) => call(api.v1.tenants.$post({ json: { name } }, options)),
    refresh: { queryKey: ["tenants"] },
  });

  return (
    <form action={() => submit("Acme")}>
      <button type="submit">Make</button>
      <button type="button" onClick={() => void retry()}>
        Again
      </button>
      <p>{[status, error?.message, refreshError?.message].join("|")}</p>
      <ul>
        {list.data?.tenants.map(({ id, name }) => (
          <li key={id}>{name}</li>
        ))}
      </ul>
    </form>
  );
};

let page: Awaited<ReturnType<typeof openPage>>;
let view: Awaited<ReturnType<typeof renderPart>>;

beforeEach(async () => {
  page = await openPage();
  // With the list on the page, so that a write has something to refresh.
  view = await renderPart(<Part fetcher={page.fetcher} pageUser={page.pageUser} />);
});

afterEach(() => view.unmount());

const said = () => view.container.querySelector("p")?.textContent.split("|") ?? [];

const ends = (status: string) => eventually(() => expect(said()[0]).toBe(status));

const click = (text: string, times = 1) =>
  act(async () => {
    const button = [...view.container.querySelectorAll("button")].find(
      ({ textContent }) => textContent === text,
    );

    for (let time = 0; time < times; time += 1) {
      button?.click();
    }
  });

const lost: Way = async (reach) => {
  await reach();

  throw new TypeError("Failed to fetch");
};

const says =
  (status: number, code: string): Way =>
  () =>
    Promise.resolve(problem(status, code));

const held = () => {
  const { promise, resolve } = Promise.withResolvers<void>();

  const way: Way = async (reach) => {
    const response = await reach();

    await promise;

    return response;
  };

  return { way, letGo: () => act(async () => resolve()) };
};

describe("one thing that the person means to do", () => {
  it("is one request for two fast submits, and shows that it is on its way", async () => {
    const { way, letGo } = held();

    page.ways.push(way);
    await click("Make", 2);
    await ends("pending");
    await click("Make");
    await letGo();
    await ends("saved");

    expect(page.keys).toHaveLength(1);
    expect(await page.namesOnServer()).toEqual(["Acme"]);
    expect([...view.container.querySelectorAll("li")].map((li) => li.textContent)).toContain(
      "Acme",
    );
  });

  it("gets a new key each time", async () => {
    await click("Make");
    await ends("saved");
    await click("Make");
    // The status cannot tell the second end from the first. The list has a personal one too.
    await eventually(() => expect(view.container.querySelectorAll("li")).toHaveLength(3));

    expect(new Set(page.keys).size).toBe(2);
    expect(page.keys).not.toContain(null);
    expect(await page.namesOnServer()).toEqual(["Acme", "Acme"]);
  });
});

describe("a write that may have happened", () => {
  it.each<[string, Way]>([
    ["the answer is lost", lost],
    ["it takes too long", () => Promise.reject(new DOMException("Too long", "TimeoutError"))],
    ["the server breaks", says(500, "internal")],
    ["a proxy answers", () => Promise.resolve(new Response("Not here", { status: 404 }))],
    ["the first call still runs", says(409, "idempotency-key-in-use")],
    ["there were too many calls", says(429, "rate-limited")],
  ])("is sent again with the same key when %s", async (_case, way) => {
    page.ways.push(way);
    await click("Make");
    await ends("unsure");
    await click("Again", 2);
    await ends("saved");

    expect(page.keys).toHaveLength(2);
    expect(new Set(page.keys).size).toBe(1);
    expect(await page.namesOnServer()).toEqual(["Acme"]);
  });

  it("is something new when the person submits again", async () => {
    page.ways.push(says(500, "internal"));
    await click("Make");
    await ends("unsure");
    await click("Make");
    await ends("saved");

    expect(new Set(page.keys).size).toBe(2);
  });
});

describe("a write that the server refuses", () => {
  it.each([
    [403, "forbidden"],
    [409, "already-member"],
    [422, "idempotency-key-reused"],
  ])("with %s %s is not sent again, and the next submit has a new key", async (status, code) => {
    page.ways.push(says(status, code));
    await click("Make");
    await ends("refused");
    expect(said()[1]).toContain(code);

    await click("Again");
    expect(page.keys).toHaveLength(1);

    await click("Make");
    await ends("saved");
    expect(new Set(page.keys).size).toBe(2);
  });
});

describe("after a write that is saved", () => {
  it("keeps a failed refresh apart from it", async () => {
    page.page.readsFail = true;
    await click("Make");
    await ends("saved");

    expect(said()).toEqual(["saved", "", expect.stringContaining("503")]);

    await click("Again");
    expect(page.keys).toHaveLength(1);
    expect(await page.namesOnServer()).toEqual(["Acme"]);
  });
});

describe("a page whose user changed", () => {
  it.each<[string, Way]>([
    ["a good answer", (reach) => reach()],
    ["a failure", lost],
  ])("drops %s that comes late", async (_case, answer) => {
    const { way, letGo } = held();

    page.ways.push(async (reach) => {
      await way(reach);

      return answer(reach);
    });
    await click("Make");
    await ends("pending");

    const readsBefore = page.page.reads;

    await act(async () => {
      await page.pageUser.send(() => Promise.resolve(problem(409, "session-changed")))("/a");
    });
    expect(page.pageUser.hasChanged()).toBe(true);

    await letGo();
    await ends("idle");

    expect(said()).toEqual(["idle", "", ""]);
    expect(page.page.reads).toBe(readsBefore);
  });
});
