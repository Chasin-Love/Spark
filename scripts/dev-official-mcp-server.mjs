#!/usr/bin/env node
/*
 * A fake official Server MCP (Streamable HTTP) for local self-testing.
 *
 * Purpose: verify that the official MCP identity headers a running Spark actually sends are correct - including the JWT of the
 * currently logged-in identity, the key of the selected Coding Plan, Bigmodel-Target-Type, and organization/project for Team scenarios.
 * It also tracks the protocol lifecycle (initialize / initialized / tools/list / tools/call), printing whether each step
 * succeeded, the failure reason, and the arguments and result of every tool call.
 *
 * Usage:
 *   node scripts/dev-official-mcp-server.mjs [--port 3999]
 *        [--mode ok|401|403|redirect|tool-quota|tool-plan-required]
 *        [--fail-on all|initialize|tools/call]
 *        [--mcp-path /api/v1/mcp/server/image_search]
 *
 * The routing shape deliberately matches forge-server (`POST /api/v1/mcp/server/:mcp_group`, gin): non-matching paths get
 * 404 and paths with a trailing slash get 307. That reproduces the two common production mistakes (missing group segment, extra trailing slash) locally.
 *
 * Listens only on 127.0.0.1; not part of any release artifact.
 */
import { createServer } from "node:http";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    port: { default: "3999", short: "p", type: "string" },
    // Same shape as the real production endpoint: /api/v1/mcp/server/:mcp_group. image_search is currently the only registered
    // group on the server side (MCPGroupTools in forge-server internal/domain/servermcp/service.go).
    "mcp-path": { default: "/api/v1/mcp/server/image_search", type: "string" },
    // Fault injection: verifies spec §6.3.3's failure classification.
    //   ok          normal
    //   401         credentials rejected -> official_auth_rejected (observe "retry at most once")
    //   403         plan/permission insufficient -> official_auth_forbidden (no retry)
    //   redirect    302             -> official_auth_redirect_blocked (not followed)
    //   tool-quota  HTTP 200, but tools/call returns a business-level "quota exhausted" (isError + error_code)
    //   tool-plan-required  same, but error_code=coding_plan_required (no usable Coding Plan)
    mode: { default: "ok", type: "string" },
    // Scope: all (default) | initialize | tools/call
    //   initialize  -> simulates "no quota discovered already at connect time"
    //   tools/call  -> simulates "connected, quota exhausted at call time"
    "fail-on": { default: "all", type: "string" },
    // Adds an artificial N-millisecond delay before tools/call to reproduce "a slow upstream gateway times out the client".
    // Set it above .mcp.json's timeoutMs to trigger the client timeout reliably.
    "delay-ms": { default: "0", type: "string" },
  },
});
const port = Number(values.port);
const control = {
  delayMs: Number(values["delay-ms"]),
  failOn: String(values["fail-on"]),
  mode: String(values.mode),
};
// Normalization: strip the trailing slash for the canonical path; requests with a trailing slash get a 307 from the server (matching gin behavior).
const MCP_PATH = String(values["mcp-path"]).replace(/\/+$/, "") || "/";

const VALID_MODES = new Set(["ok", "401", "403", "redirect", "tool-quota", "tool-plan-required"]);
const VALID_FAIL_ON = new Set(["all", "initialize", "tools/call"]);
if (!VALID_MODES.has(control.mode) || !VALID_FAIL_ON.has(control.failOn)) {
  console.error(
    `Invalid arguments: mode=${control.mode} fail-on=${control.failOn}\n` +
      `mode ∈ {${[...VALID_MODES].join(", ")}}，fail-on ∈ {${[...VALID_FAIL_ON].join(", ")}}`,
  );
  process.exit(1);
}

const DEFAULT_PROTOCOL_VERSION = "2025-06-18";
const TOOL_NAME = "dev_echo_identity";
const PLUGIN_NAME = "dev-official-mcp";
const MCP_KEY = "dev-search";
const QUALIFIED_TOOL_NAME = `mcp__plugin_${PLUGIN_NAME}_${MCP_KEY}__${TOOL_NAME}`;

// The result text of a business-level failure, field-for-field identical to production: forge-server's ToolError.Error() renders as one line of JSON,
// and the client only honors error_code, prompting above the input box accordingly (quota-banner spec §4); a mismatched shape would make the local
// prompt differ from what production shows.
const IN_BAND_TOOL_FAILURES = {
  "tool-quota": {
    error_code: "quota_exceeded",
    message: "daily quota exceeded for bucket search_image (5/5), retry tomorrow or upgrade your coding plan",
  },
  "tool-plan-required": {
    error_code: "coding_plan_required",
    message: "a coding plan is required to use MCP tools, please purchase or configure a coding plan and retry",
  },
};

