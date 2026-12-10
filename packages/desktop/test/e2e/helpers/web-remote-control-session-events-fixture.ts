import { resolve } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createFakeRelayV2 } from "@spark/shared/testing/fake-relay-v2";
import { CODING_PLAN_TEAM_MOCK_BASE_URL_ENV } from "#e2e/helpers/coding-plan-mock-env";

export const WEB_REMOTE_CONTROL_FIXTURE_CREDENTIALS = {
  "oauth:active_provider": "zai",
  "oauth:zai:access_token": "mock-token",
  "oauth:zai:user_info": JSON.stringify({
    id: "zcode-e2e-user",
    username: "ZCode E2E",
    displayName: "ZCode E2E",
  }),
  zcodejwttoken: "mock-token",
};

/** Single-window real OAuth owner -> RPC -> renderer -> Main regression; only the external relay is replaced. */
export async function prepareWebRemoteControlSessionEventsFixture(options: {
  credentialsFile: string;
  settingsFile: string;
  workspacePath: string;
  webUrl?: string;
  mobilePush?: boolean;
  additionalRelayUsers?: Record<string, string>;
  /** The workspace where remote control was last enabled; defaults to the workspacePath restored after startup. */
  lastEnabledWorkspacePath?: string;
  regionalDesktop?: boolean;
}): Promise<() => Promise<void>> {
  let linkedProfileEnabled = false;
  // Public configs appended by the case via /__e2e/client-configs (e.g. draft model migration rules) are merged only into client/configs.
  let extraClientConfigs: Record<string, unknown> = {};
  const relay = await createFakeRelayV2({
    users: {
      "mock-token": "zcode-e2e-user",
      ...(options.regionalDesktop ? { "mobile-own-token": "zcode-e2e-user" } : {}),
      ...options.additionalRelayUsers,
    },
    onHttp: (call) => {
      if (call.path === "/__e2e/client-configs" && call.method === "POST") {
        const configs = (call.body as { configs?: unknown } | undefined)?.configs;
        if (!configs || typeof configs !== "object" || Array.isArray(configs))
          return { status: 400, body: { code: 400, msg: "configs must be an object" } };
        extraClientConfigs = configs as Record<string, unknown>;
        return { status: 200, body: { ok: true } };
      }
      if (call.path === "/__e2e/linked-profile") {
        linkedProfileEnabled = true;
        return { status: 200, body: { ok: true } };
      }
      if (linkedProfileEnabled && call.path === "/api/v1/oauth/profile")
        return {
          status: 200,
          body: {
            code: 0,
            data: {
              user: { user_id: "zcode-e2e-user", name: "ZCode E2E" },
              bigmodel: { customer_id: "associated-customer", access_token: "linked-refreshed" },
            },
          },
        };

      if (options.mobilePush && call.path === "/api/v1/remote/notification/status")
        return {
          status: 200,
          body: {
            code: 0,
            data: { protocol_version: 1, event_transport: "http", status: "available" },
          },
        };
      // The receipt event_id must echo the event in the request, or Main will not judge the report accepted.
      if (
        options.mobilePush &&
        call.method === "POST" &&
        call.path === "/api/v1/remote/notification/events"
      ) {
        const event = (call.body as { event?: { event_id?: string } } | undefined)?.event;
        return {
          status: 200,
          body: { code: 0, msg: "", data: { event_id: event?.event_id, status: "accepted" } },
        };
      }
      if (options.mobilePush && call.path === "/__e2e/push")
        return {
          status: 200,
          body: {
            messages: relay.messages,
            queries: relay.httpCalls.filter((x) => x.path === "/api/v1/remote/notification/status")
              .length,
            // Only records notification reports; used to assert no requests go out while the switch is off and only new events are reported after it turns on.
            notifications: relay.httpCalls
              .filter((x) => x.method === "POST" && x.path === "/api/v1/remote/notification/events")
              .map((x) => x.body),
          },
        };
      if (call.path.startsWith("/api/v1/remote/")) return;
      // The full workspace reads recommended scenarios; a config object cannot pose as the scenario array, or the real home page render crashes.
      if (call.path === "/api/v1/client/scenes")
        return { status: 200, body: { code: 0, msg: "", data: [] } };
      if (options.webUrl && !call.path.includes("config"))
        return {
          status: 503,
          body: { code: 503, msg: "not configured in mobile file-navigation fixture" },
        };
      return {
        status: 200,
        body: {
          code: 0,
          data: {
            configs: call.path === "/api/v1/client/configs" ? { ...extraClientConfigs } : {},
            builtinModels: [],
            config_version: "session-events",
          },
        },
      };
    },
  });
  const envPatch = {
    // Account background requests must also go through loopback; synthetic credentials sent to the default business API trigger a 401 and an early logout.
    ...(options.webUrl ? { VITE_SPARK_E2E_STORE_BRIDGE: "1" } : {}),
    ZAI_BUSINESS_BASE_URL: relay.httpUrl,
    // Bug cause: team-plan cases like Highspeed also reuse this phone fixture, and the team mock already takes over the BigModel business API;
    // unconditionally repointing to the relay would give the team entry validation a 503 and leave the model menu without a team row. Both are local loopbacks.
    ...(process.env[CODING_PLAN_TEAM_MOCK_BASE_URL_ENV]
      ? {}
      : { BIGMODEL_API_BASE_URL: relay.httpUrl }),
    SPARK_E2E_REMOTE_AUTH_GATE_URL: relay.httpUrl,
    SPARK_BASE_URL: relay.httpUrl,
    SPARK_ENDPOINT_ORIGIN: relay.httpUrl,
    SPARK_TEST_BASE_URL: relay.httpUrl,
    SPARK_WEB_REMOTE_CONTROL_RELAY_WS_URL: relay.wsUrl,
    SPARK_WEB_REMOTE_CONTROL_URL: options.webUrl ?? `${relay.httpUrl}/remote/v4`,
  };
  const previous = Object.fromEntries(Object.keys(envPatch).map((key) => [key, process.env[key]]));
  Object.assign(process.env, envPatch);
  const webPort = options.webUrl ? new URL(options.webUrl).port : undefined;
  // The phone entry and the desktop relay must connect to the same isolated service, not inherit the dev server's live proxy.
  const web = options.webUrl
    ? spawn(
        process.execPath,
        [
          resolve(import.meta.dirname, "../../../scripts/e2e-mobile-web-server.mjs"),
          webPort || "5173",
        ],
        {
          cwd: resolve(import.meta.dirname, "../../../../../packages/web"),
          // Cause: the wdio CLI injects FORCE_COLOR="0"/"1" into workers, and picocolors treats any non-empty value as on,
          // so vite colors the port into `127.0.0.1:\x1b[1m5173`, the readiness match below never succeeds, and the worker waits forever.
          // NO_COLOR wins over FORCE_COLOR, keeping the readiness line plain text.
          env: { ...process.env, NO_COLOR: "1" },
          stdio: ["ignore", "pipe", "pipe"],
        },
      )
    : undefined;
  if (web) {
    await new Promise<void>((resolveReady, reject) => {
      web.once("error", reject);
      web.once("exit", (code) =>
        reject(new Error(`Mobile Web fixture exited before ready: ${code}`)),
      );
      web.stdout.on("data", (chunk) => {
        const origin = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/u)?.[0];
        // Vite's reload notifications go to stdout; reading only ready used to lose the source of phone operation interruptions.
        // Keep only the dev server lifecycle; business or pairing data from the page console is not forwarded.
        for (const line of String(chunk).split("\n")) {
          if (line.includes("[vite]") && !line.includes("[console."))
            process.stderr.write(`[mobile-web-fixture] ${line}\n`);
        }
        if (!origin) return;
        // A standalone fixture may dodge an occupied port, so phone pairing must use the port Vite actually listens on.
        process.env.SPARK_WEB_REMOTE_CONTROL_URL = new URL(
          new URL(options.webUrl!).pathname,
          origin,
        ).href;
        resolveReady();
      });
      web.stderr.on("data", (chunk) => process.stderr.write(chunk));
    });
  }
  const desktopCredentials = options.regionalDesktop
    ? {
        "oauth:active_provider": "zai_cn",
        "oauth:session_revision": "cn-mobile-initial",
        "oauth:zai_cn:access_token": "cn-upstream-not-relay",
        "oauth:zai_cn:user_info": JSON.stringify({ user_id: "zcode-e2e-user", name: "ZCode E2E" }),
        "oauth:linked_bigmodel": JSON.stringify({
          userId: "zcode-e2e-user",
          customerId: "associated-customer",
          accessToken: "linked-before",
        }),
        zcodejwttoken: "mock-token",
      }
    : WEB_REMOTE_CONTROL_FIXTURE_CREDENTIALS;
  await writeFile(options.credentialsFile, JSON.stringify(desktopCredentials), { mode: 0o600 });
  const settings = JSON.parse(await readFile(options.settingsFile, "utf8"));
  await writeFile(
    options.settingsFile,
    JSON.stringify({
      ...settings,
      sparkEndpointOrigin: relay.httpUrl,
      webRemoteControlLastEnabledContext: options.mobilePush
        ? undefined
        : { workspacePath: options.lastEnabledWorkspacePath ?? options.workspacePath },
    }),
  );
  return async () => {
    if (web && web.exitCode === null) {
      const exited = once(web, "exit");
      web.kill();
      await exited;
    }
    await relay.close();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}
