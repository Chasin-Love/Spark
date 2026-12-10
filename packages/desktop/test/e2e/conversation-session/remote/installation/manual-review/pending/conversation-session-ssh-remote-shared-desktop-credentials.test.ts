import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseRemoteWorkspaceIdentity } from "@spark/shared";

import * as v4 from "#e2e/helpers/v4-conversation";
import * as ssh from "#e2e/helpers/ssh-remote-p0";
import * as app from "#e2e/helpers/desktop-app";
import * as provider from "#e2e/helpers/custom-openai-provider";
import * as models from "#e2e/helpers/upstream-provider";
import * as network from "#e2e/helpers/conversation-session-network";

// ZCT-2120452663971209216: the remote shares ~/.spark/v2 with the same user's Desktop, and Desktop has already
// pinned the credential store to the system store source. Before the fix the Server Core could only read Desktop's system keys (the container has no Secret Service),
// and failed to start; after the fix the Server uses its own store at <server-root>/credentials/, and the shared store stays unchanged.
const marker = "E2E_R3_SSH_SHARED_CRED";
const providerId = "e2e-r3-ssh-shared-cred";
const providerName = "R3 SSH Shared Credentials";
const modelId = "e2e-r3-ssh-shared-cred-model";
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/r3-ssh-shared-desktop-credentials",
);
const SHARED_DIR = '"$HOME/.spark/v2"';
const SERVER_CREDENTIALS_DIR = '"$HOME/.spark/server/credentials"';
// Synthetic Desktop system store ciphertext, used only to make the shared store appear "pinned to os", containing no real credentials.
const SHARED_DESKTOP_RECORD =
  '{"e2e:shared-desktop-sentinel":"enc:v2:os:0123456789abcdef01234567:AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA.AAAA"}';
const SHARED_SHA_COMMAND = `cat ${SHARED_DIR}/credentials.json ${SHARED_DIR}/credential-source | sha256sum | cut -c1-64`;

let tunnel: { baseURL: string; close(): Promise<void> } | undefined;
// Bug cause (review): the connection config was recorded before the precondition checks, and cleanup looked only at whether the config existed; when a precondition check failed
// it would still stop the target machine's Server and delete its existing credentials, and unchecked shared credential files would be overwritten directly.
// Fix: the precondition checks cover all preset paths, ownership is recorded only after presetting succeeds, and cleanup handles only the resources of this run.
let ownedConfig: ReturnType<typeof ssh.readSSHRuntimeConfig> | undefined;

function readFact(stdout: string, name: string): string {
  const line = stdout.split("\n").find((entry) => entry.startsWith(`${name}=`));
  if (line === undefined) throw new Error(`${marker}: 远端事实 ${name} 缺失：${stdout}`);
  return line.slice(name.length + 1).trim();
}