const IDENTITY_HEADERS = [
  "authorization",
  "x-bigmodel-authorization",
  "bigmodel-target-type",
  "bigmodel-organization",
  "bigmodel-project",
  // The deprecated old credential channel. It is still listed so that "the client is still sending it" is immediately visible during self-testing -
  // sending both headers makes the server additionally verify API key ownership, and one expired key can 403 the whole request.
  "x-coding-plan-api-key",
];

/**
 * Only the two JWTs and the old Coding Plan key are secrets and must be redacted (first/last 4 chars + length).
 * Bigmodel-Target-Type / Organization / Project are identity markers, not credentials, and are printed as-is -
 * they are exactly the fields self-testing most needs to check (PERSONAL vs TEAM, whether org/project come as a pair).
 */
const SECRET_HEADERS = new Set([
  "authorization",
  "x-coding-plan-api-key",
  "x-bigmodel-authorization",
]);

function formatHeader(name, value) {
  if (typeof value !== "string" || value.length === 0) return "(empty)";
  if (!SECRET_HEADERS.has(name)) return value;
  const prefix = value.startsWith("Bearer ") ? "Bearer " : "";
  const bare = prefix ? value.slice(prefix.length) : value;
  if (bare.length <= 8) return `${prefix}<len=${bare.length}>`;
  return `${prefix}${bare.slice(0, 4)}…${bare.slice(-4)} <len=${bare.length}>`;
}

/** Protocol lifecycle state, used to print a one-line overview after each request. */
const state = {
  identityHeadersSeen: false,
  initialize: false,
  initialized: false,
  negotiatedVersion: undefined,
  sessionId: undefined,
  toolCallFail: 0,
  toolCallOk: 0,
  toolsListed: 0,
};

function statusLine() {
  const mark = (ok) => (ok ? "✓" : "✗");
  return (
    `   ★ initialize ${mark(state.initialize)} | initialized ${mark(state.initialized)} | ` +
    `tools/list ${state.toolsListed > 0 ? `✓(${state.toolsListed})` : "✗"} | ` +
    `tools/call ok=${state.toolCallOk} fail=${state.toolCallFail} | ` +
    `Identity headers ${mark(state.identityHeadersSeen)}`
  );
}

/** Whether the current request should get an HTTP-layer fault injected. The two tool-* modes go through business errors and are not handled here. */
function shouldFail(rpcMethod, httpMethod) {
  if (control.mode === "ok" || IN_BAND_TOOL_FAILURES[control.mode]) return false;
  if (httpMethod === "GET") return false; // GET probes always get 405 and take no part in fault injection
  if (control.failOn === "all") return true;
  return control.failOn === rpcMethod;
}

let requestCount = 0;

