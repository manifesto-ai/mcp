import type { LineageInstance } from "@manifesto-ai/lineage";
import type {
  ManifestoBaseInstance,
  ManifestoDomainShape,
} from "@manifesto-ai/sdk";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import type { ManifestoMcpRuntimeInstance } from "./runtime-types.js";

type ActionArgs = readonly unknown[] | Record<string, unknown> | undefined;
type JsonObject = Record<string, unknown>;

const ACTION_INPUT_SCHEMA = z.object({
  action: z.string().min(1),
  args: z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]).optional(),
});

const WORLD_ID_INPUT_SCHEMA = z.object({
  worldId: z.string().min(1),
});

const EMPTY_INPUT_SCHEMA = z.object({});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLineageInstance(
  instance: ManifestoMcpRuntimeInstance,
): instance is LineageInstance<ManifestoDomainShape> {
  return typeof (instance as Partial<LineageInstance<ManifestoDomainShape>>).commitAsync === "function";
}

function getActionRef(
  instance: ManifestoMcpRuntimeInstance,
  actionName: string,
): unknown {
  const actions = instance.MEL.actions as Record<string, unknown>;
  const actionRef = actions[actionName];

  if (!actionRef) {
    throw new Error(`Unknown action "${actionName}".`);
  }

  return actionRef;
}

function invokeBoundAction<T>(
  binder: (actionRef: unknown, ...args: unknown[]) => T,
  actionRef: unknown,
  args: ActionArgs,
): T {
  if (args === undefined) {
    return binder(actionRef);
  }

  if (Array.isArray(args)) {
    return binder(actionRef, ...args);
  }

  if (isRecord(args)) {
    return binder(actionRef, args);
  }

  throw new Error("Tool args must be an array or object when provided.");
}

function stringifyForText(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? "null";
  } catch {
    return String(value);
  }
}

function sanitizeJsonValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }

  if (typeof value === "bigint") {
    return value.toString();
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (Array.isArray(value)) {
    return value.map((item) => {
      const sanitized = sanitizeJsonValue(item, seen);
      return sanitized === undefined ? null : sanitized;
    });
  }

  if (typeof value === "object") {
    if (seen.has(value)) {
      return "[Circular]";
    }

    seen.add(value);

    const output: Record<string, unknown> = {};

    for (const [key, entry] of Object.entries(value)) {
      const sanitized = sanitizeJsonValue(entry, seen);

      if (sanitized !== undefined) {
        output[key] = sanitized;
      }
    }

    seen.delete(value);
    return output;
  }

  return undefined;
}

function toStructuredObject(value: unknown): JsonObject {
  const sanitized = sanitizeJsonValue(value);
  return isRecord(sanitized) ? sanitized : { value: sanitized ?? null };
}

function createSuccessResult(value: JsonObject): CallToolResult {
  const structuredContent = toStructuredObject(value);

  return {
    content: [
      {
        type: "text",
        text: stringifyForText(structuredContent),
      },
    ],
    structuredContent,
  };
}

function createErrorResult(error: unknown): CallToolResult {
  const message =
    error instanceof Error && error.message.trim().length > 0
      ? error.message
      : "Manifesto MCP tool failed.";

  return {
    content: [{ type: "text", text: message }],
    isError: true,
  };
}

async function runTool<T extends JsonObject>(
  operation: () => Promise<T> | T,
): Promise<CallToolResult> {
  try {
    return createSuccessResult(await operation());
  } catch (error) {
    return createErrorResult(error);
  }
}

export function registerRuntimeTools(
  server: McpServer,
  instance: ManifestoMcpRuntimeInstance,
): void {
  server.registerTool(
    "get_snapshot",
    {
      description: "Return the current projected Manifesto snapshot.",
      inputSchema: EMPTY_INPUT_SCHEMA,
    },
    async () =>
      runTool(() => ({
        snapshot: instance.getSnapshot(),
      })),
  );

  server.registerTool(
    "get_available_actions",
    {
      description: "Return the currently available action names.",
      inputSchema: EMPTY_INPUT_SCHEMA,
    },
    async () =>
      runTool(() => ({
        actions: Array.from(instance.getAvailableActions(), String),
      })),
  );

  server.registerTool(
    "get_schema_graph",
    {
      description: "Return the current schema graph in JSON-safe form.",
      inputSchema: EMPTY_INPUT_SCHEMA,
    },
    async () =>
      runTool(() => ({
        graph: instance.getSchemaGraph(),
      })),
  );

  server.registerTool(
    "simulate",
    {
      description: "Simulate an action against the current snapshot.",
      inputSchema: ACTION_INPUT_SCHEMA,
    },
    async ({ action, args }) =>
      runTool(() => {
        const actionRef = getActionRef(instance, action);
        return invokeBoundAction(
          instance.simulate as (actionRef: unknown, ...args: unknown[]) => unknown,
          actionRef,
          args,
        ) as JsonObject;
      }),
  );

  if (isLineageInstance(instance)) {
    server.registerTool(
      "commit",
      {
        description: "Commit an action on a lineage-enabled Manifesto runtime.",
        inputSchema: ACTION_INPUT_SCHEMA,
      },
      async ({ action, args }) =>
        runTool(async () => {
          const actionRef = getActionRef(instance, action);
          const intent = invokeBoundAction(
            instance.createIntent as (actionRef: unknown, ...args: unknown[]) => unknown,
            actionRef,
            args,
          );

          return {
            snapshot: await instance.commitAsync(intent as never),
          };
        }),
    );

    server.registerTool(
      "get_history",
      {
        description: "Return lineage history for the active Manifesto runtime.",
        inputSchema: EMPTY_INPUT_SCHEMA,
      },
      async () =>
        runTool(async () => ({
          lineage: await instance.getLineage(),
        })),
    );

    server.registerTool(
      "get_world_snapshot",
      {
        description: "Return the canonical snapshot for a lineage world.",
        inputSchema: WORLD_ID_INPUT_SCHEMA,
      },
      async ({ worldId }) =>
        runTool(async () => ({
          snapshot: await instance.getWorldSnapshot(worldId),
        })),
    );

    server.registerTool(
      "get_latest_head",
      {
        description: "Return the latest lineage head.",
        inputSchema: EMPTY_INPUT_SCHEMA,
      },
      async () =>
        runTool(async () => ({
          head: await instance.getLatestHead(),
        })),
    );

    server.registerTool(
      "restore",
      {
        description: "Restore the lineage runtime to a specific world.",
        inputSchema: WORLD_ID_INPUT_SCHEMA,
      },
      async ({ worldId }) =>
        runTool(async () => {
          await instance.restore(worldId);
          return { ok: true };
        }),
    );

    return;
  }

  server.registerTool(
    "dispatch",
    {
      description: "Dispatch an action on a base Manifesto runtime.",
      inputSchema: ACTION_INPUT_SCHEMA,
    },
    async ({ action, args }) =>
      runTool(async () => {
        const actionRef = getActionRef(instance, action);
        const intent = invokeBoundAction(
          instance.createIntent as (actionRef: unknown, ...args: unknown[]) => unknown,
          actionRef,
          args,
        );

        return {
          snapshot: await instance.dispatchAsync(intent as never),
        };
      }),
  );
}
