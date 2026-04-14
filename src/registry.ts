import { posix as pathPosix } from "node:path";

import type { EnvVarSpec } from "./types.js";
import {
  validateEnvSpecsRecord,
  validateMcpEffectManifest,
  type ValidationIssue,
  type ValidationResult,
} from "./validate.js";

export const DOMAIN_FILE_ALLOW_LIST = [
  "domain.mel",
  "mcp-manifest.json",
  "README.md",
] as const;

export type DomainFileName = (typeof DOMAIN_FILE_ALLOW_LIST)[number];

export type RegistryFileType =
  | "registry:mel"
  | "registry:manifest"
  | "registry:readme";

export type RegistryFile = {
  readonly path: string;
  readonly type: RegistryFileType;
  readonly content: string;
};

export type RegistryItem = {
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly schemaHash: string;
  readonly files: readonly RegistryFile[];
  readonly env?: Record<string, EnvVarSpec>;
  readonly peers: Record<string, string>;
};

export type RegistryIndexItem = {
  readonly name: string;
  readonly version: string;
  readonly description: string;
};

export type RegistryIndex = {
  readonly name: string;
  readonly items: readonly RegistryIndexItem[];
};

export type RegistryPeerPartition = {
  readonly autoInstall: Record<string, string>;
  readonly manualInstall: Record<string, string>;
};

const DOMAIN_FILE_SET = new Set<string>(DOMAIN_FILE_ALLOW_LIST);
const REGISTRY_FILE_TYPE_SET = new Set<RegistryFileType>([
  "registry:mel",
  "registry:manifest",
  "registry:readme",
]);
const EXPECTED_TYPE_BY_PATH: Record<DomainFileName, RegistryFileType> = {
  "domain.mel": "registry:mel",
  "mcp-manifest.json": "registry:manifest",
  "README.md": "registry:readme",
};

type LooseRecord = Record<string, unknown>;

function isRecord(value: unknown): value is LooseRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function issue(path: string, message: string, ruleId?: string): ValidationIssue {
  return {
    path,
    message,
    ruleId,
  };
}

function prefixIssues(prefix: string, issues: readonly ValidationIssue[]): ValidationIssue[] {
  return issues.map((entry) => ({
    ...entry,
    path: `${prefix}.${entry.path}`,
  }));
}

export function normalizeRegistryFilePath(filePath: string): string | null {
  const trimmedPath = filePath.trim();

  if (!trimmedPath) {
    return null;
  }

  const unixPath = trimmedPath.replaceAll("\\", "/");

  if (unixPath.startsWith("/") || /^[A-Za-z]:\//.test(unixPath)) {
    return null;
  }

  const normalizedPath = pathPosix.normalize(unixPath);

  if (
    normalizedPath === "." ||
    normalizedPath === ".." ||
    normalizedPath.startsWith("../") ||
    normalizedPath.includes("/../")
  ) {
    return null;
  }

  return normalizedPath;
}

export function validateDomainFiles(
  paths: Iterable<string>,
): ValidationResult<readonly DomainFileName[]> {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const seen = new Set<DomainFileName>();

  for (const rawPath of paths) {
    const normalizedPath = normalizeRegistryFilePath(rawPath);

    if (!normalizedPath) {
      errors.push(
        issue(
          "files",
          `Domain file path "${rawPath}" must be a normalized relative path.`,
          "REG-2",
        ),
      );
      continue;
    }

    if (!DOMAIN_FILE_SET.has(normalizedPath)) {
      errors.push(
        issue(
          "files",
          `Domain file "${normalizedPath}" is not allowed. Only domain.mel, mcp-manifest.json, README.md are supported.`,
          "DOM-5",
        ),
      );
      continue;
    }

    const fileName = normalizedPath as DomainFileName;

    if (seen.has(fileName)) {
      errors.push(issue("files", `Domain file "${fileName}" must not appear more than once.`));
      continue;
    }

    seen.add(fileName);
  }

  if (!seen.has("domain.mel")) {
    errors.push(issue("files", 'Domain content must include "domain.mel".', "DOM-1"));
  }

  const value = Array.from(seen.values());

  return {
    ok: errors.length === 0,
    value: errors.length === 0 ? value : undefined,
    errors,
    warnings,
  };
}

