# Manifesto MCP Specification v1.0.0

> **Status:** Normative (Living Document)
> **Package:** `@manifesto-ai/mcp`
> **Compatible with:** SDK SPEC v3.6.0, Host Contract v4.0.0, Core SPEC v4.2.0, Lineage SPEC v3.0.0, Compiler SPEC v1.0.0
> **Authors:** 정성우
> **License:** MIT

---

## 1. Purpose

`@manifesto-ai/mcp` provides one function: **`mcpEffects(manifest)`** — it reads an MCP manifest and returns `Record<string, EffectHandler>` that plugs directly into `createManifesto(schema, effects)`.

```typescript
import { createManifesto } from "@manifesto-ai/sdk";
import { mcpEffects } from "@manifesto-ai/mcp";
import { readFileSync } from "node:fs";

const mel = readFileSync("./manifesto/domains/trading-agent/domain.mel", "utf-8");
const manifest = JSON.parse(readFileSync("./manifesto/domains/trading-agent/mcp-manifest.json", "utf-8"));

const agent = createManifesto(mel, mcpEffects(manifest)).activate();
```

No decorator. No adapter class. No preflight ceremony. No compiled schema.json. MEL source is the only artifact. SDK compiles it at runtime.

---

## 2. Normative Language

Key words "MUST", "MUST NOT", "SHOULD", "MAY" per [RFC 2119](https://datatracker.ietf.org/doc/html/rfc2119).

---

## 3. `mcpEffects()`

### 3.1 Signature

```typescript
function mcpEffects(
  manifest: McpEffectManifest,
  env?: Record<string, string>,
): Record<string, EffectHandler>;
```

When `env` is omitted, `process.env` is used.

For each entry in `manifest.bindings`, `mcpEffects()` creates one `EffectHandler` keyed by the MEL effect type name. Built-in effect types (`array.*`, `record.*`, `system.*`) are skipped with a warning.

The returned record is passed as the second argument to `createManifesto()`. That is the entire integration surface.

### 3.2 Lazy Connection

MCP servers are NOT connected at `mcpEffects()` call time. Connection is established on the first invocation of each handler:

- `mcpEffects()` is synchronous and cheap
- `createManifesto(mel, mcpEffects(manifest)).activate()` is synchronous
- Connection errors surface as error patches on the first effect

### 3.3 Rules

| Rule ID | Level | Description |
|---------|-------|-------------|
| MCP-1 | MUST | `mcpEffects()` returns `Record<string, EffectHandler>` conforming to Host SPEC §7 |
| MCP-2 | MUST NOT | `mcpEffects()` connect to MCP servers at call time |
| MCP-3 | MUST NOT | `mcpEffects()` override built-in effect types |
| MCP-4 | MUST | Each handler establishes connection on first invocation (lazy) |
| MCP-5 | MUST | Connection failures produce error patches, never throw |

---

## 4. MCP Effect Manifest

### 4.1 Types

```typescript
type McpEffectManifest = {
  readonly bindings: Record<string, McpBinding>;
  readonly servers: Record<string, McpServerDef>;
  readonly env?: Record<string, EnvVarSpec>;
};

type McpBinding = {
  readonly server: string;
  readonly tool: string;
  readonly paramsMap?: Record<string, string>;
  readonly resultPath?: string;
};

type McpServerDef = {
  readonly url: string;
  readonly transport: "sse" | "http";
  readonly auth: McpAuth;
  readonly description?: string;
};

type McpAuth =
  | { readonly type: "none" }
  | { readonly type: "env"; readonly envKey: string };

type EnvVarSpec = {
  readonly required: boolean;
  readonly description: string;
};
```

### 4.2 Semantic Name Separation

MEL effect type names and MCP tool names are deliberately separated:

```
MEL:      effect exchange.ticker({ symbols, into: marketData })
MCP tool: get_tickers on binance server
Binding:  manifest.bindings["exchange.ticker"] = { server: "binance", tool: "get_tickers" }
```

Same MEL domain, different MCP provider — no source change.

### 4.3 Rules

| Rule ID | Level | Description |
|---------|-------|-------------|
| MAN-1 | MUST | Every `binding.server` references a key in `manifest.servers` |
| MAN-2 | MUST | Every `binding.tool` is a non-empty string |
| MAN-3 | MUST NOT | Bindings target built-in effect types |
| MAN-4 | MUST NOT | Published manifest contains `stdio` transport |
| MAN-5 | MUST NOT | Published manifest contains literal auth tokens. Only `env` references |

**Local dev exception:** MAN-4 applies to published registry domains only. Local development MAY use `stdio`.

---

## 5. Effect Handler Contract

### 5.1 Params Transformation

```
MEL effect params
  1. Remove into, pass, fail (Manifesto internal keys)
  2. Apply paramsMap if defined (key rename)
  3. Remaining keys pass through as MCP tool arguments
```

### 5.2 Response Transformation

```
Success:
  1. Parse MCP text content as JSON (fallback: raw string)
  2. Apply resultPath if defined
  3. Write to into path

Error + fail declared:
  4. Write { $error: true, code, message } to fail path

Error + no fail:
  5. Write { $error: true, code, message } to into path
     (same as built-in api.fetch convention)

Any error:
  6. Additionally write to $host.mcpErrors.<effectType> (tooling)

No into (fire-and-forget):
  7. Return empty Patch[]
```

### 5.3 Host SPEC §7 Compliance

| Host Rule | Compliance |
|-----------|-----------|
| HANDLER-1: return `Patch[]` | All paths return `Patch[]` |
| HANDLER-2: never throw | try-catch wraps all MCP calls |
| HANDLER-3: failures as patches | `$error` flag via `fail` or `into` |
| HANDLER-4: no domain logic | Pure IO — params mapping + response conversion |

### 5.4 Error Codes

| Code | Trigger |
|------|---------|
| `MCP_SERVER_UNAVAILABLE` | Server not connected or disconnected |
| `MCP_CALL_FAILED` | Network error, timeout |
| `MCP_TOOL_ERROR` | MCP server returned `isError: true` |

### 5.5 Rules

| Rule ID | Level | Description |
|---------|-------|-------------|
| EFH-1 | MUST | Remove `into`, `pass`, `fail` from params before MCP call |
| EFH-2 | MUST | Apply `paramsMap` when defined |
| EFH-3 | MUST | Error + `fail`: write error to `fail`. Error + no `fail`: write error to `into` |
| EFH-4 | MUST | Any error: additionally write `$host.mcpErrors.<effectType>` |
| EFH-5 | RECOMMENDED | MEL effects that need type-safe error handling SHOULD declare `fail` |

---

## 6. Domain Content

### 6.1 What Is a Domain

A domain is a MEL source file and an optional MCP manifest. It is NOT an npm package. It is distributed via the registry protocol (§8) and installed into a user's project via CLI (§9).

**`domain.mel` is the only artifact.** There is no compiled `domain.schema.json`. SDK compiles MEL at runtime when `createManifesto()` receives a string.

### 6.2 Rules

| Rule ID | Level | Description |
|---------|-------|-------------|
| DOM-1 | MUST | A domain contains `domain.mel` |
| DOM-2 | MAY | A domain contains `mcp-manifest.json` |
| DOM-3 | MAY | A domain contains `README.md` |
| DOM-4 | MUST NOT | A domain contains JavaScript, TypeScript, or executable files |
| DOM-5 | MUST NOT | A domain contains files outside the allow-list: `domain.mel`, `mcp-manifest.json`, `README.md` |

### 6.3 Validation

MEL validation is performed at two checkpoints: **publish time** and **fetch time**. At both checkpoints, the CLI compiles the MEL source to verify correctness. The compiled output is discarded — it is used only for validation, not shipped.

| Checkpoint | Who | What |
|-----------|-----|------|
| `manifesto registry build` | Publisher | Compile MEL, verify schema well-formedness, compute schema hash |
| `manifesto add` | Consumer CLI | Compile MEL, verify schema hash matches registry item, verify effect/binding coverage |

**Schema hash integrity.** The registry item carries a `schemaHash` computed by the publisher at build time. At `manifesto add`, the CLI compiles the embedded MEL independently and verifies the hash matches. This detects tampering or corruption in transit.

**Effect binding coverage.** At both checkpoints, the CLI verifies that every non-built-in effect type referenced in `domain.mel` has a corresponding entry in `mcp-manifest.json` bindings. Missing bindings produce a warning (the domain may use only built-in effects).

### 6.4 Validation Rules

| Rule ID | Level | Description |
|---------|-------|-------------|
| VAL-1 | MUST | `registry build` compiles MEL and rejects domains that fail compilation |
| VAL-2 | MUST | `registry build` computes `schemaHash` from compiled DomainSchema and includes it in the registry item |
| VAL-3 | MUST | `manifesto add` compiles embedded MEL and verifies `schemaHash` matches |
| VAL-4 | MUST | Hash mismatch rejects the domain with a security warning |
| VAL-5 | SHOULD | Both checkpoints warn when MEL declares effect types not covered by manifest bindings |

---

## 7. Runtime MCP Server

### 7.1 Purpose

Expose an activated Manifesto instance as an MCP server. Structural dual of `@manifesto-ai/studio-mcp` (read-only) — this is read-write.

```typescript
import { createManifestoMcpServer } from "@manifesto-ai/mcp/runtime";
```

### 7.2 Factory

```typescript
function createManifestoMcpServer(
  instance: ManifestoBaseInstance | LineageInstance,
  options?: {
    transport?: "stdio" | "http";
    host?: string;
    port?: number;
    auth?:
      | { type: "bearer"; token: string }
      | { type: "env"; envKey: string }
      | { type: "none"; unsafeNoAuth: true };
  },
): ManifestoMcpServer;
```

### 7.3 Tool Surface

Instance shape determines tools:

**Base-only:**
`dispatch` — execute via `dispatchAsync`

**Lineage-only:**
`commit` — execute and seal via `commitAsync`
`get_history`, `get_world_snapshot`, `get_latest_head`, `restore`

**Common (always):**
`get_snapshot`, `get_available_actions`, `get_schema_graph`, `simulate`

### 7.4 Rules

| Rule ID | Level | Description |
|---------|-------|-------------|
| RT-1 | MUST NOT | Expose `dispatch` when instance is `LineageInstance` |
| RT-2 | MUST | `get_snapshot` returns projected snapshot, not canonical |
| RT-3 | MUST | HTTP transport requires auth. No `auth` option → reject |
| RT-4 | MUST | `{ type: "none", unsafeNoAuth: true }` is the only no-auth path. Server MUST warn |
| RT-5 | MUST | stdio does not require auth |

---

## 8. Domain Registry Protocol

### 8.1 Overview

JSON over HTTP. No npm. Follows the shadcn registry model.

```
Publisher: writes domain.mel → manifesto registry build (validates + hashes) → deploys JSON
Consumer: manifesto add <n> → CLI fetches JSON → validates + hash check → writes MEL file
```

### 8.2 Registry Item

Served at `<registry>/r/<n>.json`:

```typescript
type RegistryItem = {
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly schemaHash: string;
  readonly files: readonly RegistryFile[];
  readonly env?: Record<string, EnvVarSpec>;
  readonly peers: Record<string, string>;
};

type RegistryFile = {
  readonly path: string;
  readonly type: "registry:mel" | "registry:manifest" | "registry:readme";
  readonly content: string;
};
```

`registry:mel` is REQUIRED. Others optional. `schemaHash` is computed by `registry build` from the compiled DomainSchema (compiled output discarded).

Example:

```json
{
  "name": "trading-agent",
  "version": "1.0.0",
  "description": "Crypto trading agent with technical analysis",
  "schemaHash": "sha256:a1b2c3d4...",
  "files": [
    {
      "path": "domain.mel",
      "type": "registry:mel",
      "content": "domain TradingAgent {\n  state { ... }\n}"
    },
    {
      "path": "mcp-manifest.json",
      "type": "registry:manifest",
      "content": "{ \"servers\": { ... }, \"bindings\": { ... } }"
    }
  ],
  "env": {
    "BINANCE_API_KEY": { "required": true, "description": "Binance API key" }
  },
  "peers": {
    "@manifesto-ai/sdk": "^3.0.0",
    "@manifesto-ai/mcp": "^1.0.0"
  }
}
```

### 8.3 Registry Index

Served at `<registry>/registry.json`:

```typescript
type RegistryIndex = {
  readonly name: string;
  readonly items: readonly { name: string; version: string; description: string }[];
};
```

### 8.4 Rules

| Rule ID | Level | Description |
|---------|-------|-------------|
| REG-1 | MUST | Item contains exactly one `registry:mel` file |
| REG-2 | MUST | `RegistryFile.path` is normalized relative. `..` and absolute paths rejected |
| REG-3 | MUST | CLI writes only: `domain.mel`, `mcp-manifest.json`, `README.md` |
| REG-4 | MUST | Auto-install restricted to `@manifesto-ai/*` peers |
| REG-5 | MUST | DOM-1~5, MAN-1~5, VAL-3~4 validated at fetch time |

---

## 9. CLI Surface

### 9.1 `manifesto init`

Creates `manifesto.json`, `manifesto/domains/`, `manifesto/agents/`. Installs `@manifesto-ai/sdk`.

```json
{
  "$schema": "https://registry.manifesto-ai.dev/schema/manifesto.json",
  "domains": "manifesto/domains",
  "agents": "manifesto/agents",
  "typescript": true,
  "registries": {
    "manifesto": "https://registry.manifesto-ai.dev"
  }
}
```

### 9.2 `manifesto add <n>`

```bash
manifesto add trading-agent
manifesto add @acme/weather-agent    # @acme = registry alias in manifesto.json
```

Resolution: bare name → first registry (insertion order). `@<alias>/<n>` → look up alias in `registries` map.

Flow:

```
1. Fetch <registry>/r/<n>.json
2. Validate:
   a. DOM-1~5: content rules
   b. MAN-1~5: manifest rules (if present)
   c. REG-2~3: path + filename check
   d. VAL-3: compile MEL, verify schemaHash
   e. VAL-5: effect/binding coverage check
   → fail: display security warning, abort
3. Prompt for required env vars → .env
4. Write domain.mel (+ mcp-manifest.json, README.md) to manifesto/domains/<n>/
5. Generate manifesto/agents/<n>.ts (composition file, user-owned)
6. Auto-install @manifesto-ai/* peers
7. Display non-@manifesto-ai/* peers for manual install
```

### 9.3 Generated Composition

```typescript
// Generated by @manifesto-ai/cli — feel free to modify.
import { createManifesto } from "@manifesto-ai/sdk";
import { mcpEffects } from "@manifesto-ai/mcp";
import { withLineage, createInMemoryLineageStore } from "@manifesto-ai/lineage";
import { readFileSync } from "node:fs";

const mel = readFileSync(new URL("../domains/trading-agent/domain.mel", import.meta.url), "utf-8");
const manifest = JSON.parse(readFileSync(new URL("../domains/trading-agent/mcp-manifest.json", import.meta.url), "utf-8"));

export const tradingAgent = withLineage(
  createManifesto(mel, mcpEffects(manifest)),
  { store: createInMemoryLineageStore() }
).activate();
```

**Without MCP:**

```typescript
import { createManifesto } from "@manifesto-ai/sdk";
import { withLineage, createInMemoryLineageStore } from "@manifesto-ai/lineage";
import { readFileSync } from "node:fs";

const mel = readFileSync(new URL("../domains/personal-journal/domain.mel", import.meta.url), "utf-8");

export const journal = withLineage(
  createManifesto(mel, {}),
  { store: createInMemoryLineageStore() }
).activate();
```

### 9.4 `manifesto diff <n>`

Compares local `domain.mel` with latest registry version. On apply: re-fetch, re-validate (including hash), overwrite MEL file. Do NOT overwrite composition file.

### 9.5 `manifesto doctor`

Validates: `manifesto.json` exists, all domains have valid MEL (compiles without error), manifests pass MAN-1~5, effect/binding coverage, required env vars. Optional `--online` for MCP server connectivity.

### 9.6 `manifesto registry build`

For publishers. Reads domain directories, compiles MEL for validation (VAL-1), computes `schemaHash` (VAL-2), embeds MEL source + manifest into registry item JSON. Compiled output is discarded.

### 9.7 Rules

| Rule ID | Level | Description |
|---------|-------|-------------|
| CLI-1 | MUST | `add` validates DOM, MAN, REG, VAL rules before writing to disk |
| CLI-2 | MUST NOT | `add` overwrite existing composition files |
| CLI-3 | MUST | `registry build` compiles MEL for validation and computes `schemaHash` |
| CLI-4 | MUST | CLI depends on `@manifesto-ai/compiler` for validation |

---

## 10. Security Model

### 10.1 Trust Boundaries

| Layer | What | Inspectable? |
|-------|------|-------------|
| Trusted | `domain.mel` — Non-Turing-complete | Fully parseable |
| Trusted | `mcp-manifest.json` — declarative JSON | Fully readable |
| Verified | `schemaHash` — integrity of MEL content | Verified at install |
| Auditable | MCP server URLs, env vars, tool bindings | Declared in manifest |
| External | MCP server implementation, API keys, network | Outside Manifesto's control |

### 10.2 Invariants

| ID | Invariant |
|----|-----------|
| SEC-1 | Published domain is pure declarative (DOM-4, DOM-5) |
| SEC-2 | No local process spawn from published manifest (MAN-4) |
| SEC-3 | No credentials in published artifacts (MAN-5) |
| SEC-4 | Registry items cannot escape domain directory (REG-2, REG-3) |
| SEC-5 | Auto-install restricted to `@manifesto-ai/*` (REG-4) |
| SEC-6 | HTTP runtime server requires auth (RT-3) |
| ARCH-1 | Core never knows about MCP |
| ARCH-2 | Host code unchanged — `mcpEffects()` returns standard `EffectHandler` |
| ARCH-3 | SDK unchanged — `effects` param is the only integration point |
| ARCH-4 | Snapshot is the sole communication channel |
| ARCH-5 | Effect handlers never throw |
| ARCH-6 | Domains are NOT npm packages |

---

## 11. Cross-Reference

| Document | Relationship |
|----------|-------------|
| SDK SPEC v3.6.0 | `createManifesto(mel, effects)` — string input triggers runtime compilation (§6.2) |
| Host SPEC v4.0.0 | Effect handlers conform to §7 |
| Core SPEC v4.2.0 | `Patch[]` for response conversion; schema hash from §15 Canonical Form |
| Lineage SPEC v3.0.0 | `withLineage()` wraps `createManifesto()` result; `createInMemoryLineageStore()` |
| Compiler SPEC v1.0.0 | CLI uses compiler for validation and hash computation (VAL-1~2) |
| Studio MCP | Structural dual — read-only vs read-write |

---

*End of MCP Specification v1.0.0*