import {
  createServer,
  type IncomingMessage,
  type Server as NodeHttpServer,
  type ServerResponse,
} from "node:http";

import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type { ManifestoMcpServerAuth } from "./runtime-types.js";

type Warn = (message: string) => void;

type ResolvedHttpAuth =
  | { readonly type: "none" }
  | { readonly type: "bearer"; readonly token: string };

type HttpServerController = {
  readonly httpServer: NodeHttpServer | undefined;
  listen(): Promise<void>;
  close(): Promise<void>;
};

function getEnvToken(envKey: string): string {
  const token = process.env[envKey]?.trim();

  if (!token) {
    throw new Error(`Missing required env var "${envKey}" for HTTP MCP auth.`);
  }

  return token;
}

function resolveHttpAuth(
  auth: ManifestoMcpServerAuth | undefined,
  warn: Warn,
): ResolvedHttpAuth {
  if (!auth) {
    throw new Error("HTTP transport requires an auth option.");
  }

  if (auth.type === "none") {
    if (!auth.unsafeNoAuth) {
      throw new Error("HTTP auth type \"none\" requires unsafeNoAuth: true.");
    }

    warn("Starting HTTP MCP server without auth because unsafeNoAuth is enabled.");
    return { type: "none" };
  }

  if (auth.type === "env") {
    return {
      type: "bearer",
      token: getEnvToken(auth.envKey),
    };
  }

  const token = auth.token.trim();

  if (!token) {
    throw new Error("HTTP bearer auth token must be a non-empty string.");
  }

  return {
    type: "bearer",
    token,
  };
}

function getRequestPath(req: IncomingMessage, host: string): string | null {
  try {
    return new URL(req.url ?? "/", `http://${host}`).pathname;
  } catch {
    return null;
  }
}

function parseBearerToken(req: IncomingMessage): string | null {
  const authorization = req.headers.authorization;

  if (!authorization) {
    return null;
  }

  const match = authorization.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

function writePlainResponse(
  res: ServerResponse,
  statusCode: number,
  body: string,
  headers?: Record<string, string>,
): void {
  res.statusCode = statusCode;

  for (const [key, value] of Object.entries(headers ?? {})) {
    res.setHeader(key, value);
  }

  res.setHeader("content-type", "text/plain; charset=utf-8");
  res.end(body);
}

function ensureAuthorized(
  req: IncomingMessage,
  res: ServerResponse,
  auth: ResolvedHttpAuth,
): boolean {
  if (auth.type === "none") {
    return true;
  }

  const token = parseBearerToken(req);

  if (token === auth.token) {
    return true;
  }

  writePlainResponse(res, 401, "Unauthorized", {
    "www-authenticate": 'Bearer realm="manifesto-mcp"',
  });
  return false;
}

function writeJsonRpcErrorResponse(
  res: ServerResponse,
  statusCode: number,
  code: number,
  message: string,
): void {
  res.statusCode = statusCode;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.end(
    JSON.stringify({
      jsonrpc: "2.0",
      error: {
        code,
        message,
      },
      id: null,
    }),
  );
}

export function createHttpServerController(
  createMcpServer: () => McpServer,
  host: string,
  port: number,
  auth: ManifestoMcpServerAuth | undefined,
  warn: Warn,
): HttpServerController {
  const resolvedAuth = resolveHttpAuth(auth, warn);
  let httpServer: NodeHttpServer | undefined;
  let listenPromise: Promise<void> | undefined;

  return {
    get httpServer(): NodeHttpServer | undefined {
      return httpServer;
    },

    async listen(): Promise<void> {
      if (listenPromise) {
        return listenPromise;
      }

      listenPromise = (async () => {
        httpServer = createServer(async (req, res) => {
          if (getRequestPath(req, `${host}:${port || 80}`) !== "/mcp") {
            writePlainResponse(res, 404, "Not Found");
            return;
          }

          if (!ensureAuthorized(req, res, resolvedAuth)) {
            return;
          }

          try {
            if (req.method === "POST") {
              const server = createMcpServer();
              const transport = new StreamableHTTPServerTransport({
                sessionIdGenerator: undefined,
              });

              await server.connect(transport);
              res.once("close", () => {
                void transport.close();
                void server.close();
              });
              await transport.handleRequest(req, res);
              return;
            }

            if (req.method === "GET" || req.method === "DELETE") {
              writeJsonRpcErrorResponse(res, 405, -32000, "Method not allowed.");
              return;
            }

            writePlainResponse(res, 405, "Method Not Allowed");
          } catch (error) {
            const message =
              error instanceof Error && error.message.trim().length > 0
                ? error.message
                : "Internal Server Error";
            writePlainResponse(res, 500, message);
          }
        });

        await new Promise<void>((resolve, reject) => {
          const serverRef = httpServer;

          if (!serverRef) {
            reject(new Error("HTTP server was not created."));
            return;
          }

          const onError = (error: Error) => {
            serverRef.off("listening", onListening);
            reject(error);
          };

          const onListening = () => {
            serverRef.off("error", onError);
            resolve();
          };

          serverRef.once("error", onError);
          serverRef.once("listening", onListening);
          serverRef.listen(port, host);
        });
      })().catch((error) => {
        listenPromise = undefined;
        httpServer = undefined;
        throw error;
      });

      return listenPromise;
    },

    async close(): Promise<void> {
      listenPromise = undefined;

      if (!httpServer) {
        return;
      }

      const serverRef = httpServer;
      httpServer = undefined;

      await new Promise<void>((resolve, reject) => {
        serverRef.close((error) => {
          if (error) {
            reject(error);
            return;
          }

          resolve();
        });
      });
    },
  };
}
