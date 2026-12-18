import http from "node:http";
import { createUnifiedMockHandler } from "@travelkit/mock-adapters";
import { InMemorySessionStore, MAX_REQUEST_BODY_BYTES } from "@travelkit/mock-core";

export interface LocalMockServerOptions {
  port?: number;
  host?: string;
  rateLimitPerMinute?: number;
  quiet?: boolean;
  maxBodyBytes?: number;
}

export interface RunningMockServer {
  readonly server: http.Server;
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
}

export function formatHostForUrl(host: string): string {
  const trimmed = host.trim();
  if (trimmed.includes(":") && !trimmed.startsWith("[") && !trimmed.endsWith("]")) {
    return `[${trimmed}]`;
  }
  return trimmed;
}

export async function startMockServer(
  options: LocalMockServerOptions = {},
): Promise<RunningMockServer> {
  const host = options.host ?? "127.0.0.1";
  const urlHost = formatHostForUrl(host);
  const requestedPort = options.port ?? 4010;
  const maxBodyBytes = options.maxBodyBytes ?? MAX_REQUEST_BODY_BYTES;
  const store = new InMemorySessionStore();

  let actualPort = requestedPort;
  let actualOrigin = `http://${urlHost}:${requestedPort}`;
  let handler: ReturnType<typeof createUnifiedMockHandler> | null = null;
  const getHandler = () => {
    if (!handler) {
      handler = createUnifiedMockHandler({
        sessionStore: store,
        rateLimitPerMinute: options.rateLimitPerMinute ?? 1000,
        baseOrigin: actualOrigin,
      });
    }
    return handler;
  };

  const server = http.createServer(async (req, res) => {
    const started = Date.now();
    const method = req.method ?? "GET";
    try {
      const reqUrl = new URL(req.url ?? "/", actualOrigin);

      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (Array.isArray(v)) {
          for (const item of v) headers.append(k, item);
        } else if (typeof v === "string") {
          headers.set(k, v);
        }
      }

      let body: Uint8Array | undefined;
      if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
        const rawCl = headers.get("content-length")?.trim();
        if (rawCl && /^\d+$/.test(rawCl)) {
          const declared = Number.parseInt(rawCl, 10);
          if (Number.isFinite(declared) && declared > maxBodyBytes) {
            res.writeHead(413, {
              "Content-Type": "application/json; charset=utf-8",
              "Access-Control-Allow-Origin": "*",
            });
            res.end(
              JSON.stringify({
                type: "payload_too_large",
                message: `Request body exceeds ${maxBodyBytes}-byte limit.`,
              }),
            );
            if (typeof req.resume === "function") req.resume();
            return;
          }
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;
        for await (const chunk of req) {
          const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
          totalBytes += buf.byteLength;
          if (totalBytes > maxBodyBytes) {
            res.writeHead(413, {
              "Content-Type": "application/json; charset=utf-8",
              "Access-Control-Allow-Origin": "*",
            });
            res.end(
              JSON.stringify({
                type: "payload_too_large",
                message: `Request body exceeds ${maxBodyBytes}-byte limit.`,
              }),
            );
            if (typeof req.destroy === "function") req.destroy();
            return;
          }
          chunks.push(buf);
        }
        if (chunks.length > 0) {
          body = new Uint8Array(Buffer.concat(chunks));
        }
      }

      const webReq = new Request(reqUrl.toString(), {
        method,
        headers,
        body: body ? Buffer.from(body) : undefined,
      });

      const webRes = await getHandler()(webReq);
      const outHeaders: Record<string, string> = {};
      webRes.headers.forEach((v, k) => {
        outHeaders[k] = v;
      });

      res.writeHead(webRes.status, outHeaders);
      if (webRes.status === 204 || method === "HEAD") {
        res.end();
      } else {
        const buf = Buffer.from(await webRes.arrayBuffer());
        res.end(buf);
      }

      if (!options.quiet) {
        const ms = Date.now() - started;
        process.stdout.write(`${method.padEnd(6)} ${reqUrl.pathname} -> ${webRes.status} (${ms}ms)\n`);
      }
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      }
      res.end(JSON.stringify({ type: "internal_error", message: "Unexpected server error." }));
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, () => {
      const addr = server.address();
      actualPort = typeof addr === "object" && addr ? addr.port : requestedPort;
      actualOrigin = `http://${urlHost}:${actualPort}`;
      handler = createUnifiedMockHandler({
        sessionStore: store,
        rateLimitPerMinute: options.rateLimitPerMinute ?? 1000,
        baseOrigin: actualOrigin,
      });
      resolve();
    });
  });

  return {
    server,
    url: actualOrigin,
    port: actualPort,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
