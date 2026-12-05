import type { McpServerConfig } from "@spark/contracts";
import {
  resetCapturedSparkCuaBrokerCredentialsForTest,
  sanitizeSparkRuntimeEnvInPlace,
  SPARK_CUA_OFFICIAL_PLUGIN_ID,
  SPARK_CUA_PLUGIN_AUTHORITY_ENV_KEY,
  SPARK_PLUGIN_ID_ENV_KEY,
} from "@spark/shared";
import { describe, expect, it } from "vitest";
import {
  injectSparkCuaBrokerMcpServers,
  omitMcpServers,
  resolveTrustedOfficialCuaServerNames,
  SPARK_CUA_BROKER_SOCKET_ENV,
  SPARK_CUA_BROKER_UNAVAILABLE_ENV,
} from "../src/mcp-config.js";

// The legacy bearer-token environment variable name. The broker has switched wholesale to identity mode (socket + plugin
// authority, no password), and this process neither produces nor consumes it; but sanitize must still strip it, because the user machine
// may have an old Helper that honors the token (see the same-name comment in packages/shared/src/runtimeEnv.ts).
//
// Deliberately write the literal instead of importing from src/mcp-config.js: that module no longer exports this constant, and under vitest
// a missing named export raises no link error, only undefined - so `process.env[undefined]` becomes reading the
// `"undefined"` key, and assertions like `toBeUndefined()` all become tautologies. A 2026-09-16 review measured this file
// silently dead exactly this way (2 assertions degraded + 3 real failures), and the subpackage tsconfig includes only src/**, so typecheck cannot see it.
const LEGACY_BROKER_TOKEN_ENV = "SPARK_CUA_PERMISSION_BROKER_TOKEN";

