import type { AddressInfo } from "node:net";

import type { LineageInstance } from "@manifesto-ai/lineage";
import type {
  ManifestoBaseInstance,
  ManifestoDomainShape,
} from "@manifesto-ai/sdk";
import { Client } from "@modelcontextprotocol/sdk/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createManifestoMcpServer } from "./runtime.js";
import type { ManifestoMcpRuntimeInstance } from "./runtime-types.js";

type TestDomain = ManifestoDomainShape & {
  readonly actions: {
    readonly load: (...args: unknown[]) => unknown;
    readonly save: (...args: unknown[]) => unknown;
  };
  readonly state: {
    readonly value: string | null;
  };
  readonly computed: Record<string, unknown>;
};

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;

function unwrapToolResult(result: ToolResult) {
  if ("toolResult" in result) {
    throw new Error("Unexpected compatibility tool result.");
  }

  return result;
}

function createBaseInstance(): ManifestoBaseInstance<TestDomain> {
  const actions = {
    load: { name: "load" },
    save: { name: "save" },
  };

  return {
    createIntent: vi.fn((actionRef: { name: string }, ...args: unknown[]) => ({
      action: actionRef.name,
      args,
    })) as never,
    dispatchAsync: vi.fn(async (intent: { action: string; args: unknown[] }) => ({
      data: {
        value: `${intent.action}:${intent.args.length}`,
      },
    })) as never,
    dispatchAsyncWithReport: vi.fn(async (intent: { action: string; args: unknown[] }) => ({
      kind: "completed",
      intent,
      admission: {
        kind: "admitted",
        intent,
      },
      outcome: {
        changed: true,
      },
      diagnostics: {
        effects: [],
      },
    })) as never,
    subscribe: vi.fn() as never,
    on: vi.fn() as never,
    getSnapshot: vi.fn(() => ({
      data: { value: "projected" },
    })) as never,
    getCanonicalSnapshot: vi.fn(() => ({
      data: { value: "canonical" },
    })) as never,
    getAvailableActions: vi.fn(() => ["load", "save"]) as never,
    isIntentDispatchable: vi.fn(() => true) as never,
    getIntentBlockers: vi.fn(() => []) as never,
    explainIntent: vi.fn() as never,
    why: vi.fn() as never,
    whyNot: vi.fn() as never,
    getActionMetadata: vi.fn() as never,
    isActionAvailable: vi.fn(() => true) as never,
    getSchemaGraph: vi.fn(() => ({
      nodes: [{ id: "field:value" }],
      edges: [],
      traceUp: () => ({}),
      traceDown: () => ({}),
    })) as never,
    simulate: vi.fn((_actionRef: unknown, ...args: unknown[]) => ({
      snapshot: { data: { value: `simulated:${args.length}` } },
      changedPaths: ["value"],
      newAvailableActions: ["save"],
      requirements: [],
      status: "idle",
    })) as never,
    MEL: { actions } as never,
    schema: {} as never,
    dispose: vi.fn(),
  };
}

function createLineageInstance(): LineageInstance<TestDomain> {
  const base = createBaseInstance();

  return {
    ...base,
    commitAsync: vi.fn(async (intent: { action: string }) => ({
      data: {
        value: `committed:${intent.action}`,
      },
    })) as never,
    commitAsyncWithReport: vi.fn(async (intent: { action: string }) => ({
      kind: "completed",
      intent,
      admission: {
        kind: "admitted",
        intent,
      },
      outcome: {
        changed: true,
      },
      diagnostics: {
        effects: [],
      },
      resultWorld: "w1",
      branchId: "main",
      headAdvanced: true,
    })) as never,
    restore: vi.fn(async () => undefined),
    getWorld: vi.fn(async () => null),
    getWorldSnapshot: vi.fn(async (worldId: string) => ({
      data: { value: `world:${worldId}` },
    })) as never,
    getLineage: vi.fn(async () => ({
      heads: [],
      worlds: [],
    })) as never,
    getLatestHead: vi.fn(async () => ({
      worldId: "w1",
      branchId: "main",
    })) as never,
    getHeads: vi.fn(async () => []) as never,
    getBranches: vi.fn(async () => []) as never,
    getActiveBranch: vi.fn(async () => ({
      id: "main",
      name: "main",
    })) as never,
    switchActiveBranch: vi.fn(async () => ({
      branchId: "main",
      restoredWorldId: "w1",
    })) as never,
    createBranch: vi.fn(async () => "branch-1") as never,
  };
}

function asRuntimeInstance<T>(instance: T): ManifestoMcpRuntimeInstance {
  return instance as unknown as ManifestoMcpRuntimeInstance;
}

