// Independent CDP E2E for the production renderer; uses node:test and must not be put into the WDIO/Docker preset.
// Precondition: seed 8 completed sessions sess_probe_retention_0..7 in the isolated HOME, and start an App without the E2E bridge enabled.
// SPARK_RETENTION_CDP_URL=http://127.0.0.1:9326 SPARK_RETENTION_ARTIFACT_DIR=<dir>
// pnpm --filter @spark/desktop test:e2e:retention
import assert from "node:assert/strict";
import { createWriteStream } from "node:fs";
import { mkdir, writeFile, appendFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { test } from "node:test";
import { chromium, type Browser } from "playwright-core";
import { countRetainedHistory } from "#e2e/helpers/session-pane-retention-heap";

const prefix = "sess_probe_retention_";
// The SPR03 fixture uses 8 independent workspaces, covering the path where each transport leaves behind one pre-warmed owner.
const crossWorkspace = process.env.SPARK_RETENTION_CROSS_WORKSPACE === "1";
// SPR04/05 reuse the same-workspace fixture, directly checking historical snapshots already detached from the store.
const sameWorkspace = process.env.SPARK_RETENTION_SAME_WORKSPACE === "1";
const returnToDraft = crossWorkspace || sameWorkspace;

function rendererPage(browser: Browser) {
  const page = browser
    .contexts()
    .flatMap((context) => context.pages())
    .find((candidate) => candidate.url().includes("/renderer/index.html"));
  assert(page, "缺少真实生产 renderer");
  return page;
}

test(
  sameWorkspace
    ? "SPR04/05: same-workspace history and draft roundtrips release snapshots and callbacks"
    : crossWorkspace
      ? "SPR03: cross-workspace switches and return to draft release prewarm owners and history"
      : "SPR01: 136 session switches release inactive snapshots and closed stores",
  { timeout: 1_200_000 },
  async () => {
    const endpoint = process.env.SPARK_RETENTION_CDP_URL;
    const artifactDir = process.env.SPARK_RETENTION_ARTIFACT_DIR;
    const sourceMapPath = process.env.SPARK_RETENTION_RENDERER_SOURCEMAP;
    assert(!sameWorkspace || sourceMapPath, "SPR04/05 需要精确生产 renderer sourcemap 校验回调族");
    assert(endpoint && artifactDir, "需要显式指定隔离 App CDP 与证据目录");
    const output = resolve(artifactDir);
    await mkdir(output, { recursive: true });
    let browser = await chromium.connectOverCDP(endpoint);
    // The precondition bridge assertion may also fail; the connection is owned by finally cleanup from the moment it is established, so the process does not hang after a failure.
    try {
      let page = rendererPage(browser);
      // The test bridge additionally holds the store; mistakenly connecting an ordinary E2E build would contaminate the production reclamation evidence, so reject it first.
      assert.deepEqual(
        await page.evaluate((allowEmptyTrajectoryBridge) => {
          return Object.keys(window).filter((key) => {
            if (!/^__forge.*StoreE2E$/u.test(key)) return false;
            // The existing production build unconditionally exposes this no-history entry. Keep it and accept only an empty request; do not delete the root to fake reclamation.
            if (allowEmptyTrajectoryBridge && key === "__forgeModelTrajectoryStoreE2E") {
              const bridge = (
                window as Window & {
                  __forgeModelTrajectoryStoreE2E?: { getState(): { pendingRequest: unknown } };
                }
              ).__forgeModelTrajectoryStoreE2E;
              return bridge?.getState().pendingRequest !== null;
            }
            return true;
          });
        }, returnToDraft),
        [],
        "SPR01 必须使用未暴露 E2E store bridge 的生产 renderer",
      );
      let cdp = await page.context().newCDPSession(page);
      const measurements: Array<
        { name: string; switches: number; heapMiB: number } & Awaited<
          ReturnType<typeof countRetainedHistory>
        >
      > = [];
      let switches = 0;
      await cdp.send("HeapProfiler.enable");
      try {
        // The baseline starts from session 0; after that cycle fixed as 1..7,0.
        await page.getByTestId(`task-item-${prefix}7`).waitFor({ state: "visible" });
        const more = page.locator("[data-task-list-show-more]");
        for (const button of await more.all()) {
          if (await button.isVisible()) await button.click();
        }
        const select = async (index: number) => {
          await page.locator(`[data-testid="task-item-${prefix}${index}"]`).click();
          await page.waitForFunction(
            ({ prefix, index }) => {
              const pane = document.querySelector('[data-testid="v4-session-pane-workspace-main"]');
              return (
                pane?.getAttribute("data-session-id") === `${prefix}${index}` &&
                pane.textContent?.includes(`RETENTION_REPLY_${index}`)
              );
            },
            { prefix, index },
            // The first cross-workspace switch may cold start the runtime; acceptance waits for content to be ready, and does not treat machine load as a leak failure.
            { timeout: 60_000 },
          );
          if (sameWorkspace) {
            const editor = page
              .locator('[data-testid="v4-session-pane-workspace-main"] [contenteditable="true"]')
              .first();
            await editor.click();
            await editor.fill("/");
            const panel = page.locator('[data-testid="prompt-suggestion-panel"][data-trigger="/"]');
            await panel.waitFor({ state: "visible" });
            assert((await panel.locator('[role="option"]').count()) > 0, "slash 选项必须实际出现");
            await editor.press("Escape");
            await panel.waitFor({ state: "hidden" });
            await editor.fill("");
          }
          await pause(150);
        };
        const showDraft = async () => {
          await page.getByTestId("task-new-button").click();
          await page.waitForFunction(
            () =>
              document
                .querySelector('[data-testid="v4-session-pane-workspace-main"]')
                ?.getAttribute("data-session-id") === "draft",
          );
        };
        await select(0);
        const checkpoints: Array<[string, number]> = sameWorkspace
          ? [
              ["draft-008", 8],
              ["draft-032", 32],
              ["draft-064", 64],
              ["draft-128", 128],
              ["idle-control", 128],
              ["single-connection-roundtrips", 128],
            ]
          : crossWorkspace
            ? [
                ["draft-008", 8],
                ["draft-016", 16],
                ["draft-032", 32],
                ["idle-control", 32],
              ]
            : [
                ["warmup-008", 8],
                ["switch-040", 40],
                ["switch-072", 72],
                ["switch-136", 136],
                ["idle-control", 136],
              ];
        for (const [name, target] of checkpoints) {
          while (switches < target) {
            await select((switches + 1) % 8);
            switches++;
            await appendFile(
              join(output, "switches.jsonl"),
              JSON.stringify({ switches, loaded: true }) + "\n",
            );
          }
          if (name === "single-connection-roundtrips") {
            // The four round trips share one operation connection; there is no heap sampling, GC or reconnect midway, excluding the checkpoints contributing to accumulation.
            for (const index of [1, 2, 3, 4]) {
              await select(index);
              await showDraft();
              await appendFile(
                join(output, "roundtrips.jsonl"),
                JSON.stringify({ index, returnedToDraft: true }) + "\n",
              );
            }
          } else if (returnToDraft && name !== "idle-control") {
            await showDraft();
          }
          // The automation's InjectedScript/UtilityScript holds the DOM. Release the operation connection before sampling,
          // sample the heap first after reconnecting, without running page scripts; do not clear or modify any product reference.
          if (returnToDraft) {
            await cdp.detach();
            await browser.close();
          }
          // Only in the test, wait for the existing 30s keep-warm to expire; do not change the product reclamation policy.
          await pause(35_000);
          if (returnToDraft) {
            browser = await chromium.connectOverCDP(endpoint);
            page = rendererPage(browser);
            cdp = await page.context().newCDPSession(page);
            await cdp.send("HeapProfiler.enable");
          }
          await cdp.send("Runtime.discardConsoleEntries");
          await cdp.send("HeapProfiler.collectGarbage");
          await pause(300);
          await cdp.send("HeapProfiler.collectGarbage");
          const usage = await cdp.send("Runtime.getHeapUsage");
          const path = join(output, `${name}.heapsnapshot`);
          const stream = createWriteStream(path);
          const chunk = ({ chunk }: { chunk: string }) => {
            stream.write(chunk);
          };
          cdp.on("HeapProfiler.addHeapSnapshotChunk", chunk);
          try {
            await cdp.send("HeapProfiler.takeHeapSnapshot", {
              reportProgress: false,
              captureNumericValue: true,
            });
          } finally {
            cdp.off("HeapProfiler.addHeapSnapshotChunk", chunk);
            await new Promise<void>((resolve, reject) => {
              stream.on("error", reject);
              stream.end(resolve);
            });
          }
          const counts = await countRetainedHistory(
            path,
            returnToDraft ? "draft" : `${prefix}0`,
            sourceMapPath,
          );
          const sample = { name, switches, heapMiB: usage.usedSize / 1048576, ...counts };
          measurements.push(sample);
          await writeFile(join(output, "measurements.json"), JSON.stringify(measurements, null, 2));
          await page.screenshot({ path: join(output, `${name}.png`) });
          console.log(JSON.stringify(sample));
        }
        if (sameWorkspace) {
          const idle = measurements.find((sample) => sample.name === "idle-control")!.callbacks!;
          const roundtrips = measurements.at(-1)!.callbacks!;
          for (const sample of measurements) {
            assert.equal(sample.callbacks!.onFocus, 1, `${sample.name}: onFocus 回调累积`);
            assert.deepEqual(
              sample.callbacks!.lexicalUpdateListeners,
              measurements[0]!.callbacks!.lexicalUpdateListeners,
              `${sample.name}: Lexical listener 累积`,
            );
          }
          // The same draft surface allows React alternate to hold one extra copy, and the old render chain must not be retained per round trip.
          assert(roundtrips.prewarmWaiter <= idle.prewarmWaiter + 1, "预热等待回调随往返累积");
          assert(roundtrips.fileLink <= idle.fileLink + 1, "旧页面文件链接回调随往返累积");
        }
        // First collect all checkpoints and the idle control, so even on a red light the full curve and heap snapshots are kept.
        for (const sample of measurements) {
          // When SPR03 returns to the draft midway, the current editor's slash callback may still hold the previous page's closure;
          // it does not belong to the pre-warm registry. Keep the intermediate evidence, and the final one and the idle control must both really release the history.
          if (sameWorkspace || !crossWorkspace || sample.switches === 32) {
            assert.equal(sample.inactiveSnapshots, 0, `${sample.name}: 非当前会话 snapshot 未释放`);
            assert.equal(sample.closedStores, 0, `${sample.name}: 已关闭 store 未释放`);
          }
          assert.equal(
            sample.liveStores,
            returnToDraft ? 0 : 1,
            `${sample.name}: 历史 store 数量错误`,
          );
          if (returnToDraft) {
            assert.equal(
              sample.inactivePrewarmCoordinators,
              0,
              `${sample.name}: 空闲预热 owner 未释放`,
            );
          }
        }
      } finally {
        if (browser.isConnected()) {
          await cdp.send("HeapProfiler.disable");
          await cdp.detach();
        }
      }
    } finally {
      await browser.close();
    }
  },
);
