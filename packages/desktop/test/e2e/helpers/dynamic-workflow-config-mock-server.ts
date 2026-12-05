import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { SPARK_DYNAMIC_WORKFLOW_MODE_ENV, type DynamicWorkflowMode } from "@spark/shared";

/**
 * The case-local config gateway for the dynamic workflow gray release (docs/dynamic-workflow/launch.md, "Gray release: the `dynamicWorkflow` feature key").
 * The Host reads `data.configs.dynamicWorkflow.mode` from `/api/v1/client/configs`;
 * here a tier is picked by spec filename and this one key of the shared fixture is rewritten, the other keys passed through as-is.
 *
 * Only the server-side key is mocked, not the SPARK_DYNAMIC_WORKFLOW_MODE local override: what DWG-08 verifies is exactly
 * the "the server decides" chain, and the override would short-circuit it.
 */
const DISABLED_SPEC_FRAGMENT = "conversation-session-dynamic-workflow-gray-disabled";
const ALWAYS_ON_SPEC_FRAGMENT = "conversation-session-dynamic-workflow-gray-always-on";
const ON_DEMAND_SPEC_FRAGMENT = "conversation-session-dynamic-workflow-gray-on-demand";
const FETCH_FAILED_SPEC_FRAGMENT = "conversation-session-dynamic-workflow-gray-fetch-failed";

/**
 * The three mode tiers are issued with a server success response; the `fetchFailed` tier makes client/configs return HTTP 500,
 * verifying "load on demand on request failure" (DWG-24), distinct from the disabled tier's "succeeds but does not issue the key".
 */
export type DynamicWorkflowConfigMockScenario = DynamicWorkflowMode | "fetchFailed";

export interface DynamicWorkflowConfigMockServer {
  baseUrl: string;
  scenario: DynamicWorkflowConfigMockScenario;
  stop(): Promise<void>;
}

/** The observation endpoint the gray-release spec reads from the mock gateway, proving the Host really asked this server. */
export const DYNAMIC_WORKFLOW_CONFIG_MOCK_STATUS_PATH = "/__dwg/status";

export interface DynamicWorkflowConfigMockStatus {
  scenario: DynamicWorkflowConfigMockScenario;
  /** The mode this tier actually issues; the `disabled` tier does not issue the key and the `fetchFailed` tier does not respond successfully, so both are null. */
  mode: DynamicWorkflowMode | null;
  configRequests: number;
}

export function resolveDynamicWorkflowConfigMockScenario(
  specs: readonly string[],
): DynamicWorkflowConfigMockScenario | null {
  const disabled = specs.some((spec) => spec.includes(DISABLED_SPEC_FRAGMENT));
  // Bug cause: the hub case depends on the enabled state, and without the config prerequisite declared it hits the real gray release's disabled.
  // Shares the server-side fixture with the gray-release positive cases, not using a local override to bypass the Host's decision.
  const alwaysOn = specs.some(
    (spec) =>
      spec.includes(ALWAYS_ON_SPEC_FRAGMENT) ||
      spec.endsWith("conversation-session-dynamic-workflow-holes.test.ts") ||
      // PLUS05 explicitly requires a catalog containing workflow as a prerequisite and cannot depend on the online gray-release value.
      spec.endsWith("conversation-session-plus-menu.test.ts") ||
      spec.replaceAll("\\", "/").split("/").at(-1) === "automations-workflows-hub.test.ts",
  );
  const onDemand = specs.some((spec) => spec.includes(ON_DEMAND_SPEC_FRAGMENT));
  const fetchFailed = specs.some((spec) => spec.includes(FETCH_FAILED_SPEC_FRAGMENT));
  if ([disabled, alwaysOn, onDemand, fetchFailed].filter(Boolean).length > 1) {
    // The tiers are distinguished by the same endpoint origin and cannot coexist in one worker;
    // rather than silently picking one and turning assertions into false positives, fail in beforeSession.
    throw new Error(
      "Dynamic workflow gray E2E: disabled、alwaysOn、onDemand 与 fetchFailed spec 必须分属不同 worker，不能共享一个 mock 网关",
    );
  }
  if (fetchFailed) return "fetchFailed";
  if (disabled) return "disabled";
  if (onDemand) return "onDemand";
  if (alwaysOn) return "alwaysOn";
  return null;
}

