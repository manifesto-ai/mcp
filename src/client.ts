import { Client } from "@modelcontextprotocol/sdk/client";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  CallToolResultSchema,
  ErrorCode,
  McpError,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";

import packageJson from "../package.json";

import type { McpEnv, McpErrorCode, McpServerDef } from "./types.js";

const DEFAULT_TOOL_TIMEOUT_MS = 30_000;

export interface McpToolClient {
  callTool(tool: string, args: Record<string, unknown>): Promise<CallToolResult>;
  close(): Promise<void>;
}

export interface McpClientRegistry {
  get(serverKey: string, server: McpServerDef): Promise<McpToolClient>;
  closeAll(): Promise<void>;
}

type ConnectMcpClient = (
  serverKey: string,
  server: McpServerDef,
  env: McpEnv,
  onClose: () => void,
) => Promise<McpToolClient>;

export class McpClientError extends Error {
  readonly code: McpErrorCode;

  constructor(code: McpErrorCode, message: string) {
    super(message);
    this.name = "McpClientError";
    this.code = code;
  }
}

function normalizeErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }

  return fallback;
}

function classifyMcpError(
  error: unknown,
  fallbackCode: McpErrorCode,
  fallbackMessage: string,
): McpClientError {
  if (error instanceof McpClientError) {
    return error;
  }

  if (error instanceof McpError) {
    if (error.code === ErrorCode.ConnectionClosed) {
      return new McpClientError("MCP_SERVER_UNAVAILABLE", error.message);
    }

    if (error.code === ErrorCode.RequestTimeout) {
      return new McpClientError("MCP_CALL_FAILED", error.message);
    }

    return new McpClientError(fallbackCode, error.message);
  }

  return new McpClientError(fallbackCode, normalizeErrorMessage(error, fallbackMessage));
}

function getAuthHeaders(
  serverKey: string,
  server: McpServerDef,
  env: McpEnv,
): Record<string, string> | undefined {
  if (server.auth.type === "none") {
    return undefined;
  }

  const token = env[server.auth.envKey]?.trim();

  if (!token) {
    throw new McpClientError(
      "MCP_SERVER_UNAVAILABLE",
      `Missing required env var "${server.auth.envKey}" for MCP server "${serverKey}".`,
    );
  }

  return {
    Authorization: `Bearer ${token}`,
  };
}

async function connectMcpClient(
  serverKey: string,
  server: McpServerDef,
  env: McpEnv,
  onClose: () => void,
): Promise<McpToolClient> {
  let endpoint: URL;

  try {
    endpoint = new URL(server.url);
  } catch (error) {
    throw classifyMcpError(
      error,
      "MCP_SERVER_UNAVAILABLE",
      `Invalid URL for MCP server "${serverKey}".`,
    );
  }

  const requestHeaders = getAuthHeaders(serverKey, server, env);
  const client = new Client(
    {
      name: packageJson.name,
      version: packageJson.version,
    },
    { capabilities: {} },
  );

  client.onclose = onClose;

  try {
    if (server.transport === "http") {
      await client.connect(
        new StreamableHTTPClientTransport(endpoint, {
          requestInit: requestHeaders ? { headers: requestHeaders } : undefined,
        }),
      );
    } else {
      await client.connect(
        new SSEClientTransport(endpoint, {
          requestInit: requestHeaders ? { headers: requestHeaders } : undefined,
        }),
      );
    }
  } catch (error) {
    await client.close().catch(() => undefined);
    throw classifyMcpError(
      error,
      "MCP_SERVER_UNAVAILABLE",
      `Unable to connect to MCP server "${serverKey}".`,
    );
  }

  return {
    async callTool(tool: string, args: Record<string, unknown>): Promise<CallToolResult> {
      try {
        const result = await client.callTool(
          {
            name: tool,
            arguments: Object.keys(args).length > 0 ? args : undefined,
          },
          CallToolResultSchema,
          { timeout: DEFAULT_TOOL_TIMEOUT_MS },
        );

        if ("toolResult" in result) {
          throw new McpClientError(
            "MCP_CALL_FAILED",
            `MCP tool "${tool}" returned an unsupported compatibility result.`,
          );
        }

        return result;
      } catch (error) {
        throw classifyMcpError(
          error,
          "MCP_CALL_FAILED",
          `MCP tool "${tool}" failed.`,
        );
      }
    },
    close() {
      return client.close();
    },
  };
}

export function createClientRegistry(
  env: McpEnv,
  connect: ConnectMcpClient = connectMcpClient,
): McpClientRegistry {
  const clients = new Map<string, Promise<McpToolClient>>();

  return {
    async get(serverKey: string, server: McpServerDef): Promise<McpToolClient> {
      const cached = clients.get(serverKey);

      if (cached) {
        return cached;
      }

      const pending = connect(serverKey, server, env, () => {
        clients.delete(serverKey);
      }).catch((error) => {
        clients.delete(serverKey);
        throw error;
      });

      clients.set(serverKey, pending);
      return pending;
    },

    async closeAll(): Promise<void> {
      const pendingClients = Array.from(clients.values());
      clients.clear();

      const settled = await Promise.allSettled(pendingClients);

      await Promise.all(
        settled.flatMap((result) =>
          result.status === "fulfilled" ? [result.value.close()] : [],
        ),
      );
    },
  };
}
