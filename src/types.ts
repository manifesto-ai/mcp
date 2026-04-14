export type McpErrorCode =
  | "MCP_SERVER_UNAVAILABLE"
  | "MCP_CALL_FAILED"
  | "MCP_TOOL_ERROR";

export type McpAuth =
  | { readonly type: "none" }
  | { readonly type: "env"; readonly envKey: string };

export type EnvVarSpec = {
  readonly required: boolean;
  readonly description: string;
};

export type McpServerDef = {
  readonly url: string;
  readonly transport: "sse" | "http";
  readonly auth: McpAuth;
  readonly description?: string;
};

export type McpBinding = {
  readonly server: string;
  readonly tool: string;
  readonly paramsMap?: Record<string, string>;
  readonly resultPath?: string;
};

export type McpEffectManifest = {
  readonly bindings: Record<string, McpBinding>;
  readonly servers: Record<string, McpServerDef>;
  readonly env?: Record<string, EnvVarSpec>;
};

export type McpEnv = Readonly<Record<string, string | undefined>>;

export type McpErrorValue = {
  readonly $error: true;
  readonly code: McpErrorCode;
  readonly message: string;
};
