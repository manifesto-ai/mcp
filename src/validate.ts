import type {
  EnvVarSpec,
  McpBinding,
  McpEffectManifest,
  McpServerDef,
} from "./types.js";
import { isBuiltinEffectType } from "./builtins.js";

export type ValidatedBinding =
  | {
      readonly ok: true;
      readonly binding: McpBinding;
      readonly server: McpServerDef;
    }
  | {
      readonly ok: false;
      readonly errors: readonly string[];
    };

type LooseRecord = Record<string, unknown>;

export type ValidationIssue = {
  readonly path: string;
  readonly message: string;
  readonly ruleId?: string;
};

export type ValidationResult<T> = {
  readonly ok: boolean;
  readonly value?: T;
  readonly errors: readonly ValidationIssue[];
  readonly warnings: readonly ValidationIssue[];
};

export type ManifestValidationMode = "runtime" | "published";

export type ManifestValidationOptions = {
  readonly mode?: ManifestValidationMode;
};

export type BindingCoverage = {
  readonly declared: readonly string[];
  readonly matched: readonly string[];
  readonly missing: readonly string[];
  readonly builtins: readonly string[];
};

function isRecord(value: unknown): value is LooseRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

function issue(path: string, message: string, ruleId?: string): ValidationIssue {
  return {
    path,
    message,
    ruleId,
  };
}

function normalizeParamsMap(value: unknown, errors: string[]): Record<string, string> | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!isRecord(value)) {
    errors.push("paramsMap must be an object.");
    return undefined;
  }

  const paramsMap: Record<string, string> = {};

  for (const [source, target] of Object.entries(value)) {
    if (!isNonEmptyString(target)) {
      errors.push(`paramsMap.${source} must be a non-empty string.`);
      continue;
    }

    paramsMap[source] = target;
  }

  return paramsMap;
}

function normalizeServer(serverName: string, value: unknown, errors: string[]): McpServerDef | undefined {
  if (!isRecord(value)) {
    errors.push(`servers.${serverName} must be an object.`);
    return undefined;
  }

  const { url, transport, auth, description } = value;

  if (!isNonEmptyString(url)) {
    errors.push(`servers.${serverName}.url must be a non-empty string.`);
  }

  if (transport !== "http" && transport !== "sse") {
    errors.push(`servers.${serverName}.transport must be "http" or "sse".`);
  }

  if (!isRecord(auth)) {
    errors.push(`servers.${serverName}.auth must be an object.`);
  } else if (auth.type === "none") {
    return {
      url: isNonEmptyString(url) ? url : "",
      transport: transport === "http" || transport === "sse" ? transport : "http",
      auth: { type: "none" },
      description: typeof description === "string" ? description : undefined,
    };
  } else if (auth.type === "env") {
    if (!isNonEmptyString(auth.envKey)) {
      errors.push(`servers.${serverName}.auth.envKey must be a non-empty string.`);
    }

    return {
      url: isNonEmptyString(url) ? url : "",
      transport: transport === "http" || transport === "sse" ? transport : "http",
      auth: { type: "env", envKey: isNonEmptyString(auth.envKey) ? auth.envKey : "" },
      description: typeof description === "string" ? description : undefined,
    };
  } else {
    errors.push(`servers.${serverName}.auth.type must be "none" or "env".`);
  }

  return undefined;
}

