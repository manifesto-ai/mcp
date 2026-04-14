import {
  getByPath,
  semanticPathToPatchPath,
  setPatch,
  type Patch,
} from "@manifesto-ai/core";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import type { McpErrorCode, McpErrorValue } from "./types.js";

const INTERNAL_PARAM_KEYS = new Set(["into", "pass", "fail"]);

type LooseRecord = Record<string, unknown>;

function isRecord(value: unknown): value is LooseRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeEffectParams(params: unknown): LooseRecord {
  if (!isRecord(params)) {
    return {};
  }

  return { ...params };
}

export function getTargetPath(
  params: LooseRecord,
  key: "into" | "fail",
): string | undefined {
  const value = params[key];

  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function mapToolArguments(
  params: LooseRecord,
  paramsMap?: Record<string, string>,
): LooseRecord {
  const mapped: LooseRecord = {};

  for (const [key, value] of Object.entries(params)) {
    if (!INTERNAL_PARAM_KEYS.has(key)) {
      mapped[key] = value;
    }
  }

  for (const [source, target] of Object.entries(paramsMap ?? {})) {
    if (INTERNAL_PARAM_KEYS.has(source) || !(source in params)) {
      continue;
    }

    delete mapped[source];
    mapped[target] = params[source];
  }

  return mapped;
}

export function createSuccessPatches(intoPath: string | undefined, value: unknown): readonly Patch[] {
  if (!intoPath) {
    return [];
  }

  return [setPatch(semanticPathToPatchPath(intoPath), value)];
}

export function createErrorPatches(
  effectType: string,
  intoPath: string | undefined,
  failPath: string | undefined,
  code: McpErrorCode,
  message: string,
): readonly Patch[] {
  const errorValue: McpErrorValue = {
    $error: true,
    code,
    message,
  };

  const patches: Patch[] = [];
  const targetPath = failPath ?? intoPath;

  if (targetPath) {
    patches.push(setPatch(semanticPathToPatchPath(targetPath), errorValue));
  }

  patches.push(
    setPatch(semanticPathToPatchPath(`$host.mcpErrors.${effectType}`), errorValue),
  );

  return patches;
}

function parseTextResult(text: string): unknown {
  const trimmed = text.trim();

  if (!trimmed) {
    return text;
  }

  try {
    return JSON.parse(trimmed);
  } catch {
    return text;
  }
}

function extractPrimaryPayload(result: CallToolResult): unknown {
  if (result.structuredContent !== undefined) {
    return result.structuredContent;
  }

  const textBlock = result.content.find((block) => block.type === "text");

  if (textBlock?.type === "text") {
    return parseTextResult(textBlock.text);
  }

  return result.content;
}

export function extractToolResultValue(
  result: CallToolResult,
  resultPath?: string,
): unknown {
  const payload = extractPrimaryPayload(result);
  return resultPath ? getByPath(payload, resultPath) : payload;
}

export function extractToolErrorMessage(result: CallToolResult): string {
  const textBlock = result.content.find((block) => block.type === "text");

  if (textBlock?.type === "text" && textBlock.text.trim().length > 0) {
    return textBlock.text;
  }

  const structuredMessage = isRecord(result.structuredContent)
    ? result.structuredContent.message
    : undefined;

  if (typeof structuredMessage === "string" && structuredMessage.trim().length > 0) {
    return structuredMessage;
  }

  return "MCP tool returned an error response.";
}
