import { connect, createServer, type Socket } from "node:net";

import { Schema } from "effect";

const Port = Schema.Struct({ port: Schema.Number });

// Stands in front of a real server. Nothing comes back after the client sent a piece with this text.
export const startFrozenPostgres = async (url: string, freezesAt: string) => {
  const target = new URL(url);
  const sockets: Socket[] = [];

  const server = createServer((client) => {
    const real = connect(Number(target.port), target.hostname);
    let isFrozen = false;

    sockets.push(client, real);

    for (const socket of [client, real]) {
      socket.on("error", () => socket.destroy());
    }

    client.on("data", (piece) => {
      isFrozen ||= piece.includes(freezesAt);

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
    stop: () => {
      for (const socket of sockets) {
        socket.destroy();
      }

      server.close();
    },
  };
};
