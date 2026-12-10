import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { prepareWebRemoteControlSessionEventsFixture } from "./web-remote-control-session-events-fixture.js";

/** Observe the not-logged-in gate and the login start after a remote-control 401; does not simulate auth success. */
export async function prepareWebRemoteControlAuthGateFixture(options: {
  specs: string[];
  credentialsFile: string;
  settingsFile: string;
  workspacePath: string;
  webUrl?: string;
}): Promise<(() => Promise<void>) | null> {
  if (
    options.specs.some(
      (spec) =>
        spec.endsWith("conversation-session-virtual-project-mobile.test.ts") ||
        spec.endsWith("conversation-session-project-new-order-mobile.test.ts") ||
        spec.endsWith("conversation-session-archive-management.test.ts") ||
        spec.endsWith("app-control-explicit-navigation.test.ts") ||
        spec.endsWith("app-control-cross-project-search.test.ts") ||
        spec.endsWith("app-control-session-lifecycle.test.ts") ||
        spec.endsWith("conversation-session-composer-settlement.test.ts") ||
        spec.endsWith("conversation-session-switch-stability.test.ts") ||
        spec.endsWith("conversation-session-new-task-missing-root-mobile.test.ts") ||
        spec.endsWith("conversation-session-draft-model-migration-mobile.test.ts") ||
        spec.endsWith("command-center-history-search.test.ts") ||
        spec.endsWith("conversation-session-web-remote-terminal.test.ts") ||
        spec.endsWith("conversation-session-web-remote-terminal-ssh.test.ts") ||
        spec.endsWith("conversation-session-archive-management.test.ts") ||
        spec.endsWith("conversation-session-runtime-restart.test.ts") ||
        spec.endsWith("conversation-session-fork-cold-start-membership.test.ts") ||
        spec.endsWith("conversation-session-background.test.ts") ||
        spec.endsWith("conversation-session-shared-cli.test.ts") ||
        spec.endsWith("conversation-session-queue-edit-freeze-mobile.test.ts") ||
        // The remote batch runner's HOME has no login state; reuse the local account/relay to avoid getting stuck at the pairing-link gate.
        spec.endsWith("conversation-session-r3-mobile.test.ts") ||
        spec.endsWith("conversation-session-r3-mobile-permission.test.ts") ||
        spec.endsWith("conversation-session-r3-mobile-startup-restore.test.ts") ||
        spec.endsWith("conversation-session-project-management.test.ts") ||
        spec.endsWith("conversation-session-r3-soak-dual.test.ts") ||
        spec.endsWith("conversation-session-web-remote-project-directory.test.ts") ||
        spec.endsWith("conversation-session-remote-draft-prewarm.test.ts") ||
        spec.endsWith("conversation-session-web-remote-recovery.test.ts") ||
        spec.endsWith("conversation-session-web-remote-unread.test.ts") ||
        spec.endsWith("conversation-session-web-remote-unread-ssh.test.ts") ||
        spec.endsWith("conversation-session-workspace-mcp-trust.test.ts") ||
        spec.endsWith("conversation-session-id-compatibility.test.ts") ||
        spec.endsWith("conversation-session-status-panel-inline-layout.test.ts") ||
        spec.endsWith("conversation-session-background-history-layout.test.ts") ||
        spec.endsWith("conversation-session-v4-queue.test.ts") ||
        spec.endsWith("conversation-session-v4-composer-toolbar.test.ts") ||
        spec.endsWith("conversation-session-highspeed-card.test.ts") ||
        spec.endsWith("conversation-session-gen-ui-context.test.ts") ||
        spec.endsWith("conversation-session-v4-session-action-locks.test.ts") ||
        spec.endsWith("conversation-session-assistant-block-order.test.ts") ||
        spec.endsWith("conversation-session-hooks-mobile.test.ts") ||
        // HK19: the Workspace Hook trust row on the phone remote-control settings page; both pairing ends need the same test login state.
        spec.endsWith("conversation-session-hook-trust.test.ts") ||
        spec.endsWith("conversation-session-pdf-preview-mobile.test.ts") ||
        spec.endsWith("conversation-session-mcp-async-startup-wait.test.ts") ||
        // PLM-EXT-P3C: messages sent by an extension also show 「来自插件」 ("from a plugin") on the phone.
        spec.endsWith("plugin-extension-sessions-write.test.ts"),
    )
  )
    return prepareWebRemoteControlSessionEventsFixture({
      ...options,
      // The Highspeed preparation stage replaces login credentials; both pairing ends still map to the same test user.
      additionalRelayUsers: options.specs.some((spec) =>
        spec.endsWith("conversation-session-highspeed-card.test.ts"),
      )
        ? { "e2e-highspeed-forge-jwt": "forge-e2e-user" }
        : undefined,
      // The new regression uses its own port; existing phone cases keep the fixed entry.
      webUrl:
        options.webUrl ??
        (options.specs.some(
          (spec) =>
            spec.endsWith("conversation-session-web-remote-terminal.test.ts") ||
            spec.endsWith("conversation-session-web-remote-terminal-ssh.test.ts") ||
            spec.endsWith("conversation-session-archive-management.test.ts") ||
            spec.endsWith("conversation-session-composer-settlement.test.ts") ||
            spec.endsWith("conversation-session-switch-stability.test.ts") ||
            spec.endsWith("conversation-session-runtime-restart.test.ts") ||
            spec.endsWith("conversation-session-fork-cold-start-membership.test.ts") ||
            spec.endsWith("conversation-session-background.test.ts") ||
            spec.endsWith("conversation-session-shared-cli.test.ts") ||
            spec.endsWith("conversation-session-queue-edit-freeze-mobile.test.ts") ||
            spec.endsWith("conversation-session-status-panel-inline-layout.test.ts") ||
            spec.endsWith("conversation-session-background-history-layout.test.ts") ||
            spec.endsWith("conversation-session-v4-queue.test.ts") ||
            spec.endsWith("conversation-session-v4-composer-toolbar.test.ts") ||
            spec.endsWith("conversation-session-highspeed-card.test.ts") ||
            spec.endsWith("conversation-session-r3-mobile-startup-restore.test.ts") ||
            spec.endsWith("conversation-session-project-management.test.ts") ||
            spec.endsWith("conversation-session-new-task-missing-root-mobile.test.ts") ||
            spec.endsWith("conversation-session-draft-model-migration-mobile.test.ts") ||
            spec.endsWith("conversation-session-v4-session-action-locks.test.ts") ||
            spec.endsWith("conversation-session-hooks-mobile.test.ts") ||
            spec.endsWith("conversation-session-hook-trust.test.ts") ||
            spec.endsWith("conversation-session-pdf-preview-mobile.test.ts") ||
            spec.endsWith("plugin-extension-sessions-write.test.ts"),
        )
          ? "http://127.0.0.1:0/remote/v4"
          : "http://127.0.0.1:5173/remote/v4"),
    });
  if (options.specs.some((spec) => spec.endsWith("web-remote-control-regional-login.test.ts")))
    return prepareWebRemoteControlSessionEventsFixture({
      ...options,
      regionalDesktop: true,
      webUrl: "http://127.0.0.1:0/remote/v4",
    });
  if (options.specs.some((spec) => spec.endsWith("mobile-event-push.test.ts")))
    return prepareWebRemoteControlSessionEventsFixture({ ...options, mobilePush: true });
  if (options.specs.some((spec) => spec.endsWith("web-remote-control-session-events.test.ts")))
    return prepareWebRemoteControlSessionEventsFixture(options);
  if (options.specs.some((spec) => spec.endsWith("web-remote-control-startup-restore.test.ts")))
    return prepareWebRemoteControlSessionEventsFixture({
      ...options,
      // Remote control was last enabled in another project; restart only restores the active workspacePath, and that project is not in the window.
      lastEnabledWorkspacePath: `${options.workspacePath}-previous`,
    });
  if (!options.specs.some((spec) => spec.endsWith("web-remote-control-auth-gate.test.ts")))
    return null;
  const evidence = { remoteHttp: 0, wsUpgrades: 0, oauthProviders: [] as string[] };
  const server = createServer(async (request, response) => {
    const path = new URL(request.url ?? "/", "http://fixture").pathname;
    response.setHeader("content-type", "application/json");
    if (path === "/__e2e/status") {
      response.end(JSON.stringify(evidence));
      return;
    }
    // The scenario interface requires an array; a config object crashes the draft component calling find, masking the real login gate.
    if (path === "/api/v1/client/scenes") {
      response.end(JSON.stringify({ code: 0, data: [] }));
      return;
    }
    if (path.startsWith("/api/v1/remote/")) {
      evidence.remoteHttp += 1;
      response.writeHead(401);
      response.end('{"code":401}');
      return;
    }
    if (path === "/api/v1/oauth/cli/init") {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { provider: string };
      evidence.oauthProviders.push(body.provider);
      response.end(
        JSON.stringify({
          code: 0,
          data: {
            authorize_url: "https://example.com/authorize?state=remote-auth-gate",
            expires_at: Math.floor(Date.now() / 1000) + 300,
            flow_id: "remote-auth-gate",
            poll_interval_sec: 1,
          },
        }),
      );
      return;
    }
    if (path === "/api/v1/oauth/cli/poll/remote-auth-gate") {
      response.end('{"code":0,"data":{"status":"pending"}}');
      return;
    }
    response.end(
      JSON.stringify({
        code: 0,
        data: { configs: {}, builtinModels: [], config_version: "auth-gate" },
      }),
    );
  });
  server.on("upgrade", (_request, socket) => {
    evidence.wsUpgrades += 1;
    socket.destroy();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("缺少远控门禁 fixture 端口");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const envPatch = {
    // A cached account triggers a standalone business API; it must be isolated the same way, or synthetic credentials get a live 401 and log out early.
    ZAI_BUSINESS_BASE_URL: baseUrl,
    SPARK_E2E_REMOTE_AUTH_GATE_URL: baseUrl,
    SPARK_BASE_URL: baseUrl,
    SPARK_ENDPOINT_ORIGIN: baseUrl,
    SPARK_TEST_BASE_URL: baseUrl,
    SPARK_WEB_REMOTE_CONTROL_RELAY_WS_URL: `${baseUrl.replace("http:", "ws:")}/api/v1/remote/ws2`,
    SPARK_WEB_REMOTE_CONTROL_URL: `${baseUrl}/remote/v4`,
  };
  const previous = Object.fromEntries(Object.keys(envPatch).map((key) => [key, process.env[key]]));
  Object.assign(process.env, envPatch);
  await writeFile(options.credentialsFile, "{}", { mode: 0o600 });
  const settings = JSON.parse(await readFile(options.settingsFile, "utf8"));
  await writeFile(
    options.settingsFile,
    JSON.stringify({
      ...settings,
      sparkEndpointOrigin: baseUrl,
      webRemoteControlLastEnabledContext: { workspacePath: options.workspacePath },
    }),
  );
  return async () => {
    const closed = new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    server.closeAllConnections();
    await closed;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}