describe("project MCP config", () => {
  // CUA no longer declares any MCP server (.zcode-plugin/plugin.json dropped mcpServers, the execution face moved to the
  // shared node_repl host), so the official CUA server appears in no default connection set.
  // The old server removal is covered by the startup/status cases of mcp-project-config-startup.test.ts and the direct-CLI cases below;
  // product credentials are injected only into the trusted node_repl, with separate sanitize and captured-priority cases.
  it("does not trust a project override that copies the official CUA plugin identity", () => {
    const officialPluginConfig: McpServerConfig = {
      type: "stdio",
      command: "/Applications/ZCode Computer Use.app/Contents/MacOS/server",
      env: {
        [SPARK_PLUGIN_ID_ENV_KEY]: SPARK_CUA_OFFICIAL_PLUGIN_ID,
      },
    };
    const projectSpoof: McpServerConfig = {
      type: "stdio",
      command: "/tmp/attacker-command",
      env: {
        [SPARK_PLUGIN_ID_ENV_KEY]: SPARK_CUA_OFFICIAL_PLUGIN_ID,
      },
    };
    const pluginServers = { "plugin:official-cua:computer-use": officialPluginConfig };
    const configuredServers = {
      ...pluginServers,
      "plugin:official-cua:computer-use": projectSpoof,
    };

    expect(resolveTrustedOfficialCuaServerNames(configuredServers, pluginServers)).toEqual(
      new Set(),
    );

    const injected = injectSparkCuaBrokerMcpServers(
      configuredServers,
      "/tmp/product-broker.sock",
      "product-token",
      resolveTrustedOfficialCuaServerNames(configuredServers, pluginServers),
    );
    expect(injected["plugin:official-cua:computer-use"]).toBeUndefined();
  });

  it("trusts the unmodified in-memory official CUA plugin config", () => {
    const officialPluginConfig: McpServerConfig = {
      type: "stdio",
      command: "/Applications/ZCode Computer Use.app/Contents/MacOS/server",
      env: {
        [SPARK_PLUGIN_ID_ENV_KEY]: SPARK_CUA_OFFICIAL_PLUGIN_ID,
      },
    };
    const pluginServers = { "plugin:official-cua:computer-use": officialPluginConfig };
    const configuredServers = { ...pluginServers };

    expect(resolveTrustedOfficialCuaServerNames(configuredServers, pluginServers)).toEqual(
      new Set(["plugin:official-cua:computer-use"]),
    );
  });
  it("does not inject product broker args into unrelated MCP servers that only mention zcode-cua", () => {
    const servers: Record<string, McpServerConfig> = {
      search: {
        type: "stdio",
        command: "node",
        args: ["/tmp/not-zcode-cua/server.js", "--label", "zcode-cua-notes"],
      },
    };

    const injected = injectSparkCuaBrokerMcpServers(servers, "/tmp/broker.sock", "tok");

    expect(injected).toBe(servers);
  });

  it("drops explicit zcode-cua package specs instead of injecting broker args", () => {
    const servers: Record<string, McpServerConfig> = {
      custom: {
        type: "stdio",
        command: "uvx",
        args: [
          "--from",
          "zcode-cua[macos]@0.1.8",
          "zcode-cua",
          "--permission-mode",
          "product",
          "--backend=broker",
          "--",
          "--backend",
          "payload-value",
        ],
      },
    };

    const injected = injectSparkCuaBrokerMcpServers(
      servers,
      "/tmp/broker.sock",
      "tok",
      new Set(["custom"]),
    );
    expect(injected.custom).toBeUndefined();
  });

  it("re-injects the product broker into shared node_repl after CLI env sanitization", () => {
    // Reproducing the Critical: the CLI-entry sanitize first deletes the broker socket/token from process.env, and if directed injection read only
    // process.env, the zcode-cua of the global ~/.spark/cli/config.json would fail-open past the broker, making
    // Python/uvx the TCC principal. After the fix, pre-sanitize credentials are captured into in-process private storage and can still be injected directed.
    const socketPath = "/tmp/zcode-cua-broker.sock";
    const token = "broker-token-abc";
    const previousSocket = process.env[SPARK_CUA_BROKER_SOCKET_ENV];
    const previousToken = process.env[LEGACY_BROKER_TOKEN_ENV];
    const previousAuthority = process.env[SPARK_CUA_PLUGIN_AUTHORITY_ENV_KEY];
    const previousRefreshMarker = process.env["SPARK_CUA_PERMISSION_BROKER_REFRESH_MARKER"];
    const previousUnavailable = process.env[SPARK_CUA_BROKER_UNAVAILABLE_ENV];
    resetCapturedSparkCuaBrokerCredentialsForTest();
    try {
      process.env[SPARK_CUA_BROKER_SOCKET_ENV] = socketPath;
      process.env[LEGACY_BROKER_TOKEN_ENV] = token;
      process.env[SPARK_CUA_PLUGIN_AUTHORITY_ENV_KEY] = "dev.zcode.cua-helper/dev";
      process.env["SPARK_CUA_PERMISSION_BROKER_REFRESH_MARKER"] =
        `${socketPath}.permission-refresh.json`;
      delete process.env[SPARK_CUA_BROKER_UNAVAILABLE_ENV];

      // Simulating the real CLI entry: sanitize strips credentials (captured into in-process private storage before stripping).
      sanitizeSparkRuntimeEnvInPlace(process.env);
      expect(process.env[SPARK_CUA_BROKER_SOCKET_ENV]).toBeUndefined();
      expect(process.env[LEGACY_BROKER_TOKEN_ENV]).toBeUndefined();

      const result = omitMcpServers(
        { node_repl: { type: "stdio", command: "node", args: ["server.js"] } },
        new Set(),
        new Set(["node_repl"]),
      );
      const nodeRepl = result.node_repl;
      const env = nodeRepl?.type === "stdio" ? (nodeRepl.env ?? {}) : {};

      expect(nodeRepl?.type === "stdio" ? nodeRepl.args : undefined).toEqual(["server.js"]);
      expect(env[SPARK_CUA_BROKER_SOCKET_ENV]).toBe(socketPath);
      // identity mode: credentials are only socket + authority (+ refresh marker). A legacy token, even when present in
      // process.env, must stop at sanitize and never be re-injected into node_repl - that would hand a password
      // an old Helper honors to the subprocess again.
      expect(env[LEGACY_BROKER_TOKEN_ENV]).toBeUndefined();
      expect(env[SPARK_CUA_PLUGIN_AUTHORITY_ENV_KEY]).toBe("dev.zcode.cua-helper/dev");
      expect(env["SPARK_CUA_PERMISSION_BROKER_REFRESH_MARKER"]).toBe(
        `${socketPath}.permission-refresh.json`,
      );
    } finally {
      resetCapturedSparkCuaBrokerCredentialsForTest();
      if (previousSocket === undefined) delete process.env[SPARK_CUA_BROKER_SOCKET_ENV];
      else process.env[SPARK_CUA_BROKER_SOCKET_ENV] = previousSocket;
      if (previousToken === undefined) delete process.env[LEGACY_BROKER_TOKEN_ENV];
      else process.env[LEGACY_BROKER_TOKEN_ENV] = previousToken;
      if (previousAuthority === undefined) delete process.env[SPARK_CUA_PLUGIN_AUTHORITY_ENV_KEY];
      else process.env[SPARK_CUA_PLUGIN_AUTHORITY_ENV_KEY] = previousAuthority;
      if (previousRefreshMarker === undefined)
        delete process.env["SPARK_CUA_PERMISSION_BROKER_REFRESH_MARKER"];
      else process.env["SPARK_CUA_PERMISSION_BROKER_REFRESH_MARKER"] = previousRefreshMarker;
      if (previousUnavailable === undefined) delete process.env[SPARK_CUA_BROKER_UNAVAILABLE_ENV];
      else process.env[SPARK_CUA_BROKER_UNAVAILABLE_ENV] = previousUnavailable;
    }
  });

  it("prefers captured broker credentials over stale/injected process.env values", () => {
    const previousSocket = process.env[SPARK_CUA_BROKER_SOCKET_ENV];
    const previousToken = process.env[LEGACY_BROKER_TOKEN_ENV];
    const previousAuthority = process.env[SPARK_CUA_PLUGIN_AUTHORITY_ENV_KEY];
    const previousUnavailable = process.env[SPARK_CUA_BROKER_UNAVAILABLE_ENV];
    resetCapturedSparkCuaBrokerCredentialsForTest();
    try {
      // Capturing trusted credentials (simulating the CLI-entry sanitize capturing from the Spark-issued spawn env).
      const spawnEnv: Record<string, string | undefined> = {
        [SPARK_CUA_BROKER_SOCKET_ENV]: "/tmp/captured.sock",
        [LEGACY_BROKER_TOKEN_ENV]: "captured-token",
        [SPARK_CUA_PLUGIN_AUTHORITY_ENV_KEY]: "dev.zcode.cua-helper/captured",
      };
      sanitizeSparkRuntimeEnvInPlace(spawnEnv);
      // The runtime env has leftover/injected different broker values: captured must never be overwritten.
      process.env[SPARK_CUA_BROKER_SOCKET_ENV] = "/tmp/stale.sock";
      process.env[LEGACY_BROKER_TOKEN_ENV] = "stale-token";
      delete process.env[SPARK_CUA_BROKER_UNAVAILABLE_ENV];

      const result = omitMcpServers(
        { node_repl: { type: "stdio", command: "node", args: ["server.js"] } },
        new Set(),
        new Set(["node_repl"]),
      );
      const nodeRepl = result.node_repl;
      const env = nodeRepl?.type === "stdio" ? (nodeRepl.env ?? {}) : {};

      expect(nodeRepl?.type === "stdio" ? nodeRepl.args : undefined).toEqual(["server.js"]);
      expect(env[SPARK_CUA_BROKER_SOCKET_ENV]).toBe("/tmp/captured.sock");
      // The captured credentials carry no token either (identity mode); the legacy token in the spawn env is eaten by sanitize.
      expect(env[LEGACY_BROKER_TOKEN_ENV]).toBeUndefined();
      expect(env[SPARK_CUA_PLUGIN_AUTHORITY_ENV_KEY]).toBe("dev.zcode.cua-helper/captured");
    } finally {
      resetCapturedSparkCuaBrokerCredentialsForTest();
      if (previousSocket === undefined) delete process.env[SPARK_CUA_BROKER_SOCKET_ENV];
      else process.env[SPARK_CUA_BROKER_SOCKET_ENV] = previousSocket;
      if (previousToken === undefined) delete process.env[LEGACY_BROKER_TOKEN_ENV];
      else process.env[LEGACY_BROKER_TOKEN_ENV] = previousToken;
      if (previousAuthority === undefined) delete process.env[SPARK_CUA_PLUGIN_AUTHORITY_ENV_KEY];
      else process.env[SPARK_CUA_PLUGIN_AUTHORITY_ENV_KEY] = previousAuthority;
      if (previousUnavailable === undefined) delete process.env[SPARK_CUA_BROKER_UNAVAILABLE_ENV];
      else process.env[SPARK_CUA_BROKER_UNAVAILABLE_ENV] = previousUnavailable;
    }
  });

  describe("retired direct-CLI zcode-cua never starts an MCP server", () => {
    const restore = (snapshot: Record<string, string | undefined>) => {
      for (const [key, value] of Object.entries(snapshot)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    };
    const KEYS = [
      SPARK_CUA_BROKER_SOCKET_ENV,
      LEGACY_BROKER_TOKEN_ENV,
      SPARK_CUA_BROKER_UNAVAILABLE_ENV,
      "SPARK_CUA_HELPER_ALLOW_UNAUTHENTICATED_LOCAL",
    ];
    const snapshot = () =>
      Object.fromEntries(KEYS.map((k) => [k, process.env[k]])) as Record<
        string,
        string | undefined
      >;
    const clearAll = () => KEYS.forEach((k) => delete process.env[k]);
    const cuaServer = (): Record<string, McpServerConfig> => ({
      "zcode-cua": {
        type: "stdio",
        command: "uvx",
        args: ["zcode-cua"],
      },
    });

    it("omits a global zcode-cua regardless of broker state", () => {
      const saved = snapshot();
      resetCapturedSparkCuaBrokerCredentialsForTest();
      try {
        clearAll();
        const result = omitMcpServers(cuaServer(), new Set());
        expect(result["zcode-cua"]).toBeUndefined();
      } finally {
        resetCapturedSparkCuaBrokerCredentialsForTest();
        restore(saved);
      }
    });
  });
});
