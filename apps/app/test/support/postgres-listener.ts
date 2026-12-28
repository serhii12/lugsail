import { createServer, type Socket } from "node:net";
import { createSecureContext, TLSSocket } from "node:tls";

import { Schema } from "effect";

const Port = Schema.Struct({ port: Schema.Number });

const SSL_REQUEST = Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]);

export interface Listener {
  readonly port: number;
  // What the client sent that anyone on the network could read, after its request for TLS.
  readonly plain: () => string;
  // What it sent only after it accepted the certificate.
  readonly encrypted: () => string;
  readonly askedForTls: () => boolean;
  readonly stop: () => void;
}

// Speaks only the start of the Postgres protocol, then closes. With `serve`, that one gets the connection
// inside TLS, and nothing of it is kept.
export const startPostgresListener = async (
  certificate: { readonly key: string; readonly cert: string },
  serve?: (tls: TLSSocket) => void,
): Promise<Listener> => {
  let [plain, encrypted, askedForTls] = ["", "", false];

  const secure = (socket: Socket) => {
    const tls = new TLSSocket(socket, {
      isServer: true,
      secureContext: createSecureContext(certificate),
    });

    tls.on("error", () => socket.destroy());

    if (serve !== undefined) {
      serve(tls);

      return;
    }

    tls.on("data", (chunk: Buffer) => {
      encrypted += chunk.toString("latin1");
      tls.end();
    });
  };

  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.once("data", (chunk: Buffer) => {
      if (chunk.equals(SSL_REQUEST)) {
        askedForTls = true;
        socket.write("S");
        secure(socket);
      } else {
        plain += chunk.toString("latin1");
        socket.end();
      }
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  return {
    port: Schema.decodeUnknownSync(Port)(server.address()).port,
    plain: () => plain,
    encrypted: () => encrypted,
    askedForTls: () => askedForTls,
    stop: () => server.close(),
  };
};
