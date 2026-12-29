import { useQuery } from "@tanstack/react-query";
import { act, Activity, startTransition, Suspense, use, useState } from "react";
import { expect, vi } from "vite-plus/test";

import { call, createApi, type Fetcher } from "../../src/client/api.ts";
import { createPageUser, type PageUser } from "../../src/client/page-user.ts";
import { createQueryClient } from "../../src/client/query-client.ts";
import { useWrite } from "../../src/client/write.ts";
import { createApp } from "../../src/server/app/app.ts";
import type { Tenant } from "../../src/server/business/tenants/tenants.ts";
import { jsonOf } from "../support/http.ts";
import { signToken, testDependencies, testEnv } from "../support/server.ts";
import { eventually, renderPart } from "./harness.tsx";

type Reach = () => Promise<Response>;

// What happens to one write on its way. `reach` gives it to the real server.
export type Way = (reach: Reach, signal: AbortSignal) => Promise<Response>;

interface NewTenant {
  name: string;
}

interface Kept {
  readonly submit: (tenant: NewTenant) => Promise<void>;
  readonly retry: () => Promise<void>;
}

const PATH = "/api/v1/tenants";

const problem = (status: number, code: string) =>
  Response.json({ type: "a", status, code, errors: null, traceId: "t-1" }, { status });

const newPage = async () => {
  const server = createApp(testDependencies());
  const authorization = `Bearer ${await signToken("ana")}`;
  const pageUser = createPageUser();
  const queryClient = createQueryClient();
  const ways: Array<Way> = [];
  const keys: Array<string | null> = [];
  const input: NewTenant = { name: "Acme" };
  const kept: Array<Kept> = [];
  const reading = { fail: false, count: 0, held: Promise.resolve() };
  const saved = vi.fn<(tenant: Pick<Tenant, "name">) => void>();

  const fetcher: Fetcher = (address, init) => {
    const headers = new Headers(init?.headers);

    headers.set("authorization", authorization);

    const reach = async () => server.request(address, { ...init, headers }, testEnv());

    if (init?.method === "POST") {
      keys.push(headers.get("idempotency-key"));

      const way: Way = ways.shift() ?? ((go) => go());

      return way(reach, init.signal ?? new AbortController().signal);
    }

    reading.count += 1;

    const { held } = reading;
    const response = reading.fail ? Promise.resolve(problem(503, "internal")) : reach();

    return held.then(() => response);
  };

  const namesOnServer = async () => {
    const response = await server.request(PATH, { headers: { authorization } }, testEnv());
    const { tenants } = await jsonOf<{ tenants: ReadonlyArray<Tenant> }>(response);

    return tenants.flatMap(({ name }) => (name === null ? [] : [name])).toSorted();
  };

  const nextUser = async () => {
    await pageUser.send(() => Promise.resolve(problem(409, "session-changed")))("/a");
  };

  return {
    fetcher,
    pageUser,
    queryClient,
    ways,
    keys,
    input,
    kept,
    saved,
    reading,
    namesOnServer,
    nextUser,
  };
};

interface PartProps {
  readonly fetcher: Fetcher;
  readonly pageUser: PageUser;
  readonly input: NewTenant;
  readonly onSaved: (tenant: Pick<Tenant, "name">) => void;
  readonly keep: (kept: Kept) => void;
}

const Part = ({ fetcher, pageUser, input, onSaved, keep }: PartProps) => {
  const api = createApi("http://localhost/api", pageUser.send(fetcher));

  const tenants = {
    queryKey: ["tenants"],
    queryFn: () => call(api.v1.tenants.$get({ query: {} })),
    retry: false,
  };

  const list = useQuery(tenants);

  // docs/build-an-app.md shows the same lines. Change both together.
  const { submit, retry, status, data, error, refreshError } = useWrite({
    pageUser,
    send: (tenant: { name: string }, options) =>
      call(api.v1.tenants.$post({ json: tenant }, options)),
    refresh: { queryKey: ["tenants"] },
    onSaved,
  });

  return (
    <form action={() => submit(input)}>
      <button type="submit">Make</button>
      <button type="button" onClick={() => void retry()}>
        Again
      </button>
      <button type="button" onClick={() => keep({ submit, retry })}>
        Keep
      </button>
      <p>{[status, error?.message, refreshError?.message, data?.name].join("|")}</p>
      <ul>
        {list.data?.tenants.map(({ id, name }) => (
          <li key={id}>{name}</li>
        ))}
      </ul>
    </form>
  );
};

