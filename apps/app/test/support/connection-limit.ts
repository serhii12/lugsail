import { subscribe } from "node:diagnostics_channel";

import { afterAll } from "vite-plus/test";

// A closed connection keeps its local port for a while, so a loop of them takes all ports of the
// machine, and other tests then fail with EADDRNOTAVAIL.
const MOST = 3_000;

let opened = 0;

subscribe("net.client.socket", () => {
  opened += 1;
});

afterAll(() => {
  if (opened > MOST) {
    throw new Error(
      `This test file opened ${opened} connections, and ${MOST} is the most. Find the loop, or use one connection again.`,
    );
  }
});
