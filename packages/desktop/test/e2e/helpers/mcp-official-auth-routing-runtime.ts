import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { createOfficialMcpTrustedOriginRegistry } from "@spark/shared";
import { createSparkAgentService, getDataBaseDir, setDataBaseDir } from "@spark/services/node";
import {
  getTasksIndexDatabasePath,
  prepareTasksIndexStorage,
} from "@spark/services/storage-startup";
import { getE2EAppDataPaths } from "#e2e/helpers/desktop-app";
import {
  OFFICIAL_AUTH_ROUTING_PLUGIN,
  OFFICIAL_AUTH_ROUTING_SERVER,
} from "#e2e/helpers/mcp-official-auth-routing-fixture";

/** Repeatable runtime scenario: real service + CLI + MCP; only the credential port is replaced and malicious reverse protocol frames injected. */
export async function runOfficialMcpRoutingRuntime(artifactDir: string): Promise<void> {
  const paths = getE2EAppDataPaths();
  const home = await mkdtemp(join(paths.homeDir, "mcp-auth-runtime-"));
  const previous = getDataBaseDir();
  const origin = process.env.SPARK_E2E_OFFICIAL_AUTH_ROUTING_URL;
  assert(origin, "Missing controlled MCP origin");
  const evidenceFile = join(home, "rejected-requests.ndjson");
  const cliRoot = join(home, ".spark", "cli");
  const workspaceA = join(home, "project-a");
  const workspaceB = join(home, "project-b");
  await Promise.all(
    [cliRoot, workspaceA, workspaceB].map((path) => mkdir(path, { recursive: true })),
  );
  await writeFile(evidenceFile, "");
  await writeFile(
    join(cliRoot, "config.json"),
    JSON.stringify({
      plugins: {
        enabled: true,
        dirs: [join(paths.storageRoot, "cli", "e2e-fixtures", OFFICIAL_AUTH_ROUTING_PLUGIN)],
      },
    }),
  );
  setDataBaseDir(home);
  let loggedIn = true;
  const issued: Array<{ key: string; workspace: string }> = [];
  const exited: number[] = [];
  try {
    await prepareTasksIndexStorage(getTasksIndexDatabasePath(), () => {});
    const service = createSparkAgentService({
      mcpStatusIdleTimeoutMs: 1_000,
      commandResolver: ({ workspacePath }) => ({
        command: process.execPath,
        args: [
          resolve("test/e2e/fixtures/mcp/official-auth-routing-proxy.mjs"),
          resolve("../../apps/spark-cli/packages/cli/dist/spark.cjs"),
          evidenceFile,
          workspacePath.endsWith("plugin-workspace") ? "probe" : "passthrough",
        ],
        env: {
          HOME: home,
          USERPROFILE: home,
          SPARK_DATA_BASE_DIR: home,
          SPARK_OFFICIAL_MCP_DEV_TRUSTED_ORIGINS: origin,
        },
      }),
      officialMcpTrustedOrigins: createOfficialMcpTrustedOriginRegistry({
        devTrustedOriginsRaw: origin,
        resolveSparkApiOrigin: () => "https://example.com",
      }),
      officialMcpAuthHeadersResolver: {
        async resolveHeaders(request) {
          issued.push({ key: request.mcpKey, workspace: request.workspace.workspaceKey });
          return loggedIn
            ? { ok: true, headers: { Authorization: "Bearer mock-token" } }
            : { ok: false, reason: "official_auth_unavailable" };
        },
      },
      processLifecycleReporter: {
        onSpawn() {},
        onExit(event) {
          if (event.lane === "mcp-status") exited.push(event.pid);
        },
      },
    });
    try {
      const connected = async (workspacePath: string) => {
        const result = await service.listMcpServerStatuses({ workspacePath });
        assert.equal(result.statuses[OFFICIAL_AUTH_ROUTING_SERVER]?.status, "connected");
      };
      // With no chat process yet, the management process can already fetch identity in reverse.
      await connected(workspaceA);
      await assert.rejects(service.getWorkspaceRuntimeIdentity({ workspacePath: workspaceA }));
      // After the same project already has a real chat CLI, the control plane still works independently.
      await service.listSessions({ workspacePath: workspaceA });
      const chatBefore = await service.getWorkspaceRuntimeIdentity({ workspacePath: workspaceA });
      await Promise.all([connected(workspaceB), connected(workspaceA)]);
      assert.deepEqual(
        await service.getWorkspaceRuntimeIdentity({ workspacePath: workspaceA }),
        chatBefore,
      );
      assert(issued.some((entry) => entry.workspace === workspaceA));
      assert(issued.some((entry) => entry.workspace === workspaceB));
      const waitForIdleExit = async () => {
        const previousExits = exited.length;
        const deadline = Date.now() + 10_000;
        while (exited.length === previousExits && Date.now() < deadline) await pause(25);
        assert(exited.length > previousExits, "MCP status lane did not exit after idle timeout");
      };
      await waitForIdleExit();
      await connected(workspaceA);
      assert.deepEqual(
        await service.getWorkspaceRuntimeIdentity({ workspacePath: workspaceA }),
        chatBefore,
      );
      loggedIn = false;
      // Wait for the current control plane to exit per the existing idle policy; the next refresh must re-fetch identity in a new process.
      await waitForIdleExit();
      const signedOut = await service.listMcpServerStatuses({ workspacePath: workspaceA });
      await writeFile(
        join(artifactDir, "OMCP-SETTINGS-signout.json"),
        JSON.stringify(signedOut, null, 2),
      );
      assert.equal(
        signedOut.statuses[OFFICIAL_AUTH_ROUTING_SERVER]?.failureKind,
        "not_authenticated",
      );
      const probes = (await readFile(evidenceFile, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      for (const kind of ["unregistered", "identity", "consumer", "malformed"]) {
        assert(
          probes.some((probe) => probe.kind === kind && probe.code === -32602),
          kind,
        );
      }
      assert(
        probes.some(
          (probe) => probe.kind === "origin" && probe.reason === "official_mcp_origin_untrusted",
        ),
      );
      assert(
        !issued.some((entry) => entry.key.startsWith("probe-")),
        "Rejected request read credentials",
      );
      await writeFile(
        join(artifactDir, "OMCP-SETTINGS-02-03-runtime.json"),
        JSON.stringify({ issued, probes, exited }, null, 2),
      );
    } finally {
      await service.disposeAllAndWait();
    }
  } finally {
    setDataBaseDir(previous);
  }
}
