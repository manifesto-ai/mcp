import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import packageJson from "../package.json";

import { createHttpServerController } from "./runtime-http.js";
import { registerRuntimeTools } from "./runtime-tools.js";
import type {
  ManifestoMcpServerHandle,
  ManifestoMcpServerOptions,
  ManifestoMcpRuntimeInstance,
} from "./runtime-types.js";

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 3000;

function defaultWarn(message: string): void {
  console.warn(message);
}

function createRuntimeServer(instance: ManifestoMcpRuntimeInstance): McpServer {
  const server = new McpServer(
    {
      name: packageJson.name,
      version: packageJson.version,
    },
    {
      capabilities: {
        tools: {},
      },
    },
  );

  registerRuntimeTools(server, instance);
  return server;
}

export function createManifestoMcpServer(
  instance: ManifestoMcpRuntimeInstance,
  options: ManifestoMcpServerOptions = {},
): ManifestoMcpServerHandle {
  const transport = options.transport ?? "stdio";
  const host = options.host ?? DEFAULT_HOST;
  const port = options.port ?? DEFAULT_PORT;
  const warn = defaultWarn;
  const server = createRuntimeServer(instance);

  let stdioPromise: Promise<void> | undefined;
  const httpController =
    transport === "http"
      ? createHttpServerController(() => createRuntimeServer(instance), host, port, options.auth, warn)
      : undefined;

  return {
    transport,
    server,

    get httpServer() {
      return httpController?.httpServer;
    },

    async connectStdio(): Promise<void> {
      if (transport !== "stdio") {
        throw new Error("connectStdio() is only available when transport is \"stdio\".");
      }

      if (!stdioPromise) {
        stdioPromise = server.connect(new StdioServerTransport()).catch((error) => {
          stdioPromise = undefined;
          throw error;
        });
      }

      return stdioPromise;
    },

    async listen(): Promise<void> {
      if (transport !== "http") {
        throw new Error("listen() is only available when transport is \"http\".");
      }

      return httpController?.listen();
    },

    async close(): Promise<void> {
      await Promise.allSettled([
        httpController?.close(),
        server.close(),
      ]);

      stdioPromise = undefined;
    },
  };
}

export type {
  ManifestoMcpServerAuth,
  ManifestoMcpServerHandle as ManifestoMcpServer,
  ManifestoMcpServerOptions,
  ManifestoMcpServerTransport,
  ManifestoMcpRuntimeInstance,
} from "./runtime-types.js";