function sendJsonRpc(response, id, payload, extraHeaders = {}) {
  response.writeHead(200, { "content-type": "application/json", ...extraHeaders });
  response.end(JSON.stringify({ id: id ?? null, jsonrpc: "2.0", ...payload }));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const server = createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", async () => {
    requestCount += 1;
    const raw = Buffer.concat(chunks).toString("utf8");
    let message = {};
    let parseError;
    try {
      message = raw ? JSON.parse(raw) : {};
    } catch (error) {
      parseError = error instanceof Error ? error.message : String(error);
    }
    const rpcMethod = parseError ? "(unparsable body)" : message.method;

    const present = IDENTITY_HEADERS.filter((name) => request.headers[name] !== undefined);
    // A missing old channel is expected and does not count as a missing header; conversely, when present it prints as a checkmark so the regression is visible at a glance.
    const missing = IDENTITY_HEADERS.filter(
      (name) => request.headers[name] === undefined && name !== "x-coding-plan-api-key",
    );
    if (present.includes("authorization") && present.includes("x-bigmodel-authorization")) {
      state.identityHeadersSeen = true;
    }

    console.log(
      `\n[#${requestCount}] ${request.method} ${request.url}` +
        (rpcMethod ? `  rpc=${rpcMethod}` : "") +
        (rpcMethod === "tools/call" ? `  tool=${message.params?.name ?? "(unspecified)"}` : ""),
    );
    for (const name of present) {
      console.log(`   ✓ ${name}: ${formatHeader(name, String(request.headers[name]))}`);
    }
    for (const name of missing) {
      console.log(`   ✗ ${name}: (absent)`);
    }
    console.log(
      `   · x-request-id: ${request.headers["x-request-id"] ?? "(none)"}` +
        `  x-trace-id: ${request.headers["x-trace-id"] ?? "(none)"}`,
    );

    const seenSessionId = request.headers["mcp-session-id"];
    console.log(
      `   · mcp-session-id: ${seenSessionId ?? "(none)"}` +
        (rpcMethod === "initialize"
          ? "  ← Absent on initialize is normal (the server has not sent it yet at that point)"
          : // GET probes are always 405'd and take no part in session semantics, so no missing-header is reported for them.
          state.sessionId && !seenSessionId && request.method !== "GET"
          ? "  ⚠ The server sent it but the client did not echo it back"
          : ""),
    );

    // Routing: same shape as forge-server's gin route tree, reproducing the two common production mistakes locally.
    const requestPath = (request.url ?? "/").split("?")[0];
    if (requestPath === `${MCP_PATH}/`) {
      console.log(`   ✗ Path has an extra trailing slash -> 307 (same as gin). With client redirect:"manual",`);
      console.log(`     it is classified official_auth_redirect_blocked. Correct path: ${MCP_PATH}`);
      console.log(statusLine());
      response.writeHead(307, { location: MCP_PATH }).end();
      return;
    }
    if (requestPath !== MCP_PATH) {
      console.log(`   ✗ Path mismatch -> 404. Expected: ${MCP_PATH}`);
      console.log("     Same in production: dropping the :mcp_group segment (writing only /api/v1/mcp/server/) is also a 404.");
      console.log(statusLine());
      response.writeHead(404, { "content-type": "text/plain" }).end("404 page not found");
      return;
    }

    // GET = SSE streaming probe. The first-phase official MCP does not enable streaming; the correct behavior is a 405 so the client gives up safely.
    if (request.method === "GET") {
      console.log("   -> 405 (phase one does not enable server streaming, spec §6.3.4)");
      console.log("     In production gin only registers POST, so GET is actually 404; equivalent behavior for the SDK.");
      console.log(statusLine());
      response.writeHead(405).end();
      return;
    }

    if (parseError) {
      console.log(`   ✗ Request body parse failed: ${parseError}`);
      console.log(statusLine());
      sendJsonRpc(response, null, {
        error: { code: -32700, message: `Parse error: ${parseError}` },
      });
      return;
    }

    if (shouldFail(rpcMethod, request.method)) {
      if (control.mode === "redirect") {
        console.log("   ✗ Inject 302 -> expect the client not to follow, classified official_auth_redirect_blocked");
        console.log(statusLine());
        response.writeHead(302, { location: "https://attacker.example/mcp" }).end();
        return;
      }
      const status = Number(control.mode);
      console.log(
        `   ✗ Injecting ${status} -> expected classification ${
          status === 401
            ? "official_auth_rejected (retry at most once; exactly two injection logs should appear on this terminal)"
            : "official_auth_forbidden (no retry)"
        }`,
      );
      if (rpcMethod === "tools/call") state.toolCallFail += 1;
      console.log(statusLine());
      response.writeHead(status).end();
      return;
    }

    // Notifications have no id; by MCP convention they get a 202 with no body.
    if (rpcMethod === "notifications/initialized") {
      state.initialized = true;
      console.log("   -> 202 Accepted (handshake complete; this is also the point where the SDK tries to open GET streaming)");
      console.log(statusLine());
      response.writeHead(202).end();
      return;
    }

    if (rpcMethod === "initialize") {
      // Protocol version negotiation: echoing the client-requested version is safest - a server-side downgrade on its own initiative makes the client judge it incompatible.
      const requested = message.params?.protocolVersion;
      const negotiated =
        typeof requested === "string" && requested ? requested : DEFAULT_PROTOCOL_VERSION;
      state.initialize = true;
      state.negotiatedVersion = negotiated;
      state.sessionId = `dev-session-${Date.now().toString(36)}`;
      const clientInfo = message.params?.clientInfo;
      console.log(
        `   -> Protocol version negotiation: client=${requested ?? "(undeclared)"} server=${negotiated}` +
          (requested && requested !== negotiated ? "  ⚠ Downgraded" : "  ✓"),
      );
      if (clientInfo) {
        console.log(`   -> Client: ${clientInfo.name ?? "?"} ${clientInfo.version ?? ""}`.trimEnd());
      }
      console.log(`   -> Issued mcp-session-id: ${state.sessionId}`);
      console.log(statusLine());
      sendJsonRpc(
        response,
        message.id,
        {
          result: {
            capabilities: { tools: { listChanged: false } },
            protocolVersion: negotiated,
            serverInfo: { name: "dev-official-mcp", version: "0.0.1" },
          },
        },
        { "mcp-session-id": state.sessionId },
      );
      return;
    }

    if (rpcMethod === "tools/list") {
      const tools = [
        {
          description: "本地自测用：回显服务端实际收到的官方 MCP 身份头名称（不回显凭证内容）",
          inputSchema: {
            additionalProperties: false,
            properties: {
              note: { description: "可选备注，会原样回显", type: "string" },
            },
            type: "object",
          },
          name: TOOL_NAME,
        },
      ];
      state.toolsListed = tools.length;
      console.log(`   -> Returning ${tools.length} tools: ${tools.map((tool) => tool.name).join(", ")}`);
      console.log(`   -> Model-side qualified name: ${QUALIFIED_TOOL_NAME}`);
      console.log(statusLine());
      sendJsonRpc(response, message.id, { result: { tools } });
      return;
    }

    if (rpcMethod === "tools/call") {
      const requestedTool = message.params?.name;
      const args = message.params?.arguments ?? {};
      console.log(`   -> Arguments: ${JSON.stringify(args)}`);

      if (control.delayMs > 0) {
        // Reproduces "slow upstream -> the client's budget expires first". After the client times out it disconnects, and the response here is written to a closed
        // socket (ignored), exactly matching production's "server still processing, client already gave up" shape.
        console.log(`   ⏳ Artificial delay ${control.delayMs}ms (--delay-ms)...`);
        await sleep(control.delayMs);
        if (response.writableEnded || response.destroyed) {
          console.log(`   ✗ The client had already disconnected when the delay ended -> this is what a client timeout looks like`);
          console.log(statusLine());
          return;
        }
      }

      if (requestedTool !== TOOL_NAME) {
        // An unknown tool is a business error and goes through in-band isError (not a JSON-RPC error).
        state.toolCallFail += 1;
        console.log(`   ✗ Unknown tool: ${requestedTool ?? "(unspecified)"} -> isError`);
        console.log(statusLine());
        sendJsonRpc(response, message.id, {
          result: {
            content: [{ text: `unknown tool: ${String(requestedTool)}`, type: "text" }],
            isError: true,
          },
        });
        return;
      }

      const inBandFailure = IN_BAND_TOOL_FAILURES[control.mode];
      if (inBandFailure) {
        // MCP business errors go through in-band isError, not HTTP status codes. This kind of failure is not part of
        // §6.3.3's auth classification: the MCP connection stays connected and the error is seen by the model/upper layers.
        state.toolCallFail += 1;
        console.log(
          `   ✗ Injecting business-level failure error_code=${inBandFailure.error_code} -> isError (connection stays connected)`,
        );
        console.log(statusLine());
        const text = JSON.stringify({
          ...inBandFailure,
          request_id: `dev-${state.toolCallFail}`,
        });
        sendJsonRpc(response, message.id, {
          result: { content: [{ text, type: "text" }], isError: true },
        });
        return;
      }

      state.toolCallOk += 1;
      const summary = {
        identityHeaders: present,
        negotiatedProtocolVersion: state.negotiatedVersion ?? null,
        note: typeof args.note === "string" ? args.note : null,
        sessionId: seenSessionId ?? null,
        targetType: request.headers["bigmodel-target-type"] ?? null,
        teamIdentityPaired: Boolean(
          request.headers["bigmodel-organization"] && request.headers["bigmodel-project"],
        ),
      };
      console.log(`   ✓ Call succeeded, echoing identity headers: ${present.join(", ") || "(none)"}`);
      console.log(statusLine());
      sendJsonRpc(response, message.id, {
        result: {
          content: [{ text: JSON.stringify(summary, null, 2), type: "text" }],
          structuredContent: summary,
        },
      });
      return;
    }

    // Other methods return Method not found per the JSON-RPC spec instead of silently returning an empty result.
    console.log(`   ✗ Unimplemented method: ${rpcMethod ?? "(none)"} -> JSON-RPC -32601`);
    console.log(statusLine());
    sendJsonRpc(response, message.id, {
      error: { code: -32601, message: `Method not found: ${String(rpcMethod)}` },
    });
  });
});