async function createConnectedClient(serverHandle: ReturnType<typeof createManifestoMcpServer>) {
  const client = new Client(
    { name: "test-client", version: "1.0.0" },
    { capabilities: {} },
  );
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await Promise.all([
    serverHandle.server.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  return client;
}

describe("createManifestoMcpServer", () => {
  afterEach(async () => {
    delete process.env.MANIFESTO_MCP_HTTP_TOKEN;
  });

  it("registers base runtime tools and dispatches actions", async () => {
    const handle = createManifestoMcpServer(asRuntimeInstance(createBaseInstance()));
    const client = await createConnectedClient(handle);

    const tools = await client.listTools();
    const toolNames = tools.tools.map((tool) => tool.name).sort();

    expect(toolNames).toEqual([
      "dispatch",
      "get_available_actions",
      "get_schema_graph",
      "get_snapshot",
      "simulate",
    ]);

    const dispatchResult = unwrapToolResult(
      await client.callTool(
        { name: "dispatch", arguments: { action: "load", args: ["x"] } },
        CallToolResultSchema,
      ),
    );

    expect(dispatchResult.isError).toBeUndefined();
    expect(dispatchResult.structuredContent).toEqual({
      snapshot: {
        data: { value: "load:1" },
      },
    });

    const snapshotResult = unwrapToolResult(
      await client.callTool({ name: "get_snapshot", arguments: {} }, CallToolResultSchema),
    );

    expect(snapshotResult.structuredContent).toEqual({
      snapshot: {
        data: { value: "projected" },
      },
    });

    await handle.close();
  });

  it("registers lineage runtime tools without dispatch", async () => {
    const lineage = createLineageInstance();
    const handle = createManifestoMcpServer(asRuntimeInstance(lineage));
    const client = await createConnectedClient(handle);

    const tools = await client.listTools();
    const toolNames = tools.tools.map((tool) => tool.name).sort();

    expect(toolNames).toEqual([
      "commit",
      "get_available_actions",
      "get_history",
      "get_latest_head",
      "get_schema_graph",
      "get_snapshot",
      "get_world_snapshot",
      "restore",
      "simulate",
    ]);

    const commitResult = unwrapToolResult(
      await client.callTool(
        { name: "commit", arguments: { action: "load" } },
        CallToolResultSchema,
      ),
    );

    expect(commitResult.structuredContent).toEqual({
      snapshot: {
        data: { value: "committed:load" },
      },
    });

    const historyResult = unwrapToolResult(
      await client.callTool({ name: "get_history", arguments: {} }, CallToolResultSchema),
    );
    expect(historyResult.structuredContent).toEqual({
      lineage: {
        heads: [],
        worlds: [],
      },
    });

    const worldSnapshotResult = unwrapToolResult(
      await client.callTool(
        { name: "get_world_snapshot", arguments: { worldId: "w1" } },
        CallToolResultSchema,
      ),
    );
    expect(worldSnapshotResult.structuredContent).toEqual({
      snapshot: {
        data: { value: "world:w1" },
      },
    });

    await handle.close();
  });

  it("returns MCP tool errors for unknown actions", async () => {
    const handle = createManifestoMcpServer(asRuntimeInstance(createBaseInstance()));
    const client = await createConnectedClient(handle);

    const result = unwrapToolResult(
      await client.callTool(
        { name: "dispatch", arguments: { action: "missing" } },
        CallToolResultSchema,
      ),
    );

    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({
      type: "text",
      text: 'Unknown action "missing".',
    });

    await handle.close();
  });

  it("requires auth for HTTP transport and supports bearer requests", async () => {
    const handle = createManifestoMcpServer(asRuntimeInstance(createBaseInstance()), {
      transport: "http",
      host: "127.0.0.1",
      port: 0,
      auth: { type: "bearer", token: "secret-token" },
    });

    await handle.listen();

    const address = handle.httpServer?.address() as AddressInfo;
    const url = new URL(`http://127.0.0.1:${address.port}/mcp`);

    const unauthorized = await fetch(url, {
      method: "GET",
      headers: { Accept: "text/event-stream" },
    });

    expect(unauthorized.status).toBe(401);

    const client = new Client(
      { name: "http-client", version: "1.0.0" },
      { capabilities: {} },
    );
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: {
          headers: {
            Authorization: "Bearer secret-token",
          },
        },
      }),
    );

    const result = unwrapToolResult(
      await client.callTool({ name: "get_snapshot", arguments: {} }, CallToolResultSchema),
    );

    expect(result.structuredContent).toEqual({
      snapshot: {
        data: { value: "projected" },
      },
    });

    await handle.close();
  });

  it("resolves env auth for HTTP and rejects missing env values", async () => {
    expect(() =>
      createManifestoMcpServer(asRuntimeInstance(createBaseInstance()), {
        transport: "http",
        auth: { type: "env", envKey: "MANIFESTO_MCP_HTTP_TOKEN" },
      }),
    ).toThrow('Missing required env var "MANIFESTO_MCP_HTTP_TOKEN" for HTTP MCP auth.');

    process.env.MANIFESTO_MCP_HTTP_TOKEN = "env-secret";

    const handle = createManifestoMcpServer(asRuntimeInstance(createBaseInstance()), {
      transport: "http",
      host: "127.0.0.1",
      port: 0,
      auth: { type: "env", envKey: "MANIFESTO_MCP_HTTP_TOKEN" },
    });

    await handle.listen();
    await handle.close();
  });

  it("rejects transport-specific lifecycle misuse", async () => {
    const stdioHandle = createManifestoMcpServer(asRuntimeInstance(createBaseInstance()));
    await expect(stdioHandle.listen()).rejects.toThrow(
      'listen() is only available when transport is "http".',
    );

    const httpHandle = createManifestoMcpServer(asRuntimeInstance(createBaseInstance()), {
      transport: "http",
      auth: { type: "none", unsafeNoAuth: true },
      host: "127.0.0.1",
      port: 0,
    });

    await expect(httpHandle.connectStdio()).rejects.toThrow(
      'connectStdio() is only available when transport is "stdio".',
    );

    await httpHandle.close();
  });
});