export function partitionRegistryPeers(peers: Record<string, string>): RegistryPeerPartition {
  const autoInstall: Record<string, string> = {};
  const manualInstall: Record<string, string> = {};

  for (const [name, versionRange] of Object.entries(peers)) {
    if (name.startsWith("@manifesto-ai/")) {
      autoInstall[name] = versionRange;
    } else {
      manualInstall[name] = versionRange;
    }
  }

  return {
    autoInstall,
    manualInstall,
  };
}

export function validateRegistryItem(item: unknown): ValidationResult<RegistryItem> {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  if (!isRecord(item)) {
    return {
      ok: false,
      errors: [issue("$", "Registry item must be an object.")],
      warnings,
    };
  }

  if (!isNonEmptyString(item.name)) {
    errors.push(issue("name", "name must be a non-empty string."));
  }

  if (!isNonEmptyString(item.version)) {
    errors.push(issue("version", "version must be a non-empty string."));
  }

  if (!isNonEmptyString(item.description)) {
    errors.push(issue("description", "description must be a non-empty string."));
  }

  if (!isNonEmptyString(item.schemaHash)) {
    errors.push(issue("schemaHash", "schemaHash must be a non-empty string."));
  }

  const envResult = validateEnvSpecsRecord(item.env, "env");
  errors.push(...envResult.errors);

  let peers: Record<string, string> | undefined;
  if (!isRecord(item.peers)) {
    errors.push(issue("peers", "peers must be an object."));
  } else {
    peers = {};

    for (const [peerName, peerRange] of Object.entries(item.peers)) {
      if (!isNonEmptyString(peerName)) {
        errors.push(issue(`peers.${peerName}`, "Peer package names must be non-empty strings."));
      }

      if (!isNonEmptyString(peerRange)) {
        errors.push(
          issue(`peers.${peerName}`, `peers.${peerName} must be a non-empty string version range.`),
        );
        continue;
      }

      peers[peerName] = peerRange;
    }
  }

  if (!Array.isArray(item.files)) {
    errors.push(issue("files", "files must be an array."));
    return {
      ok: false,
      errors,
      warnings,
    };
  }

  const normalizedFiles: RegistryFile[] = [];
  const normalizedPaths: string[] = [];
  const seenPaths = new Set<string>();

  for (const [index, fileValue] of item.files.entries()) {
    const filePathPrefix = `files[${index}]`;

    if (!isRecord(fileValue)) {
      errors.push(issue(filePathPrefix, `${filePathPrefix} must be an object.`));
      continue;
    }

    if (!isNonEmptyString(fileValue.path)) {
      errors.push(issue(`${filePathPrefix}.path`, `${filePathPrefix}.path must be a non-empty string.`));
    }

    const normalizedPath = isNonEmptyString(fileValue.path)
      ? normalizeRegistryFilePath(fileValue.path)
      : null;

    if (isNonEmptyString(fileValue.path) && !normalizedPath) {
      errors.push(
        issue(
          `${filePathPrefix}.path`,
          `${filePathPrefix}.path must be a normalized relative path.`,
          "REG-2",
        ),
      );
    }

    if (normalizedPath && !DOMAIN_FILE_SET.has(normalizedPath)) {
      errors.push(
        issue(
          `${filePathPrefix}.path`,
          `Registry item contains unsupported file "${normalizedPath}".`,
          "REG-3",
        ),
      );
    }

    if (normalizedPath && seenPaths.has(normalizedPath)) {
      errors.push(issue(`${filePathPrefix}.path`, `Duplicate registry file path "${normalizedPath}".`));
    }

    if (normalizedPath) {
      seenPaths.add(normalizedPath);
      normalizedPaths.push(normalizedPath);
    }

    if (!isNonEmptyString(fileValue.type) || !REGISTRY_FILE_TYPE_SET.has(fileValue.type as RegistryFileType)) {
      errors.push(
        issue(
          `${filePathPrefix}.type`,
          `${filePathPrefix}.type must be one of registry:mel, registry:manifest, registry:readme.`,
        ),
      );
    }

    if (normalizedPath && isNonEmptyString(fileValue.type)) {
      const expectedType = EXPECTED_TYPE_BY_PATH[normalizedPath as DomainFileName];
      if (expectedType && fileValue.type !== expectedType) {
        errors.push(
          issue(
            `${filePathPrefix}.type`,
            `Registry file "${normalizedPath}" must use type "${expectedType}".`,
          ),
        );
      }
    }

    if (typeof fileValue.content !== "string") {
      errors.push(issue(`${filePathPrefix}.content`, `${filePathPrefix}.content must be a string.`));
    }

    const fileHasErrors = errors.some((entry) => entry.path.startsWith(filePathPrefix));

    if (!fileHasErrors && normalizedPath) {
      normalizedFiles.push({
        path: normalizedPath,
        type: fileValue.type as RegistryFileType,
        content: fileValue.content as string,
      });
    }
  }

  const domainFilesResult = validateDomainFiles(normalizedPaths);
  errors.push(...domainFilesResult.errors);

  const melFileCount = item.files.filter(
    (fileValue) => isRecord(fileValue) && fileValue.type === "registry:mel",
  ).length;
  if (melFileCount !== 1) {
    errors.push(
      issue(
        "files",
        `Registry item must contain exactly one registry:mel file, found ${melFileCount}.`,
        "REG-1",
      ),
    );
  }

  const manifestFile = normalizedFiles.find((file) => file.path === "mcp-manifest.json");
  if (manifestFile) {
    try {
      const parsedManifest = JSON.parse(manifestFile.content) as unknown;
      const manifestResult = validateMcpEffectManifest(parsedManifest, { mode: "published" });

      errors.push(...prefixIssues(manifestFile.path, manifestResult.errors));
      warnings.push(...prefixIssues(manifestFile.path, manifestResult.warnings));
    } catch {
      errors.push(
        issue(
          `files[${normalizedFiles.indexOf(manifestFile)}].content`,
          "mcp-manifest.json must contain valid JSON.",
        ),
      );
    }
  }

  return {
    ok: errors.length === 0,
    value:
      errors.length === 0 && peers
        ? {
            name: item.name as string,
            version: item.version as string,
            description: item.description as string,
            schemaHash: item.schemaHash as string,
            files: normalizedFiles,
            env:
              envResult.value && Object.keys(envResult.value).length > 0 ? envResult.value : undefined,
            peers,
          }
        : undefined,
    errors,
    warnings,
  };
}

