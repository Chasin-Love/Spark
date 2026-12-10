import {
  ARMS_CUSTOM_EVENT_PROPERTY_LIMIT,
  PROCESS_RESOURCE_EVENT_NAMES,
  checkProcessResourceEventProperties,
} from "@spark/shared";
import { clearAppData, waitForDefaultWorkspaceReady } from "#e2e/helpers/desktop-app";

/**
 * PRT-023: after the 1-minute trend window of dev / E2E passes,
 * the main side must have sent every process role's `perf_process_window` and one per-device `perf_system_window`
 * to the ARMS exit, with the old events stopped.
 * spec: docs/monitoring/process-resource-telemetry.md; after the re-review fix, keep verifying the real Electron exit.
 */

interface FinalArmsEntry {
  payload: { name: string; group: string; value: number; properties: Record<string, string> };
}

interface FinalArmsBridgeWindow extends Window {
  __forgeFinalArmsCustomEventsE2E?: {
    read(): Promise<FinalArmsEntry[]>;
    clear(): Promise<void>;
    configure(request: { suppressedEventNames: string[] }): Promise<void>;
  };
}

const PROCESS_WINDOW_EVENT = PROCESS_RESOURCE_EVENT_NAMES.processWindow;
const SYSTEM_WINDOW_EVENT = PROCESS_RESOURCE_EVENT_NAMES.systemWindow;
const REQUIRED_ROLES = ["main", "renderer_main", "host"] as const;
/** Only Node roles and renderer_main can get heap (self-collected or via the preload bridge). */
const HEAP_CAPABLE_ROLES = ["main", "host", "scheduler", "renderer_main", "cli_chat", "cli_aux"];
/** Dev / E2E window is 60 seconds; leave room for one window plus scheduling jitter. */
const WINDOW_WAIT_MS = 100_000;

describe("进程资源遥测 ARMS 角色事件", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("PRT-023: 1 分钟窗口后读到 main / renderer_main / host 的 perf_process_window 与 perf_system_window，属性数不超 20", async function () {
    this.timeout(WINDOW_WAIT_MS + 60_000);

    await waitForDefaultWorkspaceReady(30_000);

    const bridgeReady = await browser.execute(
      async (suppressed: string[]) => {
        const bridge = (window as FinalArmsBridgeWindow).__forgeFinalArmsCustomEventsE2E;
        if (!bridge) return false;
        // Suppress real reporting and only check the final payload in main's in-memory ring, avoiding E2E posting to production ARMS.
        await bridge.configure({ suppressedEventNames: suppressed });
        return true;
      },
      [PROCESS_WINDOW_EVENT, SYSTEM_WINDOW_EVENT],
    );
    if (!bridgeReady) {
      throw new Error("当前 E2E 会话没有开启 final ARMS custom event 桥");
    }

    let entries: FinalArmsEntry[] = [];
    await browser.waitUntil(
      async () => {
        entries = await browser.execute(async () => {
          const bridge = (window as FinalArmsBridgeWindow).__forgeFinalArmsCustomEventsE2E;
          return bridge ? await bridge.read() : [];
        });
        const roles = new Set(
          entries
            .filter((entry) => entry.payload.name === PROCESS_WINDOW_EVENT)
            .map((entry) => entry.payload.properties.process_role),
        );
        const hasSystemWindow = entries.some((entry) => entry.payload.name === SYSTEM_WINDOW_EVENT);
        return REQUIRED_ROLES.every((role) => roles.has(role)) && hasSystemWindow;
      },
      {
        timeout: WINDOW_WAIT_MS,
        interval: 2_000,
        timeoutMsg: `1 分钟趋势窗口过后仍未读到 ${REQUIRED_ROLES.join(" / ")} 的 ${PROCESS_WINDOW_EVENT} 与 ${SYSTEM_WINDOW_EVENT}`,
      },
    );

    const processWindowEvents = entries.filter(
      (entry) => entry.payload.name === PROCESS_WINDOW_EVENT,
    );
    for (const entry of processWindowEvents) {
      expect(entry.payload.group).toBe("resource");
      expect(
        checkProcessResourceEventProperties(PROCESS_WINDOW_EVENT, entry.payload.properties).ok,
      ).toBe(true);
      expect(Object.keys(entry.payload.properties).length).toBeLessThanOrEqual(
        ARMS_CUSTOM_EVENT_PROPERTY_LIMIT,
      );
      expect(Number(entry.payload.properties.sample_count)).toBeGreaterThan(0);
      expect(entry.payload.properties.runtime_surface).toBe("local");
      // Environment isolation and completion dedup use in-memory markers only; the final ARMS events must not carry these new internal fields.
      expect(entry.payload.properties).not.toHaveProperty("environmentKey");
      expect(entry.payload.properties).not.toHaveProperty("completionToken");
      // heap belongs only to Node roles and renderer_main, and the two come and go together (03's host / scheduler self-collection,
      // 04's renderer bridge). When a window happens to miss the 60-second self-collection, the whole heap is absent, so it is not required here.
      if (entry.payload.properties.heap_used_kb_mean !== undefined) {
        expect(HEAP_CAPABLE_ROLES).toContain(entry.payload.properties.process_role);
        expect(Number(entry.payload.properties.heap_used_kb_mean)).toBeGreaterThan(0);
        expect(Number(entry.payload.properties.heap_used_kb_peak)).toBeGreaterThanOrEqual(
          Number(entry.payload.properties.heap_used_kb_mean),
        );
      }
    }

    const systemWindowEvents = entries.filter(
      (entry) => entry.payload.name === SYSTEM_WINDOW_EVENT,
    );
    for (const entry of systemWindowEvents) {
      expect(entry.payload.group).toBe("resource");
      expect(
        checkProcessResourceEventProperties(SYSTEM_WINDOW_EVENT, entry.payload.properties).ok,
      ).toBe(true);
      // The device-level event has a fixed 17 attributes.
      expect(Object.keys(entry.payload.properties)).toHaveLength(17);
      expect(Number(entry.payload.properties.sample_count)).toBeGreaterThan(0);
      // The application total must at least cover the Chromium stack itself, and the telemetry's own overhead must be observable.
      expect(Number(entry.payload.properties.app_rss_kb_total_peak)).toBeGreaterThan(0);
      expect(Number(entry.payload.properties.telemetry_self_ms)).toBeGreaterThanOrEqual(0);
    }

    // The three old resource events must stop, otherwise the dashboard counts double.
    const eventNames = entries.map((entry) => entry.payload.name);
    expect(eventNames).not.toContain("perf_resource_window");
    expect(eventNames).not.toContain("perf_resource_agent");
    expect(eventNames).not.toContain("perf_mcp_memory");
  });
});
