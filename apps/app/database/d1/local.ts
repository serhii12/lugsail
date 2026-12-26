import { Miniflare } from "miniflare";

// With a path, the database is the file that the local Worker opens. Without one, it is in memory.
export const openLocalD1 = async (id: string, persistTo?: string) => {
  const miniflare = new Miniflare({
    resourcePersistencePath: persistTo,
    workers: [
      {
        config: {
          name: "d1-tooling",
          compatibilityDate: "2026-12-17",
          env: { DB: { type: "d1", id } },
        },
        legacy: {
          serviceWorkerScript:
            "addEventListener('fetch', (event) => event.respondWith(new Response(null, { status: 404 })));",
        },
      },
    ],
  });

  return { db: await miniflare.getD1Database("DB"), dispose: () => miniflare.dispose() };
};
