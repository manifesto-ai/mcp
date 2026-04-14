import type { EffectHandler } from "@manifesto-ai/sdk";

import { isBuiltinEffectType } from "./builtins.js";
import {
  McpClientError,
  createClientRegistry,
  type McpClientRegistry,
} from "./client.js";
import {
  createErrorPatches,
  createSuccessPatches,
  extractToolErrorMessage,
  extractToolResultValue,
  getTargetPath,
  mapToolArguments,
  normalizeEffectParams,
} from "./patches.js";
import type { McpEffectManifest, McpEnv } from "./types.js";
import {
  getBindingsRecord,
  getServersRecord,
  hasRecordBindings,
  hasRecordServers,
  validateBinding,
} from "./validate.js";

type Warn = (message: string) => void;

type CreateMcpEffectsOptions = {
  readonly registry?: McpClientRegistry;
  readonly warn?: Warn;
};

function defaultWarn(message: string): void {
  console.warn(message);
}

function formatValidationError(effectType: string, errors: readonly string[]): string {
  return `Invalid MCP binding for "${effectType}": ${errors.join(" ")}`;
}

export function createMcpEffects(
  manifest: McpEffectManifest,
  env: McpEnv = process.env,
  options: CreateMcpEffectsOptions = {},
): Record<string, EffectHandler> {
  const warn = options.warn ?? defaultWarn;
  const effects: Record<string, EffectHandler> = {};
  const bindings = getBindingsRecord(manifest);
  const servers = getServersRecord(manifest);
  const registry = options.registry ?? createClientRegistry(env);

  if (!hasRecordBindings(manifest)) {
    warn("MCP manifest bindings must be an object. No MCP effects were created.");
    return effects;
  }

  if (!hasRecordServers(manifest)) {
    warn("MCP manifest servers must be an object. MCP effects may fail at runtime.");
  }

  for (const [effectType, bindingValue] of Object.entries(bindings)) {
    if (isBuiltinEffectType(effectType)) {
      warn(`Skipping built-in effect binding "${effectType}".`);
      continue;
    }

    const validated = validateBinding(effectType, bindingValue, servers);

    effects[effectType] = async (params) => {
      const normalizedParams = normalizeEffectParams(params);
      const intoPath = getTargetPath(normalizedParams, "into");
      const failPath = getTargetPath(normalizedParams, "fail");

      if (!validated.ok) {
        return createErrorPatches(
          effectType,
          intoPath,
          failPath,
          "MCP_CALL_FAILED",
          formatValidationError(effectType, validated.errors),
        );
      }

      try {
        const toolClient = await registry.get(validated.binding.server, validated.server);
        const toolArgs = mapToolArguments(normalizedParams, validated.binding.paramsMap);
        const result = await toolClient.callTool(validated.binding.tool, toolArgs);

        if (result.isError) {
          return createErrorPatches(
            effectType,
            intoPath,
            failPath,
            "MCP_TOOL_ERROR",
            extractToolErrorMessage(result),
          );
        }

        return createSuccessPatches(
          intoPath,
          extractToolResultValue(result, validated.binding.resultPath),
        );
      } catch (error) {
        const code = error instanceof McpClientError ? error.code : "MCP_CALL_FAILED";
        const message =
          error instanceof Error && error.message.trim().length > 0
            ? error.message
            : `MCP effect "${effectType}" failed.`;

        return createErrorPatches(effectType, intoPath, failPath, code, message);
      }
    };
  }

  return effects;
}

export function mcpEffects(
  manifest: McpEffectManifest,
  env: McpEnv = process.env,
): Record<string, EffectHandler> {
  return createMcpEffects(manifest, env);
}