export function applyDynamicWorkflowConfigMockEnv(
  environment: Record<string, string | undefined>,
  baseUrl: string,
): void {
  environment.SPARK_BASE_URL = baseUrl;
  environment.SPARK_TEST_BASE_URL = baseUrl;
  environment.SPARK_ENDPOINT_ORIGIN = baseUrl;
  // Under the unpackaged dev tier, Main passes a legal SPARK_DYNAMIC_WORKFLOW_MODE from the developer shell through to the Host
  // (docs/dynamic-workflow/launch.md, "The local override"), which would override this case's server-side decision.
  // A worker process runs one spec file per round, so deleting it directly here is fine; no backfill needed.
  delete environment[SPARK_DYNAMIC_WORKFLOW_MODE_ENV];
}

export function clearDynamicWorkflowConfigMockEnv(
  environment: Record<string, string | undefined>,
  baseUrl: string,
): void {
  for (const key of ["SPARK_BASE_URL", "SPARK_TEST_BASE_URL", "SPARK_ENDPOINT_ORIGIN"] as const) {
    if (environment[key] === baseUrl) {
      delete environment[key];
    }
  }
}

export async function startDynamicWorkflowConfigMockServer(
  scenario: DynamicWorkflowConfigMockScenario,
): Promise<DynamicWorkflowConfigMockServer> {
  // client/configs is a config source shared by multiple startup features; only the dynamicWorkflow key is changed, the rest keep the complete
  // fixture, avoiding unrelated consumers such as the plan static catalog entering a wrong downgrade in E2E.
  const clientConfigFixtureUrl = new URL(
    "../fixtures/coding-plan-client-configs.json",
    import.meta.url,
  );
  const clientConfigPayload = JSON.parse(
    await readFile(clientConfigFixtureUrl, "utf8"),
  ) as DynamicWorkflowClientConfigFixture;
  if (scenario !== "disabled" && scenario !== "fetchFailed") {
    clientConfigPayload.data.configs.dynamicWorkflow = { mode: scenario };
  } else {
    // The disabled tier takes the "server succeeds but does not issue the key" path: this is the real shape of turning off a gray release online,
    // and writing mode:"disabled" explicitly would mask regressions in missing-key resolution (fail-closed).
    delete clientConfigPayload.data.configs.dynamicWorkflow;
  }
  const mode =
    scenario === "fetchFailed"
      ? null
      : (clientConfigPayload.data.configs.dynamicWorkflow?.mode ?? null);

  let configRequests = 0;
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (request.method === "GET" && url.pathname === DYNAMIC_WORKFLOW_CONFIG_MOCK_STATUS_PATH) {
      sendJson(response, {
        configRequests,
        mode,
        scenario,
      } satisfies DynamicWorkflowConfigMockStatus);
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/v1/client/configs") {
      configRequests += 1;
      if (scenario === "fetchFailed") {
        // Simulate an API error: the Host's getClientConfigs throws, taking the "request failed" branch instead of the missing-key branch.
        sendJson(response, { code: 500, data: null, msg: "E2E_DWF_GRAY fetch failed" }, 500);
        return;
      }
      sendJson(response, clientConfigPayload);
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/v1/zcode-plan/billing/balance") {
      // Gray-release E2E does not verify plans; return a legal "plan-free" snapshot, avoiding unrelated 404s from the shared endpoint.
      sendJson(response, {
        code: 0,
        data: { balances: [], plans: [] },
        msg: "",
        success: true,
      });
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/v2/releases/latest") {
      // provider preset sync shares the endpoint with client/configs; return a fixed config_version,
      // letting it keep reusing the local fixture instead of waiting for a remote timeout because of the gray-release mock.
      sendJson(response, {
        config_version: "0.0.13",
        version: "0.25.1",
      });
      return;
    }

    sendJson(
      response,
      {
        code: 404,
        data: null,
        msg: `Unhandled dynamic workflow gray E2E path: ${request.method} ${url.pathname}`,
      },
      404,
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Dynamic workflow gray E2E mock server did not bind to a TCP port");
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    scenario,
    stop: async () => {
      server.close();
      server.closeAllConnections();
      await once(server, "close");
    },
  };
}

interface DynamicWorkflowClientConfigFixture {
  data: {
    configs: Record<string, unknown> & {
      dynamicWorkflow?: {
        mode: DynamicWorkflowMode;
      };
    };
  };
}

function sendJson(response: ServerResponse, payload: unknown, statusCode = 200): void {
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(payload));
}
