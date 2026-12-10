import type { Server } from "node:http";
import { clearAppData } from "#e2e/helpers/desktop-app";
import { openFirstBrowserTab } from "#e2e/helpers/browser-side-pane";
import {
  closeFixtureServer,
  navigateBrowser,
  startFixtureServer,
} from "#e2e/helpers/browser-design-mode";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

// BU-E2E-027 (docs/browser-use/2026-11-03-browser-element-screenshot-and-live-reload-spec.md): after the main frame capture times out,
// the same guest keeps rejecting new requests until the underlying capturePage has finished, without stacking captures. A hidden / occluded window may be slow to produce a frame,
// and here in main the capturePage of that guest is replaced with "return the original frame only after 17 seconds" (a test-side stub; the product has no test entry),
// going through the real IPC: the first 15-second timeout returns capture_timeout; an immediate further request must be capture_in_progress,
// and the underlying one is called only once; only after the late one ends can a frame be taken again. If the underlying one never ends (the window stays hidden/occluded),
// it is force-released 2× deadline (30 seconds) after the start, after which a frame can be taken again.

const FIXTURE_HTML = `<!doctype html><html><head><title>E2E capture timeout</title></head>
<body style="background:#fff"><h1>E2E_CAPTURE_TIMEOUT</h1></body></html>`;
const SLOW_CAPTURE_MS = 17_000;
/** Consistent with LATE_CAPTURE_RELEASE_MS (2 × 15 seconds) in main */
const LATE_CAPTURE_RELEASE_MS = 30_000;

let fixtureServer: Server | null = null;
let fixtureOrigin = "";

// The error field in the receipt is renamed to code before being passed back: a result object carrying an error key would be treated by WebDriver as a script error.
type CaptureResult = { success: boolean; code?: string };

async function requestCapture(webContentsId: number): Promise<CaptureResult> {
  return (await browser.execute(async (id) => {
    const bridge = (
      window as unknown as {
        forge: {
          captureBrowserGuestPage(payload: {
            webContentsId: number;
          }): Promise<{ success: boolean; error?: string }>;
        };
      }
    ).forge;
    try {
      const result = await bridge.captureBrowserGuestPage({ webContentsId: id });
      return { success: result.success, code: result.error ?? "ok" };
    } catch (error) {
      return { success: false, code: `threw:${String(error)}` };
    }
  }, webContentsId)) as CaptureResult;
}

describe("BU-E2E-027：main 取帧超时后迟到的取帧结束前不叠加新的取帧", () => {
  before(async () => {
    ({ server: fixtureServer, origin: fixtureOrigin } = await startFixtureServer(
      (_request, response) => {
        response.setHeader("content-type", "text/html; charset=utf-8");
        response.end(FIXTURE_HTML);
      },
    ));
  });

  after(async () => {
    await closeFixtureServer(fixtureServer);
    fixtureServer = null;
    await clearAppData();
  });

  it("超时返回 capture_timeout；底层未结算前再请求为 capture_in_progress；结算后可再取帧", async function () {
    this.timeout(120_000);
    await prepareV4ConversationE2E();
    await openFirstBrowserTab();
    await navigateBrowser(`${fixtureOrigin}/capture`, "E2E capture timeout", fixtureOrigin);
    const webContentsId = await fixtureGuestId();

    await stubCapture(webContentsId, SLOW_CAPTURE_MS);
    const first = await requestCapture(webContentsId);
    expect(first).toEqual({ success: false, code: "capture_timeout" });

    // The timeout ended only this wait, and the underlying capture is still running: the same guest must keep rejecting, and a second capturePage must not be stacked.
    const second = await requestCapture(webContentsId);
    expect(second).toEqual({ success: false, code: "capture_in_progress" });
    expect(await readStubState()).toEqual({ calls: 1, settled: 0 });

    // It is released after the late one ends. Remove the stand-in, and the third uses the native capturePage and gets a frame normally.
    await browser.waitUntil(async () => (await readStubState()).settled === 1, {
      timeout: 10_000,
      timeoutMsg: "迟到的 capturePage 没有结束",
    });
    await restoreCapture(webContentsId);
    const third = await requestCapture(webContentsId);
    expect(third).toEqual({ success: true, code: "ok" });
  });

  it("底层 capturePage 永不结束：上限前一直 capture_in_progress，超过 2× deadline 强制释放后能再取帧", async function () {
    this.timeout(120_000);
    const webContentsId = await fixtureGuestId();
    await stubCapture(webContentsId, "never");
    const startedAt = Date.now();
    const first = await requestCapture(webContentsId);
    expect(first).toEqual({ success: false, code: "capture_timeout" });
    const second = await requestCapture(webContentsId);
    expect(second).toEqual({ success: false, code: "capture_in_progress" });

    // After the stand-in is removed, without a forced release this guest would stay occupied by that never-settling capture.
    await restoreCapture(webContentsId);
    await browser.pause(Math.max(0, startedAt + LATE_CAPTURE_RELEASE_MS + 1_000 - Date.now()));
    const third = await requestCapture(webContentsId);
    expect(third).toEqual({ success: true, code: "ok" });
    expect(await readStubState()).toEqual({ calls: 1, settled: 0 });
  });
});

async function fixtureGuestId(): Promise<number> {
  const id = (await browser.execute((origin) => {
    const view = Array.from(document.querySelectorAll("webview")).find((element) =>
      (element as unknown as { getURL(): string }).getURL().startsWith(origin),
    ) as unknown as { getWebContentsId(): number } | undefined;
    return view?.getWebContentsId() ?? null;
  }, fixtureOrigin)) as number | null;
  if (typeof id !== "number") throw new Error("没有找到测试页面的 guest webContents");
  return id;
}

/** Replace this guest's capturePage in main: count the calls; return the real frame only after delayMs, and "never" never settles. */
async function stubCapture(webContentsId: number, delay: number | "never"): Promise<void> {
  await browser.electron.execute(
    (electron, id, delayMs) => {
      const guest = electron.webContents.fromId(id);
      if (!guest) throw new Error("guest missing");
      const original = guest.capturePage.bind(guest);
      const state = { calls: 0, settled: 0 };
      (globalThis as { __e2eSlowCapture?: typeof state }).__e2eSlowCapture = state;
      (guest as { capturePage: () => Promise<Electron.NativeImage> }).capturePage = () => {
        state.calls += 1;
        return new Promise((resolve, reject) => {
          if (delayMs === "never") return;
          setTimeout(() => {
            original()
              .then(resolve, reject)
              .finally(() => {
                state.settled += 1;
              });
          }, delayMs);
        });
      };
    },
    webContentsId,
    delay,
  );
}

/** Remove the stand-in on the instance, and restore capturePage on the prototype. */
async function restoreCapture(webContentsId: number): Promise<void> {
  await browser.electron.execute((electron, id) => {
    const guest = electron.webContents.fromId(id);
    if (guest) delete (guest as { capturePage?: unknown }).capturePage;
  }, webContentsId);
}

function readStubState(): Promise<{ calls: number; settled: number }> {
  return browser.electron.execute(
    () =>
      (globalThis as { __e2eSlowCapture?: { calls: number; settled: number } })
        .__e2eSlowCapture ?? { calls: -1, settled: -1 },
  ) as Promise<{ calls: number; settled: number }>;
}
