import { describe, expect, it } from "vitest";

import {
  normalizeRegistryFilePath,
  partitionRegistryPeers,
  validateDomainFiles,
  validateRegistryIndex,
  validateRegistryItem,
} from "./registry.js";
import {
  getManifestBindingCoverage,
  validateMcpEffectManifest,
} from "./validate.js";

describe("validateMcpEffectManifest", () => {
  it("normalizes a valid manifest", () => {
    const result = validateMcpEffectManifest({
      bindings: {
        "exchange.ticker": {
          server: "binance",
          tool: "get_tickers",
          paramsMap: {
            symbol: "symbols",
          },
          resultPath: "data.0",
        },
      },
      servers: {
        binance: {
          url: "https://example.com/mcp",
          transport: "http",
          auth: {
            type: "env",
            envKey: "BINANCE_TOKEN",
          },
        },
      },
      env: {
        BINANCE_TOKEN: {
          required: true,
          description: "Binance bearer token",
        },
      },
    });

    expect(result.ok).toBe(true);
    expect(result.value).toEqual({
      bindings: {
        "exchange.ticker": {
          server: "binance",
          tool: "get_tickers",
          paramsMap: {
            symbol: "symbols",
          },
          resultPath: "data.0",
        },
      },
      servers: {
        binance: {
          url: "https://example.com/mcp",
          transport: "http",
          auth: {
            type: "env",
            envKey: "BINANCE_TOKEN",
          },
        },
      },
      env: {
        BINANCE_TOKEN: {
          required: true,
          description: "Binance bearer token",
        },
      },
    });
  });

  it("reports published-manifest and built-in binding violations", () => {
    const result = validateMcpEffectManifest(
      {
        bindings: {
          "array.map": {
            server: "local",
            tool: "map_items",
          },
        },
        servers: {
          local: {
            url: "http://localhost:3000/mcp",
            transport: "stdio",
            auth: {
              type: "bearer",
              token: "secret-token",
            },
          },
        },
        env: {
          LOCAL_TOKEN: {
            required: "yes",
            description: "",
          },
        },
      },
      { mode: "published" },
    );

    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "bindings.array.map",
          ruleId: "MAN-3",
        }),
        expect.objectContaining({
          path: "servers.local.transport",
          ruleId: "MAN-4",
        }),
        expect.objectContaining({
          path: "servers.local.auth",
          ruleId: "MAN-5",
        }),
        expect.objectContaining({
          path: "env.LOCAL_TOKEN.required",
        }),
      ]),
    );
  });

  it("computes binding coverage without flagging builtins", () => {
    const coverage = getManifestBindingCoverage(
      ["exchange.ticker", "exchange.order", "array.map"],
      {
        bindings: {
          "exchange.ticker": {
            server: "binance",
            tool: "get_tickers",
          },
        },
      },
    );

    expect(coverage).toEqual({
      declared: ["exchange.ticker", "exchange.order", "array.map"],
      matched: ["exchange.ticker"],
      missing: ["exchange.order"],
      builtins: ["array.map"],
    });
  });
});

describe("registry helpers", () => {
  it("normalizes safe file paths and rejects traversal", () => {
    expect(normalizeRegistryFilePath("./domain.mel")).toBe("domain.mel");
    expect(normalizeRegistryFilePath("nested/../domain.mel")).toBe("domain.mel");
    expect(normalizeRegistryFilePath("../domain.mel")).toBeNull();
    expect(normalizeRegistryFilePath("/domain.mel")).toBeNull();
    expect(normalizeRegistryFilePath("C:\\domain.mel")).toBeNull();
  });

  it("validates domain file allow-list", () => {
    const valid = validateDomainFiles(["domain.mel", "mcp-manifest.json", "README.md"]);
    expect(valid.ok).toBe(true);

    const invalid = validateDomainFiles(["domain.mel", "scripts/hack.ts"]);
    expect(invalid.ok).toBe(false);
    expect(invalid.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: "DOM-5",
        }),
      ]),
    );
  });

  it("validates registry items and embedded manifests", () => {
    const result = validateRegistryItem({
      name: "trading-agent",
      version: "1.0.0",
      description: "Trading agent",
      schemaHash: "sha256:abc123",
      files: [
        {
          path: "domain.mel",
          type: "registry:mel",
          content: "domain TradingAgent { state { value: string } }",
        },
        {
          path: "mcp-manifest.json",
          type: "registry:manifest",
          content: JSON.stringify({
            bindings: {
              "exchange.ticker": {
                server: "binance",
                tool: "get_tickers",
              },
            },
            servers: {
              binance: {
                url: "https://example.com/mcp",
                transport: "http",
                auth: {
                  type: "env",
                  envKey: "BINANCE_TOKEN",
                },
              },
            },
          }),
        },
      ],
      env: {
        BINANCE_TOKEN: {
          required: true,
          description: "Binance token",
        },
      },
      peers: {
        "@manifesto-ai/sdk": "^3.0.0",
        "zod": "^4.0.0",
      },
    });

    expect(result.ok).toBe(true);
    expect(result.value?.files).toHaveLength(2);
  });

  it("rejects registry items with invalid paths or multiple mel files", () => {
    const result = validateRegistryItem({
      name: "bad-agent",
      version: "1.0.0",
      description: "Bad agent",
      schemaHash: "sha256:bad",
      files: [
        {
          path: "../domain.mel",
          type: "registry:mel",
          content: "domain BadAgent {}",
        },
        {
          path: "domain.mel",
          type: "registry:mel",
          content: "domain BadAgent {}",
        },
        {
          path: "duplicate-domain.mel",
          type: "registry:mel",
          content: "domain BadAgent {}",
        },
      ],
      peers: {},
    });

    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "files[0].path",
          ruleId: "REG-2",
        }),
        expect.objectContaining({
          path: "files",
          ruleId: "REG-1",
        }),
      ]),
    );
  });

  it("validates registry indices and partitions peers", () => {
    const indexResult = validateRegistryIndex({
      name: "manifesto",
      items: [
        {
          name: "trading-agent",
          version: "1.0.0",
          description: "Trading agent",
        },
      ],
    });

    expect(indexResult.ok).toBe(true);
    expect(
      partitionRegistryPeers({
        "@manifesto-ai/sdk": "^3.0.0",
        "eventsource-parser": "^1.0.0",
      }),
    ).toEqual({
      autoInstall: {
        "@manifesto-ai/sdk": "^3.0.0",
      },
      manualInstall: {
        "eventsource-parser": "^1.0.0",
      },
    });
  });
});