export function validateBinding(
  effectType: string,
  bindingValue: unknown,
  serversValue: unknown,
): ValidatedBinding {
  const errors: string[] = [];

  if (isBuiltinEffectType(effectType)) {
    return {
      ok: false,
      errors: [`${effectType} is a built-in effect type and cannot be bound to MCP.`],
    };
  }

  if (!isRecord(bindingValue)) {
    return {
      ok: false,
      errors: ["Binding must be an object."],
    };
  }

  if (!isRecord(serversValue)) {
    return {
      ok: false,
      errors: ["Manifest servers must be an object."],
    };
  }

  if (!isNonEmptyString(bindingValue.server)) {
    errors.push("binding.server must be a non-empty string.");
  }

  if (!isNonEmptyString(bindingValue.tool)) {
    errors.push("binding.tool must be a non-empty string.");
  }

  if (bindingValue.resultPath !== undefined && !isNonEmptyString(bindingValue.resultPath)) {
    errors.push("binding.resultPath must be a non-empty string when defined.");
  }

  const paramsMap = normalizeParamsMap(bindingValue.paramsMap, errors);
  const serverName = isNonEmptyString(bindingValue.server) ? bindingValue.server : "";
  const serverValue = serverName ? serversValue[serverName] : undefined;

  if (serverName && serverValue === undefined) {
    errors.push(`binding.server "${serverName}" is not defined in manifest.servers.`);
  }

  const server =
    serverName && serverValue !== undefined
      ? normalizeServer(serverName, serverValue, errors)
      : undefined;

  if (errors.length > 0 || server === undefined) {
    return {
      ok: false,
      errors,
    };
  }

  return {
    ok: true,
    binding: {
      server: serverName,
      tool: bindingValue.tool as string,
      paramsMap,
      resultPath: bindingValue.resultPath as string | undefined,
    },
    server,
  };
}

export function getBindingsRecord(manifest: unknown): Record<string, unknown> {
  if (!isRecord(manifest) || !isRecord(manifest.bindings)) {
    return {};
  }

  return manifest.bindings;
}

export function getServersRecord(manifest: unknown): Record<string, unknown> {
  if (!isRecord(manifest) || !isRecord(manifest.servers)) {
    return {};
  }

  return manifest.servers;
}

export function hasRecordBindings(manifest: unknown): boolean {
  return isRecord(manifest) && isRecord(manifest.bindings);
}

export function hasRecordServers(manifest: unknown): boolean {
  return isRecord(manifest) && isRecord(manifest.servers);
}

export function validateEnvSpecsRecord(
  envValue: unknown,
  pathPrefix = "env",
): ValidationResult<Record<string, EnvVarSpec>> {
  const errors: ValidationIssue[] = [];

  if (envValue === undefined) {
    return {
      ok: true,
      value: {},
      errors,
      warnings: [],
    };
  }

  if (!isRecord(envValue)) {
    return {
      ok: false,
      errors: [issue(pathPrefix, `${pathPrefix} must be an object.`)],
      warnings: [],
    };
  }

  const specs: Record<string, EnvVarSpec> = {};

  for (const [envKey, specValue] of Object.entries(envValue)) {
    const specPath = `${pathPrefix}.${envKey}`;

    if (!isRecord(specValue)) {
      errors.push(issue(specPath, `${specPath} must be an object.`));
      continue;
    }

    if (!isBoolean(specValue.required)) {
      errors.push(issue(`${specPath}.required`, `${specPath}.required must be a boolean.`));
    }

    if (!isNonEmptyString(specValue.description)) {
      errors.push(
        issue(
          `${specPath}.description`,
          `${specPath}.description must be a non-empty string.`,
        ),
      );
    }

    const specHasErrors = errors.some((entry) => entry.path.startsWith(specPath));

    if (!specHasErrors) {
      specs[envKey] = {
        required: specValue.required as boolean,
        description: specValue.description as string,
      };
    }
  }

  return {
    ok: errors.length === 0,
    value: errors.length === 0 ? specs : undefined,
    errors,
    warnings: [],
  };
}

