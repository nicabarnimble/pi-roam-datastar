import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request, type IncomingHttpHeaders } from "node:http";

export interface Exchange {
  method: string;
  url: string;
  started: number;
  incoming: IncomingHttpHeaders;
  closed: Promise<void>;
  status?: number;
  chunks: { at: number; text: string }[];
  ended: boolean;
}

/** Real HTTP/1.1 TCP proxy. Pipe for backpressure; use Chord's verified relay boundary. */
export async function reverseProxy(port: number) {
  const exchanges: Exchange[] = [];
  const proof = randomUUID();
  let origin: URL;
  const server = createServer((req, res) => {
    if (req.headers.host !== origin.host) { res.writeHead(421).end(); return; }
    const end = Promise.withResolvers<void>();
    const exchange: Exchange = {
      method: req.method!, url: req.url!, started: performance.now(), incoming: req.headers,
      closed: end.promise, chunks: [], ended: false,
    };
    exchanges.push(exchange);
    const upstream = request({ host: "127.0.0.1", port, path: req.url, method: req.method,
      headers: { ...req.headers, host: `127.0.0.1:${port}`, connection: "close",
        "x-forwarded-host": origin.host, "x-counter-proxy-proof": proof }, agent: false });
    upstream.on("response", (answer) => {
      exchange.status = answer.statusCode;
      const { connection: _connection, "transfer-encoding": _encoding, ...headers } = answer.headers;
      res.writeHead(answer.statusCode!, headers);
      res.flushHeaders();
      if (String(headers["content-type"]).startsWith("text/event-stream")) {
        answer.on("data", (chunk: Buffer) => exchange.chunks.push({ at: performance.now(), text: chunk.toString() }));
      }
      answer.on("error", () => res.destroy());
      answer.pipe(res);
    });
    upstream.on("error", () => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end();
    });
    res.once("close", () => {
      upstream.destroy();
      exchange.ended = true;
      end.resolve();
    });
    req.pipe(upstream);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No proxy port");
  origin = new URL(`http://127.0.0.1:${address.port}`);
  return {
    origin: origin.origin,
    proof,
    exchanges,
    close: async () => {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