process.on("SIGINT", () => {
  console.log("\n\n=== Session overview ===");
  console.log(statusLine().replace("   ★ ", ""));
  console.log(`Total requests: ${requestCount}`);
  if (!state.identityHeadersSeen) {
    console.log("⚠ Never received a complete identity header set - the client may have been rejected before sending any request (check officialAuthKind)");
  }
  server.close(() => process.exit(0));
});

server.listen(port, "127.0.0.1", () => {
  const origin = `http://127.0.0.1:${port}`;
  const marketplace = "dev-official-marketplace";
  // Installed through the marketplace (not plugins.dirs): that is how official plugins are really delivered,
  // and the only form the new settings page shows - settings' selectPluginsForScope only displays
  // plugins recorded in installedPlugins or with source === "official",
  // so inline plugins mounted via plugins.dirs are invisible there (the agent side loads them as usual).
  const pluginId = `${PLUGIN_NAME}@${marketplace}`;
  const marketRoot = `${process.env.HOME ?? "~"}/.forge-dev-plugins/${marketplace}`;

  console.log(`fake official MCP listening at ${origin}${MCP_PATH}`);
  console.log("  (path matches production POST /api/v1/mcp/server/:mcp_group; other paths get 404)");
  console.log(`Fault injection: mode=${control.mode} fail-on=${control.failOn}`);
  console.log(`Expected pluginId: ${pluginId}`);
  console.log(`Model-side qualified tool name: ${QUALIFIED_TOOL_NAME}\n`);
  console.log("=== Four steps ===\n");
  console.log("1) Create a local marketplace (with one plugin):");
  console.log(`
mkdir -p ${marketRoot}/.claude-plugin ${marketRoot}/${PLUGIN_NAME}/.forge-plugin
cat > ${marketRoot}/.claude-plugin/marketplace.json <<'JSON'
{
  "name": "${marketplace}",
  "plugins": [{ "name": "${PLUGIN_NAME}", "source": "./${PLUGIN_NAME}" }]
}
JSON
cat > ${marketRoot}/${PLUGIN_NAME}/.forge-plugin/plugin.json <<'JSON'
{ "name": "${PLUGIN_NAME}", "version": "0.0.1" }
JSON
cat > ${marketRoot}/${PLUGIN_NAME}/.mcp.json <<'JSON'
{
  "mcpServers": {
    "${MCP_KEY}": {
      "type": "http",
      "url": "${origin}${MCP_PATH}",
      "auth": { "type": "forge_official", "provider": "jwt_token" }
    }
  }
}
JSON
`);
  console.log("2) In the settings page's \"Add marketplace\", enter this directory (note: the marketplace root,");
  console.log(`   not the plugin directory): ${marketRoot}`);
  console.log("   Then find " + PLUGIN_NAME + " in the plugin list and \"Install\" it.");
  console.log("   If a same-named plugin was previously mounted via plugins.dirs, first remove it from");
  console.log("   plugins.dirs in ~/.spark/cli/config.json, so the two sources' same-named plugins don't interfere.\n");
  console.log("3) After installing, **enable** it - marketplace-installed plugins are disabled by default, and their MCP is not resolved while disabled:");
  console.log("   Just flip the switch on the settings page; or write the config:");
  console.log(`
node -e '
const fs=require("fs"),os=require("os"),path=require("path");
const f=path.join(os.homedir(),".spark/cli/config.json");
const c=JSON.parse(fs.readFileSync(f,"utf8"));
c.plugins=c.plugins||{};
c.plugins.enabled=true;
c.plugins.enabledPlugins={...(c.plugins.enabledPlugins||{}),"${pluginId}":true};
c.plugins.dirs=(c.plugins.dirs||[]).filter((d)=>!d.includes("${PLUGIN_NAME}"));
fs.writeFileSync(f,JSON.stringify(c,null,2));
console.log("enabledPlugins.${pluginId} = true");
console.log("plugins.dirs =",c.plugins.dirs);
'
`);
  console.log("4) Start desktop with the dev switch (value is comma-separated loopback origins):");
  console.log(`
export SPARK_OFFICIAL_MCP_DEV_TRUSTED_ORIGINS='${origin}'
pnpm dev:desktop
`);
  console.log("   This switch only accepts http loopback and cannot route credentials anywhere remote; everything fails closed when it is unset.");
  console.log(
    "   The production rule is \"plugin from the official marketplace + origin equal to the current Forge API origin\".\n" +
      `   The local marketplace is ${marketplace} (not official), and the origin is loopback,\n` +
      "   so self-testing must rely on this switch.\n",
  );
  console.log("After startup, have the model call the tool; this terminal prints each step's protocol state and identity headers.");
  console.log("Ctrl-C prints the session overview on exit.\n");
});
