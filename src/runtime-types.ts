import type { Server as NodeHttpServer } from "node:http";

import type { LineageInstance } from "@manifesto-ai/lineage";
import type {
  ManifestoBaseInstance,
  ManifestoDomainShape,
} from "@manifesto-ai/sdk";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export type ManifestoMcpServerTransport = "stdio" | "http";

export type ManifestoMcpServerAuth =
  | { readonly type: "bearer"; readonly token: string }
  | { readonly type: "env"; readonly envKey: string }
  | { readonly type: "none"; readonly unsafeNoAuth: true };

export type ManifestoMcpServerOptions = {
  readonly transport?: ManifestoMcpServerTransport;
  readonly host?: string;
  readonly port?: number;
  readonly auth?: ManifestoMcpServerAuth;
};

export type ManifestoMcpRuntimeInstance =
  | ManifestoBaseInstance<ManifestoDomainShape>
  | LineageInstance<ManifestoDomainShape>;

export interface ManifestoMcpServerHandle {
  readonly transport: ManifestoMcpServerTransport;
  readonly server: McpServer;
  readonly httpServer?: NodeHttpServer;
  connectStdio(): Promise<void>;
  listen(): Promise<void>;
  close(): Promise<void>;
}