export function validateMcpEffectManifest(
  manifest: unknown,
  options: ManifestValidationOptions = {},
): ValidationResult<McpEffectManifest> {
  const mode = options.mode ?? "runtime";
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  if (!isRecord(manifest)) {
    return {
      ok: false,
      errors: [issue("$", "MCP manifest must be an object.")],
      warnings,
    };
  }

  if (!isRecord(manifest.bindings)) {
    errors.push(issue("bindings", "bindings must be an object."));
  }

  if (!isRecord(manifest.servers)) {
    errors.push(issue("servers", "servers must be an object."));
  }

  const envResult = validateEnvSpecsRecord(manifest.env, "env");
  errors.push(...envResult.errors);
  warnings.push(...envResult.warnings);

  const normalizedServers: Record<string, McpServerDef> = {};
  const validServerKeys = new Set<string>();
  const allServerKeys = new Set<string>();

  if (isRecord(manifest.servers)) {
    for (const [serverName, serverValue] of Object.entries(manifest.servers)) {
      allServerKeys.add(serverName);

      if (!isRecord(serverValue)) {
        errors.push(issue(`servers.${serverName}`, `servers.${serverName} must be an object.`));
        continue;
      }

      if (!isNonEmptyString(serverValue.url)) {
        errors.push(
          issue(`servers.${serverName}.url`, `servers.${serverName}.url must be a non-empty string.`),
        );
      }

      if (serverValue.transport !== "http" && serverValue.transport !== "sse") {
        const ruleId = serverValue.transport === "stdio" && mode === "published" ? "MAN-4" : undefined;
        const message =
          serverValue.transport === "stdio" && mode === "published"
            ? "Published manifests must not use stdio transport."
            : `servers.${serverName}.transport must be "http" or "sse".`;
        errors.push(issue(`servers.${serverName}.transport`, message, ruleId));
      }

      if (typeof serverValue.description !== "undefined" && typeof serverValue.description !== "string") {
        errors.push(
          issue(
            `servers.${serverName}.description`,
            `servers.${serverName}.description must be a string when defined.`,
          ),
        );
      }

      if (!isRecord(serverValue.auth)) {
        errors.push(issue(`servers.${serverName}.auth`, `servers.${serverName}.auth must be an object.`));
        continue;
      }

      if (serverValue.auth.type === "none") {
        if (
          isNonEmptyString(serverValue.url) &&
          (serverValue.transport === "http" || serverValue.transport === "sse")
        ) {
          normalizedServers[serverName] = {
            url: serverValue.url,
            transport: serverValue.transport,
            auth: { type: "none" },
            description: typeof serverValue.description === "string" ? serverValue.description : undefined,
          };
          validServerKeys.add(serverName);
        }

        continue;
      }

      if (serverValue.auth.type === "env") {
        if (!isNonEmptyString(serverValue.auth.envKey)) {
          errors.push(
            issue(
              `servers.${serverName}.auth.envKey`,
              `servers.${serverName}.auth.envKey must be a non-empty string.`,
            ),
          );
          continue;
        }

        if (
          isNonEmptyString(serverValue.url) &&
          (serverValue.transport === "http" || serverValue.transport === "sse")
        ) {
          normalizedServers[serverName] = {
            url: serverValue.url,
            transport: serverValue.transport,
            auth: { type: "env", envKey: serverValue.auth.envKey },
            description: typeof serverValue.description === "string" ? serverValue.description : undefined,
          };
          validServerKeys.add(serverName);
        }

        continue;
      }

      if (
        (serverValue.auth.type === "bearer" || serverValue.auth.type === "token") &&
        mode === "published"
      ) {
        errors.push(
          issue(
            `servers.${serverName}.auth`,
            "Published manifests must not include literal auth tokens. Use auth.type=\"env\" instead.",
            "MAN-5",
          ),
        );
      } else {
        errors.push(
          issue(
            `servers.${serverName}.auth.type`,
            `servers.${serverName}.auth.type must be "none" or "env".`,
          ),
        );
      }
    }
  }

  const normalizedBindings: Record<string, McpBinding> = {};

  if (isRecord(manifest.bindings)) {
    for (const [effectType, bindingValue] of Object.entries(manifest.bindings)) {
      const bindingPath = `bindings.${effectType}`;

      if (isBuiltinEffectType(effectType)) {
        errors.push(
          issue(
            bindingPath,
            `${effectType} is a built-in effect type and cannot be bound to MCP.`,
            "MAN-3",
          ),
        );
        continue;
      }

      if (!isRecord(bindingValue)) {
        errors.push(issue(bindingPath, `${bindingPath} must be an object.`));
        continue;
      }

      if (!isNonEmptyString(bindingValue.server)) {
        errors.push(issue(`${bindingPath}.server`, `${bindingPath}.server must be a non-empty string.`, "MAN-1"));
      }

      if (!isNonEmptyString(bindingValue.tool)) {
        errors.push(issue(`${bindingPath}.tool`, `${bindingPath}.tool must be a non-empty string.`, "MAN-2"));
      }

      if (bindingValue.resultPath !== undefined && !isNonEmptyString(bindingValue.resultPath)) {
        errors.push(
          issue(
            `${bindingPath}.resultPath`,
            `${bindingPath}.resultPath must be a non-empty string when defined.`,
          ),
        );
      }

      if (bindingValue.paramsMap !== undefined && !isRecord(bindingValue.paramsMap)) {
        errors.push(
          issue(`${bindingPath}.paramsMap`, `${bindingPath}.paramsMap must be an object when defined.`),
        );
      }

      const normalizedParamsMap: Record<string, string> = {};
      if (isRecord(bindingValue.paramsMap)) {
        for (const [sourceKey, targetKey] of Object.entries(bindingValue.paramsMap)) {
          if (!isNonEmptyString(targetKey)) {
            errors.push(
              issue(
                `${bindingPath}.paramsMap.${sourceKey}`,
                `${bindingPath}.paramsMap.${sourceKey} must be a non-empty string.`,
              ),
            );
            continue;
          }

          normalizedParamsMap[sourceKey] = targetKey;
        }
      }

      if (isNonEmptyString(bindingValue.server) && !allServerKeys.has(bindingValue.server)) {
        errors.push(
          issue(
            `${bindingPath}.server`,
            `binding.server "${bindingValue.server}" is not defined in manifest.servers.`,
            "MAN-1",
          ),
        );
      }

      if (isNonEmptyString(bindingValue.server) && allServerKeys.has(bindingValue.server) && !validServerKeys.has(bindingValue.server)) {
        errors.push(
          issue(
            `${bindingPath}.server`,
            `binding.server "${bindingValue.server}" references an invalid server definition.`,
          ),
        );
      }

      const bindingHasErrors = errors.some((entry) => entry.path.startsWith(bindingPath));

      if (!bindingHasErrors) {
        const serverKey = bindingValue.server as string;
        const toolName = bindingValue.tool as string;
        const resultPath =
          typeof bindingValue.resultPath === "string" ? bindingValue.resultPath : undefined;

        normalizedBindings[effectType] = {
          server: serverKey,
          tool: toolName,
          paramsMap:
            Object.keys(normalizedParamsMap).length > 0 ? normalizedParamsMap : undefined,
          resultPath,
        };
      }
    }
  }

  return {
    ok: errors.length === 0,
    value:
      errors.length === 0
        ? {
            bindings: normalizedBindings,
            servers: normalizedServers,
            env:
              envResult.value && Object.keys(envResult.value).length > 0 ? envResult.value : undefined,
          }
        : undefined,
    errors,
    warnings,
  };
}

export function getManifestBindingCoverage(
  effectTypes: Iterable<string>,
  manifest: Pick<McpEffectManifest, "bindings"> | unknown,
): BindingCoverage {
  const declared = Array.from(new Set(Array.from(effectTypes, String)));
  const bindings = getBindingsRecord(manifest);
  const matched: string[] = [];
  const missing: string[] = [];
  const builtins: string[] = [];

  for (const effectType of declared) {
    if (isBuiltinEffectType(effectType)) {
      builtins.push(effectType);
      continue;
    }

    if (Object.prototype.hasOwnProperty.call(bindings, effectType)) {
      matched.push(effectType);
    } else {
      missing.push(effectType);
    }
  }

  return {
    declared,
    matched,
    missing,
    builtins,
  };
}
