import { setPatch, semanticPathToPatchPath } from "@manifesto-ai/core";
import { createManifesto } from "@manifesto-ai/sdk";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it, vi } from "vitest";

import { createClientRegistry, McpClientError, type McpToolClient } from "./client.js";
import { createMcpEffects, mcpEffects } from "./effects.js";
import type { McpClientRegistry } from "./client.js";
import type { McpEffectManifest, McpServerDef } from "./types.js";

const server: McpServerDef = {
  url: "https://example.com/mcp",
  transport: "http",
  auth: { type: "none" },
};

function createManifest(
  manifest: Partial<McpEffectManifest> = {},
): McpEffectManifest {
  return {
    bindings: {},
    servers: { api: server },
    ...manifest,
  };
}

function createRegistryWithClient(client: McpToolClient): McpClientRegistry {
  return {
    get: vi.fn(async () => client),
    closeAll: vi.fn(async () => undefined),
  };
}

async function invokeEffect(
  handler: ReturnType<typeof createMcpEffects>[string],
  params: Record<string, unknown>,
) {
  return handler(params, { snapshot: {} as never });
}

describe("mcpEffects", () => {
  it("skips built-in effect bindings with a warning", () => {
    const warn = vi.fn();
    const effects = createMcpEffects(
      createManifest({
        bindings: {
          "array.map": {
            server: "api",
            tool: "map_items",
          },
        },
      }),
      {},
      {
        warn,
        registry: createRegistryWithClient({
          callTool: vi.fn(
            async (_tool: string, _args: Record<string, unknown>): Promise<CallToolResult> => ({
              content: [],
            }),
          ),
          close: vi.fn(async () => undefined),
        }),
      },
    );

    expect(effects).toEqual({});
    expect(warn).toHaveBeenCalledWith('Skipping built-in effect binding "array.map".');
  });

  it("returns fail and host patches for invalid bindings", async () => {
    const effects = createMcpEffects(
      createManifest({
        bindings: {
          "api.fetchUser": {
            server: "missing",
            tool: "get_user",
          },
        },
      }),
      {},
    );

    const patches = await invokeEffect(effects["api.fetchUser"], {
      id: "user-1",
      into: "data.user",
      fail: "data.error",
    });

    expect(patches).toEqual([
      setPatch(semanticPathToPatchPath("data.error"), {
        $error: true,
        code: "MCP_CALL_FAILED",
        message:
          'Invalid MCP binding for "api.fetchUser": binding.server "missing" is not defined in manifest.servers.',
      }),
      setPatch(semanticPathToPatchPath("$host.mcpErrors.api.fetchUser"), {
        $error: true,
        code: "MCP_CALL_FAILED",
        message:
          'Invalid MCP binding for "api.fetchUser": binding.server "missing" is not defined in manifest.servers.',
      }),
    ]);
  });

  it("maps params and resolves structured content through resultPath", async () => {
    const callTool = vi.fn(
      async (_tool: string, _args: Record<string, unknown>): Promise<CallToolResult> => ({
        content: [],
        structuredContent: {
          data: {
            price: 123,
          },
        },
      }),
    );

    const registry = createRegistryWithClient({
      callTool,
      close: vi.fn(async () => undefined),
    });

    const effects = createMcpEffects(
      createManifest({
        bindings: {
          "exchange.ticker": {
            server: "api",
            tool: "get_ticker",
            paramsMap: { symbol: "ticker" },
            resultPath: "data.price",
          },
        },
      }),
      {},
      { registry },
    );

    const patches = await invokeEffect(effects["exchange.ticker"], {
      symbol: "BTC",
      ticker: "ETH",
      into: "market.price",
      pass: "ignored",
    });

    expect(callTool).toHaveBeenCalledWith("get_ticker", { ticker: "BTC" });
    expect(patches).toEqual([
      setPatch(semanticPathToPatchPath("market.price"), 123),
    ]);
  });

  it("parses JSON text content and falls back to raw text", async () => {
    const registry = createRegistryWithClient({
      callTool: vi
        .fn()
        .mockResolvedValueOnce({
          content: [{ type: "text", text: '{"value":"Ada"}' }],
        } satisfies CallToolResult)
        .mockResolvedValueOnce({
          content: [{ type: "text", text: "raw text" }],
        } satisfies CallToolResult),
      close: vi.fn(async () => undefined),
    });

    const effects = createMcpEffects(
      createManifest({
        bindings: {
          "api.lookup": {
            server: "api",
            tool: "lookup",
            resultPath: "value",
          },
          "api.echo": {
            server: "api",
            tool: "echo",
          },
        },
      }),
      {},
      { registry },
    );

    await expect(
      invokeEffect(effects["api.lookup"], { into: "data.user" }),
    ).resolves.toEqual([
      setPatch(semanticPathToPatchPath("data.user"), "Ada"),
    ]);

    await expect(
      invokeEffect(effects["api.echo"], { into: "data.message" }),
    ).resolves.toEqual([
      setPatch(semanticPathToPatchPath("data.message"), "raw text"),
    ]);
  });

  it("writes tool errors to fail and host paths", async () => {
    const registry = createRegistryWithClient({
      callTool: vi.fn(
        async (_tool: string, _args: Record<string, unknown>): Promise<CallToolResult> => ({
          content: [{ type: "text", text: "upstream rejected request" }],
          isError: true,
        }),
      ),
      close: vi.fn(async () => undefined),
    });

    const effects = createMcpEffects(
      createManifest({
        bindings: {
          "api.fetchUser": {
            server: "api",
            tool: "get_user",
          },
        },
      }),
      {},
      { registry },
    );

    const patches = await invokeEffect(effects["api.fetchUser"], {
      into: "data.user",
      fail: "data.error",
    });

    expect(patches).toEqual([
      setPatch(semanticPathToPatchPath("data.error"), {
        $error: true,
        code: "MCP_TOOL_ERROR",
        message: "upstream rejected request",
      }),
      setPatch(semanticPathToPatchPath("$host.mcpErrors.api.fetchUser"), {
        $error: true,
        code: "MCP_TOOL_ERROR",
        message: "upstream rejected request",
      }),
    ]);
  });

  it("uses into when fail is absent and preserves fire-and-forget success", async () => {
    const registry = createRegistryWithClient({
      callTool: vi
        .fn()
        .mockResolvedValueOnce({
          content: [],
          structuredContent: { ok: true },
        } satisfies CallToolResult)
        .mockRejectedValueOnce(new McpClientError("MCP_SERVER_UNAVAILABLE", "server offline")),
      close: vi.fn(async () => undefined),
    });

    const effects = createMcpEffects(
      createManifest({
        bindings: {
          "api.ping": {
            server: "api",
            tool: "ping",
          },
        },
      }),
      {},
      { registry },
    );

    await expect(invokeEffect(effects["api.ping"], {})).resolves.toEqual([]);

    await expect(
      invokeEffect(effects["api.ping"], { into: "data.error" }),
    ).resolves.toEqual([
      setPatch(semanticPathToPatchPath("data.error"), {
        $error: true,
        code: "MCP_SERVER_UNAVAILABLE",
        message: "server offline",
      }),
      setPatch(semanticPathToPatchPath("$host.mcpErrors.api.ping"), {
        $error: true,
        code: "MCP_SERVER_UNAVAILABLE",
        message: "server offline",
      }),
    ]);
  });

  it("reuses lazy connections and retries after failures", async () => {
    const client: McpToolClient = {
      callTool: vi.fn(
        async (_tool: string, _args: Record<string, unknown>): Promise<CallToolResult> => ({
          content: [],
        }),
      ),
      close: vi.fn(async () => undefined),
    };
    const connect = vi
      .fn()
      .mockRejectedValueOnce(
        new McpClientError("MCP_SERVER_UNAVAILABLE", "connect failed"),
      )
      .mockResolvedValue(client);
    const registry = createClientRegistry({}, connect);

    await expect(registry.get("api", server)).rejects.toThrow("connect failed");
    await expect(registry.get("api", server)).resolves.toBe(client);
    await expect(
      Promise.all([registry.get("api", server), registry.get("api", server)]),
    ).resolves.toEqual([client, client]);

    expect(connect).toHaveBeenCalledTimes(2);
  });

  it("plugs into createManifesto and dispatches through the SDK runtime", async () => {
    const registry = createRegistryWithClient({
      callTool: vi.fn(
        async (_tool: string, _args: Record<string, unknown>): Promise<CallToolResult> => ({
          content: [],
          structuredContent: { value: "Ada" },
        }),
      ),
      close: vi.fn(async () => undefined),
    });

    const mel = `
domain Loader {
  state {
    userId: string = "user-1"
    userData: string | null = null
  }

  action load() {
    onceIntent {
      effect api.fetchUser({ id: userId, into: userData })
    }
  }
}
`;

    const runtime = createManifesto(
      mel,
      createMcpEffects(
        createManifest({
          bindings: {
            "api.fetchUser": {
              server: "api",
              tool: "get_user",
              resultPath: "value",
            },
          },
        }),
        {},
        { registry },
      ),
    ).activate();

    const snapshot = await runtime.dispatchAsync(runtime.createIntent(runtime.MEL.actions.load));

    expect(snapshot.data.userData).toBe("Ada");
  });

  it("uses process.env by default when env is omitted", () => {
    const effects = mcpEffects(createManifest());
    expect(effects).toEqual({});
  });
});