describe(`${marker}: 同机 Desktop 已固定系统库时远端使用 Server 自有凭据库`, () => {
  after(async () => {
    await tunnel?.close();
    await browser.electron.restoreAllMocks();
    await app.clearAppData();
    if (ownedConfig) {
      // The shared store and the Server's own store preset by this case belong only to this run; clean up after stopping the Server started by this connection.
      await ssh.runSSHCommand(
        ownedConfig,
        `"$HOME/.spark/server/bin/zcode" stop --wait --json >/dev/null 2>&1; rm -rf ${SERVER_CREDENTIALS_DIR} ${SHARED_DIR}/credential-source ${SHARED_DIR}/credentials.json`,
      );
    }
  });

  it("首连安装后 Provisioning 写入自有库、共享库不变，远端项目首发完成", async function () {
    this.timeout(5 * 60_000);
    const activeConfig = ssh.readSSHRuntimeConfig(marker);
    const seeded = await ssh.runSSHCommand(
      activeConfig,
      [
        "set -e",
        // The shared store state is meaningful only on a brand-new remote HOME; an existing prepared result would distort this case's judgment.
        `test ! -e ${SERVER_CREDENTIALS_DIR} || { echo "precondition=server-credentials-exists"; exit 0; }`,
        `test ! -e ${SHARED_DIR}/credential-secret || { echo "precondition=shared-secret-exists"; exit 0; }`,
        `test ! -e ${SHARED_DIR}/credentials.json || { echo "precondition=shared-credentials-exists"; exit 0; }`,
        `test ! -e ${SHARED_DIR}/credential-source || { echo "precondition=shared-source-exists"; exit 0; }`,
        `mkdir -p ${SHARED_DIR}`,
        `printf 'os\\n' > ${SHARED_DIR}/credential-source`,
        `printf '%s' '${SHARED_DESKTOP_RECORD}' > ${SHARED_DIR}/credentials.json`,
        `chmod 600 ${SHARED_DIR}/credential-source ${SHARED_DIR}/credentials.json`,
        "echo precondition=fresh",
        `echo "shared=$(${SHARED_SHA_COMMAND})"`,
      ].join("\n"),
    );
    // When presetting fails midway, do not record ownership: better to leave residue than delete files that may not belong to this run.
    if (readFact(seeded.stdout, "precondition") === "fresh") ownedConfig = activeConfig;
    expect(readFact(seeded.stdout, "precondition")).toBe("fresh");
    const sharedBefore = readFact(seeded.stdout, "shared");

    await v4.prepareV4ConversationE2E({ skipProvider: true });
    const activeTunnel = await ssh.createSSHReplayTunnel(activeConfig, marker);
    tunnel = activeTunnel;
    await provider.seedCustomOpenAIChatCompletionsProvider({
      providerId,
      providerName,
      modelId,
      baseURL: activeTunnel.baseURL,
    });
    await provider.refreshSeededOpenAIProvidersThroughSettings([providerName]);
    await mkdir(artifactDir, { recursive: true });

    const tab = await ssh.connectSSHWorkspace({
      config: activeConfig,
      caseMarker: marker,
      workspacePath: activeConfig.workspacePaths[0],
    });
    if (!tab.workspaceIdentity) throw new Error(`${marker}: 远端 workspace identity 丢失`);
    expect(parseRemoteWorkspaceIdentity(tab.workspaceIdentity)?.sourceServerId).toBeTruthy();

    // Read only existence, permissions, prefix counts and hashes, never any credential value.
    const storage = await ssh.runSSHCommand(
      activeConfig,
      [
        `echo "shared=$(${SHARED_SHA_COMMAND})"`,
        `echo "sharedSecret=$(test -e ${SHARED_DIR}/credential-secret && echo present || echo absent)"`,
        `echo "serverDirMode=$(stat -c %a ${SERVER_CREDENTIALS_DIR})"`,
        `echo "serverSecretMode=$(stat -c %a ${SERVER_CREDENTIALS_DIR}/credential-secret)"`,
        `echo "serverEnvValues=$(grep -o '"enc:v2:env:' ${SERVER_CREDENTIALS_DIR}/credentials.json | wc -l)"`,
      ].join("\n"),
    );
    const facts = {
      sharedUnchanged: readFact(storage.stdout, "shared") === sharedBefore,
      sharedSecret: readFact(storage.stdout, "sharedSecret"),
      serverDirMode: readFact(storage.stdout, "serverDirMode"),
      serverSecretMode: readFact(storage.stdout, "serverSecretMode"),
      serverEnvValues: Number(readFact(storage.stdout, "serverEnvValues")),
    };
    await writeFile(resolve(artifactDir, "storage-facts.json"), JSON.stringify(facts, null, 2));
    expect(facts.sharedUnchanged).toBe(true);
    expect(facts.sharedSecret).toBe("absent");
    expect(facts.serverDirMode).toBe("700");
    expect(facts.serverSecretMode).toBe("600");
    // The Provisioning allowlist credentials are encrypted by the Server's own credential-secret and written into its own store.
    expect(facts.serverEnvValues).toBeGreaterThan(0);

    await models.selectUpstreamProviderModelById(modelId, {
      includePlainModelFallback: false,
      providerId,
      providerName,
    });
    await models.selectUpstreamThoughtLevelValue("disabled");
    const requestStart = await network.getUpstreamRequestRecordCount();
    const prompt = `${marker}_PROMPT`;
    const reply = `${marker}_REPLY`;
    await v4.sendV4PromptAndWaitAccepted(
      `${prompt}: 只回复 ${reply}`,
      prompt,
      `${marker}: 首发未被接收`,
    );
    await network.waitForUpstreamRequest(
      { lastUserMessageIncludes: [prompt] },
      `${marker}: 远端请求未到达回放服务`,
      90_000,
      { afterIndex: requestStart - 1 },
    );

    // The Agent started by Core must read and write the same credential file as Core. The remote Agent exits after the turn ends (the measured process tree
    // has only Supervisor/Core left), so read during the controlled-stream delayed reply: the request has reached the replay service,
    // and the Agent that issued the request must still be running. The Agent changes its process title to zcode-cli (overriding cmdline), and its plugin child process
    // is still spark.cjs __zcode-plugin; both are checked against the environment at exec time. Core's value is written into process.env at runtime,
    // and /proc can only show the environment at exec time, so Core is not counted.
    const agent = await ssh.runSSHCommand(
      activeConfig,
      [
        `echo "expected=SPARK_CREDENTIALS_FILE=$(cd ${SERVER_CREDENTIALS_DIR} && pwd -P)/credentials.json"`,
        "for d in /proc/[0-9]*; do",
        `  cmd=$(tr '\\0' ' ' < "$d/cmdline" 2>/dev/null) || continue`,
        '  case "$cmd" in spark-cli*|zcode-cli*) kind=agent;; */runtime/spark.cjs\\ *|*/runtime/zcode.cjs\\ *) kind=plugin;; *) continue;; esac',
        `  value=$(tr '\\0' '\\n' < "$d/environ" 2>/dev/null | grep '^SPARK_CREDENTIALS_FILE=' || echo '<missing>')`,
        '  echo "agent=${d#/proc/}|$kind|$value"',
        "done",
      ].join("\n"),
    );
    const expected = readFact(agent.stdout, "expected");
    const agentProcesses = agent.stdout
      .split("\n")
      .filter((line) => line.startsWith("agent="))
      .map((line) => {
        const [pid, kind, value] = line.slice("agent=".length).split("|");
        return { pid, kind, value };
      });
    await writeFile(
      resolve(artifactDir, "agent-env-facts.json"),
      JSON.stringify({ expected, agentProcesses }, null, 2),
    );
    expect(agentProcesses.some((entry) => entry.kind === "agent")).toBe(true);
    expect([...new Set(agentProcesses.map((entry) => entry.value))]).toEqual([expected]);

    await v4.waitForV4AssistantMessageContaining(reply, 90_000);
    await v4.waitForV4ConversationState(
      (snapshot) => snapshot.state === "idle" && snapshot.queueCount === 0,
      `${marker}: 首发未收口`,
      90_000,
    );
    await browser.saveScreenshot(resolve(artifactDir, "main-final.png"));
  });
});
