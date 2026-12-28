import { connect, createServer, type Server, type Socket } from "node:net";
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

interface Certificate {
  readonly key: string;
  readonly cert: string;
}

// Hands over each connection that asks for TLS, inside of it, and the first bytes of every other one.
const listen = async (
  certificate: Certificate,
  onTls: (tls: TLSSocket) => void,
  onPlain: (chunk: Buffer) => void,
): Promise<{ readonly server: Server; readonly port: number }> => {
  const secure = (socket: Socket) => {
    const tls = new TLSSocket(socket, {
      isServer: true,
      secureContext: createSecureContext(certificate),
    });

    tls.on("error", () => socket.destroy());
    onTls(tls);
  };

  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.once("data", (chunk: Buffer) => {
      if (chunk.equals(SSL_REQUEST)) {
        socket.write("S");
        secure(socket);
      } else {
        onPlain(chunk);
        socket.end();
      }
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  return { server, port: Schema.decodeUnknownSync(Port)(server.address()).port };
};

// Speaks only the start of the Postgres protocol, then closes.
export const startPostgresListener = async (certificate: Certificate): Promise<Listener> => {
  let [plain, encrypted, askedForTls] = ["", "", false];

  const { server, port } = await listen(
    certificate,
    (tls) => {
      askedForTls = true;
      tls.on("data", (chunk: Buffer) => {
        encrypted += chunk.toString("latin1");
        tls.end();
      });
    },
    (chunk) => {
      plain += chunk.toString("latin1");
    },
  );

  return {
    port,
    plain: () => plain,
    encrypted: () => encrypted,
    askedForTls: () => askedForTls,
    stop: () => server.close(),
  };
};

// The local Postgres has no TLS. This stands in front of it and has one, as the server of a host does.
export const startPostgresTls = async (
  certificate: Certificate,
  behind: URL,
): Promise<Pick<Listener, "port" | "stop">> => {
  const { server, port } = await listen(
    certificate,
    (tls) => {
      const database = connect(Number(behind.port), behind.hostname);

      database.on("error", () => tls.destroy());
      tls.on("close", () => database.destroy());
      tls.pipe(database).pipe(tls);
    },
    () => undefined,
  );

  return { port, stop: () => server.close() };
};
