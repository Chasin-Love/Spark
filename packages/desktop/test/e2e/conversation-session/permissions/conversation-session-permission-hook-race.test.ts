// HK16 (catalog HK group): the PermissionRequest hook races with the approval interaction (permission-responder-race).
// Incident regression (2026-08-26): when a synchronous PermissionRequest command hook blocks waiting for an external reply,
// the old ordering serialized the registration of the broker reply channel after the hook chain; the confirm window was visible but the user's approval was
// silently dropped by the idempotent semantics of resolveInteraction → the turn hung forever. After the fix the hook chain and the broker
// race concurrently, and the first to arrive wins. Spec: apps/spark-cli/docs/design/v2/permission-responder-race.md.
import { readFile, mkdir, rm } from "node:fs/promises";
import { clearAppData } from "#e2e/helpers/desktop-app";
import { resolveE2ERuntimePath, resolveE2EToolPath } from "#e2e/helpers/e2e-runtime-paths";
import {
  installPermissionHookRaceFixture,
  PERMISSION_HOOK_RACE_FINAL_MARKER,
  PERMISSION_HOOK_RACE_MARKER,
  PERMISSION_HOOK_RACE_RESULT_CONTENT,
  readPermissionHookRaceTrace,
  restorePermissionHookRaceFixture,
  waitForBlockingHookStarted,
} from "#e2e/helpers/permission-hook-race-fixture";
import {
  approveV4Permission,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4PermissionDialogInComposerDock,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

const PERMISSION_HOOK_RACE_CASE = "conversation-session-permission-hook-race";
const PERMISSION_HOOK_RACE_DIR = resolveE2ERuntimePath(PERMISSION_HOOK_RACE_CASE);
const PERMISSION_HOOK_RACE_OUTPUT_PATH = resolveE2EToolPath(
  PERMISSION_HOOK_RACE_CASE,
  "write-output.txt",
);

describe("PermissionRequest hook 与审批交互竞速", () => {
  before(async function () {
    this.timeout(120000);
    await rm(PERMISSION_HOOK_RACE_DIR, { recursive: true, force: true });
    await mkdir(PERMISSION_HOOK_RACE_DIR, { recursive: true });
    await installPermissionHookRaceFixture();
    await prepareV4ConversationE2E();
  });

  after(async () => {
    await restorePermissionHookRaceFixture();
    await browser.electron.restoreAllMocks();
    await clearAppData();
    await rm(PERMISSION_HOOK_RACE_DIR, { recursive: true, force: true });
  });

  it("HK16: 阻塞的 PermissionRequest hook 不再挡住确认窗应答，用户批准先到者胜", async function () {
    this.timeout(180000);

    await sendV4Prompt(
      `${PERMISSION_HOOK_RACE_MARKER} 请写入文件 ${PERMISSION_HOOK_RACE_OUTPUT_PATH}`,
    );

    // Reverse permission request → confirm window renders (emitPermissionRequested has been emitted).
    const dockState = await waitForV4PermissionDialogInComposerDock();
    expect(dockState.inDock).toBe(true);
    expect(dockState.composerHidden).toBe(true);

    // Race precondition: the blocking hook has really started (otherwise this case degrades into an ordinary approval and passes vacuously).
    await waitForBlockingHookStarted();

    // Incident assertion point: while the hook is still blocking (the 120s sleep is far from over), approval must wrap up immediately,
    // rather than being silently dropped by resolveInteraction as no-pending-interaction.
    const dismissed = await approveV4Permission();
    expect(dismissed).toBe(true);

    // broker wins → the tool runs with the original input → tool_result is fed back → terminal text within 60s.
    // Under the old ordering the turn would have to wait for the hook to sleep out or time out before it could advance, and here it necessarily fails by timeout.
    await waitForV4TimelineContaining(PERMISSION_HOOK_RACE_FINAL_MARKER, 60000);

    expect(await readFile(PERMISSION_HOOK_RACE_OUTPUT_PATH, "utf8")).toBe(
      PERMISSION_HOOK_RACE_RESULT_CONTENT,
    );

    // The hook is the loser: started only once, and never produced a decision (settled-without-decision
    // appears only after sleeping the full 120s). The aborted record depends on POSIX signals, and is not asserted across platforms.
    const trace = await readPermissionHookRaceTrace();
    expect(trace.filter((record) => record.phase === "started")).toHaveLength(1);
    expect(trace.some((record) => record.phase === "settled-without-decision")).toBe(false);
  });
});