const NEVER = new Promise<never>(() => {});

const Loading = () => use(NEVER);

const Site = (props: PartProps) => {
  const [place, setPlace] = useState("here");

  return (
    <>
      <Suspense fallback="Loading">
        {place === "gone" ? (
          <p>elsewhere</p>
        ) : (
          <Activity mode={place === "Activity" ? "hidden" : "visible"}>
            <Part {...props} />
          </Activity>
        )}
        {place === "Suspense" && <Loading />}
      </Suspense>
      <button type="button" onClick={() => setPlace("Activity")}>
        Hide by Activity
      </button>
      <button type="button" onClick={() => setPlace("Suspense")}>
        Hide by Suspense
      </button>
      <button type="button" onClick={() => setPlace("here")}>
        Show
      </button>
      <button type="button" onClick={() => startTransition(() => setPlace("gone"))}>
        Leave
      </button>
    </>
  );
};

export const openWritePage = async ({ isStrict = false } = {}) => {
  const page = await newPage();

  // With the list on the page, so that a write has something to refresh.
  const { container, unmount } = await renderPart(
    <Site
      fetcher={page.fetcher}
      pageUser={page.pageUser}
      input={page.input}
      onSaved={page.saved}
      keep={(kept) => page.kept.push(kept)}
    />,
    page.queryClient,
    isStrict,
  );

  const said = () => container.querySelector("p")?.textContent.split("|") ?? [];

  const ends = (status: string) => eventually(() => expect(said()[0]).toBe(status));

  const button = (text: string) =>
    [...container.querySelectorAll("button")].find(({ textContent }) => textContent === text);

  const click = (text: string, times = 1) =>
    act(async () => {
      const found = button(text);

      for (let time = 0; time < times; time += 1) {
        found?.click();
      }
    });

  const keep = async (): Promise<Kept> => {
    await click("Keep");

    const kept = page.kept.at(-1);

    if (kept === undefined) {
      throw new Error("The page kept nothing");
    }

    return kept;
  };

  const changeUser = () => act(page.nextUser);

  // In an object, because the promise alone would be awaited here, before the test lets the write go.
  const start = async () => {
    const { submit } = await keep();
    let ended = Promise.resolve();

    await act(async () => {
      ended = submit(page.input);
    });

    return { ended };
  };

  // As the router leaves: in a transition, and without `act`, which runs every cleanup at once.
  const leave = async (onGone: () => void) => {
    const observer = new MutationObserver(() => {
      if (said()[0] === "elsewhere") {
        onGone();
      }
    });

    observer.observe(container, { childList: true, subtree: true });
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", false);

    try {
      button("Leave")?.click();
      await vi.waitFor(() => expect(said()[0]).toBe("elsewhere"));
    } finally {
      Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
      observer.disconnect();
    }
  };

  const listed = () => [...container.querySelectorAll("li")].map((li) => li.textContent);

  // A refresh joins a first read that still runs, and `reading.count` would not show it.
  await eventually(() => expect(listed()).toHaveLength(1));

  return { ...page, unmount, said, ends, click, keep, start, leave, changeUser, listed };
};

export const lost: Way = async (reach) => {
  await reach();

  throw new TypeError("Failed to fetch");
};

export const says =
  (status: number, code: string): Way =>
  () =>
    Promise.resolve(problem(status, code));

export const held = () => {
  const { promise, resolve } = Promise.withResolvers<void>();

  const way: Way = async (reach) => {
    const response = await reach();

    await promise;

    return response;
  };

  return { way, letGo: () => act(async () => resolve()) };
};
