import { connect, createServer, type Socket } from "node:net";

import { Schema } from "effect";

const Port = Schema.Struct({ port: Schema.Number });

// Stands in front of a real server. Nothing comes back after the client sent a piece with this text.
export const startFrozenPostgres = async (url: string, freezesAt: string) => {
  const target = new URL(url);
  // Read now: `target` gets the port of this stand-in below, and it must not connect to itself.
  const [realPort, realHost] = [Number(target.port), target.hostname];
  const sockets: Socket[] = [];
  let [connections, froze] = [0, false];

  const server = createServer((client) => {
    const real = connect(realPort, realHost);
    let isFrozen = false;

    connections += 1;
    sockets.push(client, real);

    for (const socket of [client, real]) {
      socket.on("error", () => socket.destroy());
    }

    client.on("data", (piece) => {
      isFrozen ||= piece.includes(freezesAt);
      froze ||= isFrozen;

      if (!isFrozen) {
        real.write(piece);
      }
    });
    real.pipe(client);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  target.port = String(Schema.decodeUnknownSync(Port)(server.address()).port);

  return {
    url: target.href,
    connections: () => connections,
    froze: () => froze,
    stop: () => {
      for (const socket of sockets) {
        socket.destroy();
      }

      server.close();
    },
  };
};
