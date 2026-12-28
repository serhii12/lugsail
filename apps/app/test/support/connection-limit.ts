// Fails a test file that opens very many connections. A closed one keeps its local port for a while, so
// a loop of them takes all ports of the machine, and then other tests fail with EADDRNOTAVAIL. It counts
// the connections of the test process only, not those of a program that a test starts.
import { subscribe } from "node:diagnostics_channel";

import { afterAll } from "vite-plus/test";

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