export function validateRegistryIndex(index: unknown): ValidationResult<RegistryIndex> {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  if (!isRecord(index)) {
    return {
      ok: false,
      errors: [issue("$", "Registry index must be an object.")],
      warnings,
    };
  }

  if (!isNonEmptyString(index.name)) {
    errors.push(issue("name", "name must be a non-empty string."));
  }

  if (!Array.isArray(index.items)) {
    errors.push(issue("items", "items must be an array."));
    return {
      ok: false,
      errors,
      warnings,
    };
  }

  const items: RegistryIndexItem[] = [];

  for (const [itemIndex, itemValue] of index.items.entries()) {
    const itemPath = `items[${itemIndex}]`;

    if (!isRecord(itemValue)) {
      errors.push(issue(itemPath, `${itemPath} must be an object.`));
      continue;
    }

    if (!isNonEmptyString(itemValue.name)) {
      errors.push(issue(`${itemPath}.name`, `${itemPath}.name must be a non-empty string.`));
    }

    if (!isNonEmptyString(itemValue.version)) {
      errors.push(issue(`${itemPath}.version`, `${itemPath}.version must be a non-empty string.`));
    }

    if (!isNonEmptyString(itemValue.description)) {
      errors.push(
        issue(`${itemPath}.description`, `${itemPath}.description must be a non-empty string.`),
      );
    }

    const itemHasErrors = errors.some((entry) => entry.path.startsWith(itemPath));
    if (!itemHasErrors) {
      items.push({
        name: itemValue.name as string,
        version: itemValue.version as string,
        description: itemValue.description as string,
      });
    }
  }

  return {
    ok: errors.length === 0,
    value:
      errors.length === 0
        ? {
            name: index.name as string,
            items,
          }
        : undefined,
    errors,
    warnings,
  };
}
